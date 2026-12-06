# Shorten URLs in Firestore (Bitly)

Shortens URLs written to a Firestore collection with Bitly and writes the short
URL back to the same document.

This kit replaces the Firebase Extension `firebase/firestore-shorten-urls-bitly`
(0.2.7), which stops working with Firebase Extensions on 2027-03-31. It is a
port: same function, same settings, same fields, same custom events. See
"Migrating from the extension" below.

## What it does

One function, `fsurlshortener`, listens to the Firestore collection
`COLLECTION_PATH`. When a document of that collection has a URL in the field
`URL_FIELD_NAME`, it:

- shortens the URL with Bitly;
- saves the short URL in the field `SHORT_URL_FIELD_NAME` of the same document.

```
{
  url: 'https://my.super.long-link.example.com/api/user/profile/-jEHitne10395-k3593085',
  shortUrl: 'https://bit.ly/EKDdza',
}
```

If the URL of a document changes, the short URL is updated too; if the URL is
removed, the short URL is removed. A document created without a URL, a
deleted document, or an update that leaves the URL as it was is left alone (so
the kit's own write does not call Bitly again).

Make sure the URL always includes the `https` or `http` protocol.

If Bitly refuses a URL (an invalid token, a plan limit, an answer without a
link), the error is logged as `Error when shortening URL` and the document is
left without a short URL; the write is not retried.

## What it costs

- Cloud Functions (2nd gen), Cloud Firestore and Secret Manager, which have
  associated charges beyond their no-cost tier. Your project must be on the
  Blaze (pay as you go) plan.
- [Bitly](https://bitly.com/pages/pricing): you need a Bitly account, and you
  are responsible for its charges and limits.

## Before you install

- [Set up a Cloud Firestore database](https://firebase.google.com/docs/firestore/quickstart)
  in your Firebase project.
- Have a Bitly account and an access token: generate one in
  [Bitly](https://bitly.com/a/oauth_apps).

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `BITLY_ACCESS_TOKEN` | (none) | Your Bitly access token. Kept in Secret Manager. |
| `COLLECTION_PATH` | `urls` | The collection that holds the URLs to shorten, for example `urls` or `users/{uid}/links`. |
| `URL_FIELD_NAME` | `url` | The field that holds the long URL. |
| `SHORT_URL_FIELD_NAME` | `shortUrl` | The field the short URL is written to. Must differ from `URL_FIELD_NAME`. |
| `DATABASE` | `(default)` | The Firestore database that holds the collection. |
| `DATABASE_REGION` | (none) | Where that database is located (see the [Firestore page](https://console.cloud.google.com/firestore/databases) of the Google Cloud console). The function deploys to the region of this location: `nam5` and `nam7` deploy to `us-central1`, `eur3` to `europe-west1`. |

## What gets created

- The 2nd gen function `fsurlshortener` (deployed as
  `kit-<instance>-fsurlshortener`), triggered by every write to a document of
  `COLLECTION_PATH` in `DATABASE`. It runs for up to 120 seconds.
- The secret holding `BITLY_ACCESS_TOKEN`.
- A service account for the function with these roles: Cloud Datastore User
  (writes the short URL), Eventarc Event Receiver and Cloud Run Invoker (deliver
  the Firestore event to the function), Eventarc Publisher (the custom events
  below).
- On your documents: the `SHORT_URL_FIELD_NAME` field.

### Custom events

An instance migrated from an extension that had events enabled publishes the
extension's events, with the same types and payloads, to the same Eventarc
channel:

| Event type | When |
| --- | --- |
| `firebase.extensions.firestore-shorten-urls-bitly.v1.onStart` | A write reaches the function; carries the event's context and the change. |
| `firebase.extensions.firestore-shorten-urls-bitly.v1.onSuccess` | A short URL was written (or removed); subject: the document path. |
| `firebase.extensions.firestore-shorten-urls-bitly.v1.onError` | The run failed (not sent when Bitly refuses a URL, as in the extension). |
| `firebase.extensions.firestore-shorten-urls-bitly.v1.onCompletion` | The run is over. |

A new install publishes no events.

## Try it

1. In the Firestore page of the Firebase console (or in Fuego), create a
   document in `COLLECTION_PATH` with a field named `URL_FIELD_NAME` whose
   value is a URL such as `https://github.com/firebase/firebase-tools`.
2. In a few seconds the field `SHORT_URL_FIELD_NAME` appears in the same
   document, holding the short URL.

The function's logs show each step (`Shortening URL: '…'`, `Finished updating
Cloud Firestore document: '…'`). They include the URLs being shortened, as the
extension's did.

## Migrating from the extension

Nothing to change in your app or your data: the kit reads and writes the same
fields of the same collection, and the migration in Fuego (Extensions tab,
Migrate) carries every setting over and reuses the extension's Bitly token
secret.

- Remove the extension's function (`ext-<instance>-fsurlshortener`) right after
  the kit is deployed, as Fuego offers to. While both run, a new URL is
  shortened by both: Bitly is called twice and the last write wins.
- Log filters and dashboards built on the function name translate by its
  prefix: `ext-<instance>-fsurlshortener` becomes `kit-<instance>-fsurlshortener`.
  The log messages are the extension's.
- Custom events keep their types, so their triggers keep working.

## What changed from the extension

- It is an npm package (`@fuegoapp/kit-firestore-shorten-urls-bitly`) deployed
  as a function kit, not an extension instance.
- The function runs in the region of `DATABASE_REGION` (mapped as above),
  not in the extension's Cloud Functions location. The trigger's region is the
  same as before.
- The function's timeout is 120 seconds, as in the extension; a different
  timeout set on the extension instance is not carried over.
- It runs as a service account holding only the roles listed above.
- The Admin SDK, the settings and the event channel start on the first event
  instead of when the function loads: `Initializing extension with
  configuration` is logged on the first event, and its `location` is the
  function's region.
- `DATABASE_REGION` can be changed like every other setting (the extension had
  it as `immutable: false` already).
- Tests were added: the extension had none.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`. The short
URLs already written stay in your documents and your Bitly account.

## License

Apache-2.0. A port of the Firebase Extension `firestore-shorten-urls-bitly`
0.2.7 by Google LLC (see `NOTICE`).
