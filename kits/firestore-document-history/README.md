# Keep Document History

Records every change of the documents of a Firestore collection: what changed, when and who.

**Cost, in short:** one extra document write (and one function run) for every
write to the collection, and the history's storage: about the size of the
documents for each change with `STORE=after`, about twice that with
`before-and-after`, much less with `changed-fields`.

## What it does

One function, `recordDocumentChange`, runs on every write to a document of
`COLLECTION_PATH` (created, updated or deleted) and writes one history entry:

| Field | What it holds |
| --- | --- |
| `path` | The document's path, `users/alice`. |
| `type` | `created`, `updated` or `deleted`. |
| `at` | When the change happened (a timestamp). |
| `eventId` | The change's id, also the entry's id. |
| `actor` | `{type, id}`: who made the change, as Firestore reports it (below). `id` is left out when Firestore gives none. |
| `changedFields` | The field paths that changed, sorted: every top-level field of a created or deleted document; for an update the deepest changed path (`address.city`), arrays as a whole. |
| `after` | The document after the change (`STORE` `after` or `before-and-after`; not on a delete). |
| `before` | The document before the change (`STORE=before-and-after`; not on a create). |
| `changes` | Only the new values of the changed fields, nested as in the document (`STORE=changed-fields`). |
| `removedFields` | The changed fields that no longer exist (`STORE=changed-fields`). |
| `collection`, `documentId` | The document's collection path and id (`HISTORY_LOCATION=collection` only, for queries). |
| `expireAt` | `at` plus `RETENTION_DAYS` (only when it is above 0). |
| `truncated` | `true` when the entry was cut to stay under Firestore's 1 MiB document limit: `before` goes first, then `after` (or `changes`); `changedFields` always stays. |

**Who made the change.** Firestore reports the principal with the event
(`authType`, `authId`). `actor.type` is one of `service_account` (the Admin SDK,
a server, Fuego with a service account: `id` is the account's email),
`api_key`, `system` (Google itself, for example a TTL deletion),
`unauthenticated`, or `unknown` (any other principal, a signed-in user of your
app among them). Check the values on your own project before you rely on them:
Google documents the types, not what each client reports.

**Where entries go.** `HISTORY_LOCATION=subcollection` (default) writes
`<document>/<HISTORY_NAME>/<event id>`, so a document's history lives under it
and survives its deletion. `collection` writes `<HISTORY_NAME>/<event id>` at the
top of the database, with `path`, `collection` and `documentId` for queries.
Documents inside a collection named `HISTORY_NAME` are never recorded, so the
history never records itself.

**Skipped writes.** A write that changes nothing, and an update that changes
only `IGNORE_FIELDS`, record nothing. Once an update is recorded, its ignored
fields are listed and stored like the others.

**Once per change.** The entry's id is the change's id and is written with
`create`: a change delivered twice is recorded once. A failed write makes the
function fail and the change is delivered again (retries are on). Changes can
arrive out of order: sort by `at`.

Logs carry the event id, the change type and the number of changed fields,
never the document's content.

## What it costs

- One function run and one document write per write to the collection.
- Storage of the entries (see the first lines), and their index entries: add
  single-field index exemptions on `after`, `before` and `changes` of the
  `HISTORY_NAME` collection group if you never query inside them.
- Nothing is deleted unless you set `RETENTION_DAYS` **and** turn on the TTL
  policy (below).

## Before you install

- The project is on the Blaze plan; Cloud Functions, Eventarc and Firestore are
  turned on.
- Pick the history location: a subcollection is simplest to read per document;
  a top-level collection is simplest to query across documents.
- History is not a backup: it shares the database and can be deleted with it.
  Use Firestore's scheduled backups or point-in-time recovery for that.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `COLLECTION_PATH` | — | The collection whose documents get a history, wildcards allowed (`users/{uid}/orders`). |
| `DATABASE` | `(default)` | The Firestore database; the history goes to the same one. |
| `DATABASE_REGION` | — | The database's location; the function runs in the matching region. |
| `HISTORY_LOCATION` | `subcollection` | `subcollection` under each document, or `collection` at the top. |
| `HISTORY_NAME` | `_history` | The history collection's id. |
| `STORE` | `after` | `after`, `before-and-after` or `changed-fields`. |
| `IGNORE_FIELDS` | empty | Fields whose changes alone record nothing (`updatedAt`, `stats.views`). |
| `RETENTION_DAYS` | `0` | Days until `expireAt`; 0 sets none. |

### Reading the history

History of one document, newest first (Admin SDK; the client SDKs read the same):

```js
// HISTORY_LOCATION=subcollection
db.collection("users/alice/_history").orderBy("at", "desc").limit(20);
// HISTORY_LOCATION=collection
db.collection("_history").where("path", "==", "users/alice").orderBy("at", "desc").limit(20);
```

Everything one principal changed:

```js
// subcollection: a collection group query
db.collectionGroup("_history").where("actor.id", "==", uid).orderBy("at", "desc");
// collection
db.collection("_history").where("actor.id", "==", uid).orderBy("at", "desc");
```

Both need a composite index you create once (`firestore.indexes.json`, then
`firebase deploy --only firestore:indexes`; or follow the link in the first
query's error). Use `"queryScope": "COLLECTION_GROUP"` for the subcollection
location, `"COLLECTION"` for the top-level one; the `path` query of the
`collection` location needs the same index with `path` in place of `actor.id`:

```json
{
  "indexes": [
    {
      "collectionGroup": "_history",
      "queryScope": "COLLECTION_GROUP",
      "fields": [
        { "fieldPath": "actor.id", "order": "ASCENDING" },
        { "fieldPath": "at", "order": "DESCENDING" }
      ]
    }
  ]
}
```

### Deleting old entries (TTL)

`RETENTION_DAYS` only sets `expireAt`. Firestore deletes expired entries once a
TTL policy covers them, which you turn on once:

1. Google Cloud console → Firestore → your database → **Time-to-live (TTL)**.
2. **Create policy**: collection group `_history` (your `HISTORY_NAME`),
   timestamp field `expireAt`. Save; it takes a few minutes to become active.

Or: `gcloud firestore fields ttls update expireAt --collection-group=_history --enable-ttl --database='(default)'`.
Expired entries are deleted within about a day, not at the second; each
deletion counts as a document delete.

### Keeping the history read-only

The function writes with the Admin SDK, which security rules do not apply to.
Give clients read access only where they should have it, and no write access:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // HISTORY_LOCATION=subcollection: every _history subcollection, at any depth.
    match /{document=**}/_history/{entry} {
      allow read: if request.auth != null && request.auth.token.admin == true;
      allow write: if false;
    }
  }
}
```

For the `collection` location, match `/_history/{entry}` instead.

## What gets created

- The function `recordDocumentChange` (2nd gen, retries on), triggered by
  Eventarc on writes to `COLLECTION_PATH/{documentId}` with the writer's
  identity.
- Its service account roles: `roles/datastore.user` (writes the entries),
  `roles/eventarc.eventReceiver` and `roles/run.invoker` (receives the events).
- The history entries, in the collection chosen above. Uninstalling leaves them.

## Try it in simulate mode

This kit only adds documents in its own collection, so it has no simulate mode.
Try it on a test collection first: install it with `COLLECTION_PATH` set to a
scratch collection, edit a document there from Fuego, and open its `_history`
subcollection.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`. The
history entries, the TTL policy and any index you created stay: delete them
by hand if you no longer need them.
