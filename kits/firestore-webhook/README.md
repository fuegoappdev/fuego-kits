# Send Firestore Changes to a Webhook

Posts every change of a Firestore collection to an HTTPS endpoint, as signed JSON or as a Slack or Discord message.

## What it does

One function, `onDocumentChange`, runs on every write to a document of
`COLLECTION_PATH` (created, updated or deleted) and sends one HTTPS `POST`:

- **JSON** (`FORMAT=json`): the whole change, described below, signed with
  `SIGNING_SECRET`. For your backend, Zapier ("Webhooks by Zapier", Catch Hook),
  n8n (Webhook node), Make, or a request bin while you try it.
- **Slack** (`FORMAT=slack`): a message to a Slack incoming webhook, built from
  `MESSAGE_TEMPLATE`.
- **Discord** (`FORMAT=discord`): a message to a Discord channel webhook, built
  from `MESSAGE_TEMPLATE`.

`EVENTS` picks which changes are sent; `WATCH_FIELDS` sends an update only when
one of the listed fields changed.

### Delivery

- The request times out after 10 seconds and never follows a redirect.
- A network error, a timeout, `408`, `429` or a `5xx` answer makes the function
  fail, and the change is delivered again with exponential backoff (10 s up to
  10 minutes between tries) for up to 24 hours, the retry window of 2nd gen
  functions.
- Any other answer outside `2xx` (`400`, `401`, `404`, a redirect…) is logged with
  its status and dropped: retrying would not fix it.
- A change older than `MAX_EVENT_AGE_MINUTES` (default 60) is dropped with a
  warning, so an endpoint that was down for hours does not get a storm of old
  changes when it comes back. The age is measured from the time of the change.
- **At least once.** A change can arrive more than once (a retry after a timeout
  whose request did reach you, or a duplicate delivery). Every request carries the
  same `X-Fuego-Event-Id` for one change: de-duplicate on it.
- Only `https:` URLs are accepted. A wrong setting (an `http:` URL, a malformed
  path) is logged as an error and the change is dropped, never retried.

Logs carry the event id, the change type and the answer's status: never the URL,
the secret or the document's content.

### The JSON payload

```json
{
  "id": "6f1c…",
  "type": "updated",
  "time": "2026-12-06T10:00:00.123Z",
  "project": "my-project",
  "database": "(default)",
  "document": "users/u1/orders/o1",
  "params": { "uid": "u1", "documentId": "o1" },
  "after": { "status": "paid", "total": 42, "paidAt": "2026-12-06T10:00:00.120Z" },
  "before": { "status": "new", "total": 42 },
  "changedFields": ["paidAt", "status"]
}
```

| Member | Meaning |
| --- | --- |
| `id` | The event id, also sent as `X-Fuego-Event-Id`. |
| `type` | `created`, `updated` or `deleted`. |
| `time` | When the change happened (ISO 8601). |
| `project`, `database` | The Firebase project and the Firestore database. |
| `document` | The document's path. |
| `params` | The values of the wildcards of `COLLECTION_PATH`, plus `documentId`. |
| `after` | The document after the change; `null` for a deleted document. |
| `before` | Only with `INCLUDE_BEFORE`, and never for a created document: the document before the change. |
| `changedFields` | The fields the change touched, sorted: every top-level field of a created or deleted document; for an update the deepest changed paths (`address.city`). A key that is not a plain identifier is quoted with backticks (`` `a.b` ``), as Firestore writes field paths. |
| `truncated` | Present and `true` when the body would pass 256 KiB: `after` and `before` are then `null`, and your endpoint reads the document itself. |

Firestore values in `after` and `before`:

| Firestore | JSON |
| --- | --- |
| string, boolean, null, map, array | as is |
| number | a number; `NaN` and `±Infinity` as the strings `"NaN"`, `"Infinity"`, `"-Infinity"` |
| timestamp | ISO 8601 string in UTC (`2026-12-06T10:00:00.123Z`, nanoseconds when they are not whole milliseconds) |
| reference | the referenced document's path (`users/alice`) |
| geopoint | `{ "latitude": …, "longitude": … }` |
| bytes | base64 string |
| vector | array of numbers |

Headers: `Content-Type: application/json`,
`User-Agent: fuego-kit-firestore-webhook/<version>`, `X-Fuego-Event-Id`, and
`X-Fuego-Signature` when signing is on (all formats).

### Checking the signature

`X-Fuego-Signature: t=<unix seconds>,v1=<hex>`, where `<hex>` is the
HMAC-SHA256, keyed with `SIGNING_SECRET`, of the text `<t>.<raw body>`. Check it
on the raw bytes of the body, before any JSON parsing, and refuse a `t` too far
from your clock (five minutes below) so a captured request cannot be replayed
later. Leading and trailing spaces and line breaks of the secret are ignored by
the kit: compare with the trimmed secret.

Node.js (Express):

```js
import crypto from "node:crypto";
import express from "express";

const SECRET = process.env.FUEGO_SIGNING_SECRET.trim();

function verify(header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(String(header).split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac("sha256", SECRET).update(`${t}.`).update(rawBody).digest();
  const given = Buffer.from(parts.v1 ?? "", "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const app = express();
app.post("/fuego", express.raw({ type: "application/json" }), (req, res) => {
  if (!verify(req.get("X-Fuego-Signature"), req.body)) return res.sendStatus(401);
  const change = JSON.parse(req.body.toString("utf8"));
  // De-duplicate on req.get("X-Fuego-Event-Id"), then handle the change.
  res.sendStatus(204);
});
app.listen(8080);
```

Python (Flask):

```python
import hashlib, hmac, os, time
from flask import Flask, abort, request

SECRET = os.environ["FUEGO_SIGNING_SECRET"].strip().encode()

def verify(header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in (header or "").split(",") if "=" in p)
    try:
        t = int(parts["t"])
    except (KeyError, ValueError):
        return False
    if abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(SECRET, f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))

app = Flask(__name__)

@app.post("/fuego")
def fuego():
    if not verify(request.headers.get("X-Fuego-Signature"), request.get_data()):
        abort(401)
    change = request.get_json()
    # De-duplicate on request.headers["X-Fuego-Event-Id"], then handle the change.
    return "", 204
```

A fixed example to test your check with: secret `whsec_test`, body
`{"id":"evt-1","type":"created"}`, `t=1765015200` give
`v1=7acb55d6d2bc8fe863cffdefb7806b366789ecac5450da00bc9e5f00a9c1ed9f`.

### Message templates (Slack and Discord)

`MESSAGE_TEMPLATE` is plain text with tags in double braces. A tag names a value,
nothing else: there are no expressions, helpers or HTML.

| Tag | Value |
| --- | --- |
| `{{type}}` | `created`, `updated` or `deleted` |
| `{{path}}` (or `{{document}}`) | the document's path |
| `{{id}}` | the document id |
| `{{params.<wildcard>}}` | a wildcard of `COLLECTION_PATH`, e.g. `{{params.uid}}` |
| `{{after.<field>}}`, `{{before.<field>}}` | a field after or before the change; nested fields with dots (`{{after.address.city}}`), a key holding a dot in backticks (`` {{after.`a.b`}} ``) |
| `{{time}}`, `{{eventId}}`, `{{project}}`, `{{database}}` | as in the JSON payload |

A missing value renders as nothing; a map or an array as JSON. The empty template
means ``Document {{type}}: `{{path}}` ``. The message is cut at the service's
limit (Slack 40,000 characters, Discord 2,000) and ends with `…` when cut.

Values coming from the document cannot ping anyone: for Slack the kit escapes
`&`, `<` and `>` in them (so `<!channel>` in a field shows as text, while your
template's own `<https://…|link>` still works), and for Discord it sends
`"allowed_mentions": {"parse": []}`, so no `@everyone`, role or user mention in
the message notifies anybody.

Examples:

- Slack: `New order {{params.documentId}} from {{params.uid}}: *{{after.total}} EUR*`
  with `COLLECTION_PATH=users/{uid}/orders`, `EVENTS=created`.
- Discord: `Ticket **{{after.title}}** is now {{after.status}}` with
  `WATCH_FIELDS=status`, `EVENTS=updated`.
- Zapier or n8n: `FORMAT=json`, the Catch Hook / Webhook node URL as
  `WEBHOOK_URL`; every member of the payload is a field you can map.

## What it costs

One function invocation per write to the collection, whatever the filters: the
filters run inside the function. A collection written a million times a month
costs a million invocations (Cloud Run functions pricing; the free tier covers
two million a month), plus Eventarc delivery and outbound network traffic. A
failed delivery costs one more invocation per retry. The kit reads nothing from
Firestore: the event carries the document.

Your project must be on the Blaze plan to deploy functions.

## Before you install

- Create the endpoint: a Slack incoming webhook (Slack app ▸ Incoming
  Webhooks), a Discord channel webhook (Channel settings ▸ Integrations ▸
  Webhooks), or your own HTTPS endpoint.
- **Two secrets are asked for at install, always**: `WEBHOOK_URL` and
  `SIGNING_SECRET`. A deploy asks for every secret the function uses, and fails
  without a terminal (CI) when one is missing. If you do not want signed
  requests, enter `none` as `SIGNING_SECRET`. For a real signing secret, use a
  long random string (`openssl rand -hex 32`).
- Firestore triggers must run in a region allowed for the database's location:
  pick the database's location as `DATABASE_REGION` (shown on the Firestore page
  of the Google Cloud console). The function is deployed to that region
  (`nam5` and `nam7` → `us-central1`, `eur3` → `europe-west1`).
- A database other than `(default)`: set `DATABASE`.
- The function's service account gets `roles/eventarc.eventReceiver` (to
  receive the Firestore events) and `roles/run.invoker` (so Eventarc can call the
  function). No database role: it never reads Firestore.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `COLLECTION_PATH` | (required) | The watched collection. Wildcards stand for any id: `users/{uid}/orders`. Do not add the document id. |
| `DATABASE` | `(default)` | The Firestore database. |
| `DATABASE_REGION` | (required) | The database's location; decides the function's region. |
| `WEBHOOK_URL` | (secret) | The `https:` address that receives the changes. |
| `EVENTS` | created, updated, deleted | Which changes are sent. |
| `FORMAT` | `json` | `json`, `slack` or `discord`. |
| `MESSAGE_TEMPLATE` | empty | The Slack or Discord message (above). Ignored for `json`. |
| `WATCH_FIELDS` | empty | Field paths (`status`, `address.city`): an update is sent only when one of them changed (a change inside a watched map counts, and so does a whole map replaced). Created and deleted documents are always sent. |
| `INCLUDE_BEFORE` | `false` | `json`: add the document as it was before the change. |
| `SIGNING_SECRET` | (secret) | The key of `X-Fuego-Signature`, or `none`. |
| `MAX_EVENT_AGE_MINUTES` | `60` | Changes older than this are dropped, retries included. `0` sends every change. |

## What gets created

- One 2nd gen Cloud Function, `kit-<instance>-onDocumentChange`, with retries on,
  triggered by `google.cloud.firestore.document.v1.written` on
  `COLLECTION_PATH/{documentId}`, with its Eventarc trigger.
- Two Secret Manager secrets, `WEBHOOK_URL` and `SIGNING_SECRET`, unless they
  already exist.
- Nothing in Firestore.

## Try it in simulate mode

This kit has no simulate mode: it changes nothing in your project, it only sends
requests. To try it safely, point `WEBHOOK_URL` at a request bin or at a test
Slack channel, keep the default `EVENTS`, then create, edit and delete a document
of the collection (Fuego's explorer works) and look at what arrives. The
function's logs (`kit-<instance>-onDocumentChange`) show one line per change:
`change sent` with the status, or why it was dropped.

On the Firebase emulators an `http:` URL is accepted (the Functions emulator only),
so a local server can stand in for the endpoint.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`. The two
secrets stay in Secret Manager: delete them there if no other function uses them.
