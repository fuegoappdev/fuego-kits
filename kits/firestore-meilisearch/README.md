# Search with Meilisearch

Mirrors every write of a Firestore collection into a
[Meilisearch](https://www.meilisearch.com) index, so you can run full-text and
hybrid search on your documents.

This kit replaces the Firebase Extension `meilisearch/firestore-meilisearch`
(0.4.0), which stops working with Firebase Extensions on 2027-03-31. It is a
port by Fuego, not by Meilisearch: same function, same settings, same documents
sent to Meilisearch. See "Migrating from the extension" below.

## What it does

One function, `indexingWorker`, listens to the Firestore collection
`COLLECTION_PATH` of the `(default)` database:

- a created document is added to the index `MEILISEARCH_INDEX_NAME`, with
  `_firestore_id` as the index's primary key;
- an updated document is added again (Meilisearch replaces it);
- a deleted document is deleted from the index.

The document sent to Meilisearch is the Firestore document with its id in
`_firestore_id`:

```
{ _firestore_id: '0jKUH3XUNXFyujm3rZAa', title: 'Dune', year: 1965, _geo: { lat: 1.5, lng: 2.5 } }
```

- `MEILISEARCH_FIELDS_TO_INDEX` limits the fields sent (`_firestore_id` is
  always sent); blank or `*` sends every field.
- A GeoPoint in a field named `_geo` becomes `{ lat, lng }`, the shape
  Meilisearch's geosearch reads. A GeoPoint under another name is sent as it
  is (and logged), and a `_geo` field that is not a GeoPoint is left out.
- Every other value (strings, numbers, maps, arrays, timestamps, references)
  is sent as the Admin SDK gives it, as the extension did.
- If the document has an `id` field it is kept, unless the document also has
  a `_firestore_id` field: then `id` is left out and the document's own
  `_firestore_id` is sent in place of the document id (the extension's
  behaviour, although its docs say such a field is ignored).
- Meilisearch accepts only ids made of letters, digits, `-` and `_`: a
  document whose id has anything else (a dot, a space) is not indexed, and an
  error is logged (`Could not create document with id: …`).

Changes in subcollections are not mirrored. To index another collection,
install another instance of the kit.

The function sends the change and logs the Meilisearch task id; it does not
wait for the task. If the call fails (Meilisearch unreachable, a wrong key)
the error is logged as `Unhandled error occurred during processing:` and the
write is not retried.

## What it costs

- Cloud Functions (2nd gen), Cloud Firestore and Secret Manager, which have
  associated charges beyond their no-cost tier. Your project must be on the
  Blaze (pay as you go) plan.
- [Meilisearch](https://www.meilisearch.com/pricing): your own instance or
  Meilisearch Cloud, and its charges. Calls from Cloud Functions to a host
  outside Google Cloud count as outbound network traffic.

## Before you install

- [Set up a Cloud Firestore database](https://firebase.google.com/docs/firestore/quickstart)
  in your Firebase project.
- Run a Meilisearch instance reachable from Cloud Functions:
  [Meilisearch Cloud](https://www.meilisearch.com/pricing), or
  [your own](https://www.meilisearch.com/docs/learn/getting_started/installation).
- Create an API key with permission to add and delete documents in the index
  (the master key works too, but an API key is safer).

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `COLLECTION_PATH` | (none) | The collection to mirror, for example `movies` or `users/alice/notes`. |
| `MEILISEARCH_FIELDS_TO_INDEX` | blank | A comma-separated list of the fields to send, or blank for all. |
| `MEILISEARCH_INDEX_NAME` | (none) | The Meilisearch index uid: letters, digits, `-` and `_`. |
| `MEILISEARCH_HOST` | (none) | The URL of your Meilisearch instance, starting with `http://` or `https://`. |
| `MEILISEARCH_API_KEY` | (none) | The Meilisearch API key. Kept in Secret Manager. |

The labels, descriptions and checks of the settings are the extension's, word
for word. The kit does not check `MEILISEARCH_HOST`, as the extension did not.

## What gets created

- The function `indexingWorker` (Cloud Functions 2nd gen), triggered by
  writes to `COLLECTION_PATH/{documentId}` in the `(default)` database.
- A service account with only `roles/eventarc.eventReceiver` and
  `roles/run.invoker`: the event carries the document, so the function reads
  nothing from Firestore.
- The secret `MEILISEARCH_API_KEY` in Secret Manager.

Nothing is created in Meilisearch by the kit itself: Meilisearch creates the
index on the first document if it does not exist.

## Try it

1. Create a document in `COLLECTION_PATH` (in the Firebase console, or in
   Fuego).
2. In Meilisearch (its dashboard, or `GET /indexes/<index>/documents`) the
   document appears with its id in `_firestore_id`.
3. Change it, then delete it: the index follows.

The function's logs show each step (`Creating new document … in Meilisearch
index: …`, `Document addition request … (task ID …)`).

## Import existing documents

The kit only sees writes made after it is installed. To index the documents
already in the collection, run Meilisearch's import script once, after the kit
is deployed (documents written during the import are then indexed twice,
which is harmless). It is the extension's own script, published on npm as
`firestore-meilisearch`
([guide](https://github.com/meilisearch/firestore-meilisearch/blob/main/guides/IMPORT_EXISTING_DOCUMENTS.md)):

```bash
npx firestore-meilisearch \
  --project <project_id> \
  --source-collection-path <COLLECTION_PATH> \
  --index <MEILISEARCH_INDEX_NAME> \
  --batch-size 300 \
  --host <MEILISEARCH_HOST> \
  --api-key <api_key> \
  --fields-to-index <MEILISEARCH_FIELDS_TO_INDEX> \
  --non-interactive
```

It uses Application Default Credentials: set `GOOGLE_APPLICATION_CREDENTIALS`
to the key file of a service account with the Cloud Datastore User role.
Leave `--fields-to-index` out to send every field. Add
`--query-collection-group` to read every collection named `COLLECTION_PATH`.

## Migrating from the extension

Nothing to re-index and nothing to change in your app: the kit sends the same
documents to the same index with the same primary key, and the migration in
Fuego (Extensions tab, Migrate) carries every setting over and reuses the
extension's API key secret.

- Remove the extension's function (`ext-<instance>-indexingWorker`) right after
  the kit is deployed, as Fuego offers to. While both run, each write is sent
  to Meilisearch twice; the result is the same document.
- The extension's location (`LOCATION`) becomes the kit's function region.
- Log filters and dashboards built on the function name translate by its
  prefix: `ext-<instance>-indexingWorker` becomes `kit-<instance>-indexingWorker`.
  The log messages are the extension's.

## What changed from the extension

- It is an npm package (`@fuegoapp/kit-firestore-meilisearch`) deployed as a
  function kit, not an extension instance.
- The trigger is the 2nd gen form of the extension's 1st gen Firestore
  trigger (`google.cloud.firestore.document.v1.written`); the documents sent
  are the same.
- `LOCATION` is not a setting of the kit: the function's region is the one
  Fuego's migration (or your deploy) sets.
- The logged configuration hides the Meilisearch API key (`********`): the
  extension logged it in clear in `Initializing extension with configuration`
  and `Started execution of extension with configuration`.
- The Meilisearch client and the settings start on the first event instead of
  when the function loads: `Initializing extension with configuration` is
  logged on the first event.
- It runs as a service account holding only the roles listed above.
- The Meilisearch client stays on `meilisearch` 0.30, as in the extension, and
  still names itself `Meilisearch Firebase (v0.4.0)`.
- The extension's tests were ported to vitest, and tests were added (every
  Firestore value type, the migration of the settings, an emulator test).

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`. The
documents already in your Meilisearch index stay there.

## License

Apache-2.0. A port of the Firebase Extension `firestore-meilisearch` 0.4.0 by
Meilisearch (see `NOTICE`).
