# Schedule Firestore Writes

Write documents at a future time: queue the write with a `deliverTime`, and it is
applied within about a minute after that time.

> **Security first.** The function writes with admin rights, so Firestore
> security rules do not apply to the writes it makes. **Whoever can write to the
> queue collection can write anything to every allowed target path.** Lock the
> queue with rules before you install (examples below), and keep
> `ALLOWED_TARGET_PREFIXES` as narrow as you can. `*` allows every path but the
> queue itself: use it only when nobody but your backend can write to the queue.

## What it does

One function, `deliverWrites`, runs on `SCHEDULE` (every minute by default). Each
run:

1. reads the queue documents whose `deliverTime` has passed, oldest first,
   `BATCH_SIZE` at a time;
2. claims each one in a transaction (a lease of `LEASE_SECONDS`), so two runs
   that overlap never handle the same document;
3. in a second transaction, checks the lease is still its own, performs the
   write and marks the queue document, together;
4. goes on page after page until nothing is due or 45 seconds have passed (the
   next run goes on from there).

### The queue document

Create it in `QUEUE_COLLECTION` (default `scheduled_writes`), with any id:

| Field | Required | What it is |
| --- | --- | --- |
| `deliverTime` | yes | A Firestore **timestamp**: when to write. |
| `path` | one of the two | The target document's path, `posts/launch`. |
| `collection` | one of the two | A collection path, `posts`: the new document gets **the queue document's id**. |
| `op` | no | `set` (default: replaces the document), `merge`, `update` (the document must exist), `create` (it must not exist) or `delete`. |
| `data` | except for `delete` | A map: the fields to write. Values keep their types (timestamps, references, maps). |
| `invalidAfterTime` | no | A timestamp: if the write is handled after it, it is dropped (`expired`) instead. |

A `deliverTime` that is not a timestamp (a string, a number) is **never picked
up**: the query compares timestamps only. Use a timestamp field (in Fuego's
explorer, the Timestamp type; in code, `Timestamp.fromDate(...)` or a `Date`).

Once handled, `deliverTime` is removed (so the document is never queried again),
`deliveredTime` is set to the server time, and `state` says what happened:

| `state` | Meaning |
| --- | --- |
| `delivered` | Written. With `AFTER_DELIVERY=delete` the queue document is deleted instead. |
| `expired` | `invalidAfterTime` had passed; nothing written. |
| `error` | Nothing written; `error` holds the reason, below. Not retried. |

| `error` | Reason |
| --- | --- |
| `target-not-allowed` | The path is outside `ALLOWED_TARGET_PREFIXES`, inside the queue collection, or in a collection whose name starts with `_fuego_kits_`. |
| `bad-target` | No `path` or `collection`, both, or a path of the wrong kind (`path` must name a document, `collection` a collection). |
| `bad-op` | `op` is not one of the five. |
| `missing-data` / `bad-data` | `data` is missing, or not a map. |
| `bad-invalid-after-time` | `invalidAfterTime` is not a timestamp. |
| `not-found` | `update` of a document that does not exist. |
| `already-exists` | `create` of a document that exists. |
| `invalid-write` | Firestore or the Admin SDK refused the write itself (too large, a reserved field name, an `update` key that is not a field path such as `a..b`). |

A failure that may pass (Firestore unavailable, a timeout) leaves the document
due: its lease lapses after `LEASE_SECONDS` and a later run takes it.

### Examples

Publish a post on Friday at 9 (UTC):

```js
await db.collection("scheduled_writes").add({
  deliverTime: Timestamp.fromDate(new Date("2026-12-11T09:00:00Z")),
  path: "posts/launch",
  op: "merge",
  data: { status: "published" },
});
```

End an offer on Sunday at midnight, unless it was already handled by Monday:

```js
await db.collection("scheduled_writes").add({
  deliverTime: Timestamp.fromDate(new Date("2026-12-13T23:59:59Z")),
  invalidAfterTime: Timestamp.fromDate(new Date("2026-12-14T23:59:59Z")),
  path: "offers/black-friday",
  op: "delete",
});
```

### Timing and repeats

- Delivery is **within about a minute after `deliverTime`**: Cloud Scheduler
  fires once a minute at most (`every 1 minutes` is the shortest schedule), and a
  run takes a few seconds to start. No second-level precision.
- Each write is applied **once**: the target write and the queue document's mark
  commit in one transaction, and a run whose lease was taken over writes nothing.
  If you queue the same write twice yourself, `set`, `merge` and `delete` are
  safe to repeat; `update` of a counter-like value and `create` are not
  (`create` ends in `already-exists`).
- A write that is overdue (the kit was off, or the project out of quota) is
  still delivered when a run reaches it. Give writes that must not land late an
  `invalidAfterTime`: there is no global staleness cut-off.
- A run handles at most what it can in 45 seconds. A backlog (after the kit was
  off, or thousands of writes due at once) is worked through over the next runs.

### Security rules for the queue

Nobody but your backend (the Admin SDK ignores rules):

```
match /scheduled_writes/{id} {
  allow read, write: if false;
}
```

Signed-in users may queue writes only to their own `users/{uid}/posts`
documents, and read what they queued (with `ALLOWED_TARGET_PREFIXES=users`):

```
match /scheduled_writes/{id} {
  function ownPath(path) {
    return path is string && path.matches('users/' + request.auth.uid + '/posts/[^/]+');
  }
  allow create: if request.auth != null
    && request.resource.data.keys().hasOnly(['deliverTime', 'path', 'op', 'data', 'invalidAfterTime'])
    && request.resource.data.deliverTime is timestamp
    && ownPath(request.resource.data.path)
    && request.resource.data.get('op', 'set') in ['set', 'merge', 'update', 'create', 'delete'];
  allow read, delete: if request.auth != null && ownPath(resource.data.path);
}
```

These rules leave `data` free: add checks on `request.resource.data.data` for the
fields your app allows, since the target's own rules are not applied.

## What it costs

One invocation per `SCHEDULE` tick, due writes or not: about 43,000 a month at
the default schedule (the free tier covers two million), plus one Cloud
Scheduler job (three jobs per billing account are free, then about $0.10 a
month each). Firestore: one query per run (a run that finds nothing is charged
one read), then for each write about three reads (the claim, the delivery, the
target for `update` and `create`) and three writes (the lease, the target, the
mark).

Your project must be on the Blaze plan to deploy functions.

## Before you install

- **Lock the queue collection** with security rules (above).
- Decide `ALLOWED_TARGET_PREFIXES`: the collections or document paths queued
  writes may go to. It is required; a run with an empty list writes nothing and
  logs an error.
- Pick the database's location as `DATABASE_REGION` (the Firestore page of the
  Google Cloud console): the function is deployed to that region (`nam5` and
  `nam7` → `us-central1`, `eur3` → `europe-west1`). A database other than
  `(default)`: set `DATABASE`.
- The query uses only the automatic single-field index on `deliverTime`: no
  index to create. If you exempted `deliverTime` from indexing in that
  collection, put the index back.
- The function's service account gets `roles/datastore.user` (to read the queue
  and write the targets) and `roles/run.invoker` (so Cloud Scheduler can call
  the function).

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `QUEUE_COLLECTION` | `scheduled_writes` | The queue. May be nested (`tenants/t1/scheduled_writes`). |
| `DATABASE` | `(default)` | The Firestore database of the queue and the targets. |
| `DATABASE_REGION` | (required) | The database's location; decides the function's region. |
| `ALLOWED_TARGET_PREFIXES` | (required) | Paths the queue may write to, matched on whole segments: `posts` allows `posts/a` and `posts/a/comments/c`, not `posts-private/a`. `*` allows every path. The queue itself and `_fuego_kits_*` collections are never allowed. |
| `SCHEDULE` | `every 1 minutes` | When runs start: `every 5 minutes`, or a cron expression (`*/2 * * * *`). |
| `BATCH_SIZE` | `100` | Queue documents read per query (1 to 500). |
| `AFTER_DELIVERY` | `keep` | `keep` the delivered queue document, marked `delivered`, or `delete` it. Expired and failed ones are always kept. |
| `DELIVERED_AT_FIELD` | empty | A field set on the target to the server time of the delivery (`publishedAt`). Not on a `delete`. |
| `LEASE_SECONDS` | `120` | How long a run holds a claimed document (at least 60). |

## What gets created

- One 2nd gen Cloud Function, `kit-<instance>-deliverWrites`, triggered by a
  Cloud Scheduler job on `SCHEDULE` (60-second timeout).
- Fields on the queue documents: `leaseUntil` and `leaseOwner` while a run holds
  one, then `state`, `deliveredTime` and `error`.
- Nothing else in Firestore.

## Try it in simulate mode

This kit has no simulate mode: every write it makes is one you queued. To try it
safely, set `ALLOWED_TARGET_PREFIXES` to a test collection (`kit_test`), queue a
few writes from Fuego's explorer (one due in two minutes, one with an
`invalidAfterTime` already passed, one to a path outside the list), and watch
the queue documents change `state`. The function's logs
(`kit-<instance>-deliverWrites`) show one line per document: `delivered`,
`expired` or `not delivered` with the error code.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`; the
Cloud Scheduler job goes with the function. The queue collection stays: writes
still queued there are no longer delivered. Delete it if you no longer need it.
