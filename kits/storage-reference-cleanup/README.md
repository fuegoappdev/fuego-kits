# Delete Files with Their Document

Deletes the Cloud Storage files a Firestore document points to when the document is deleted.

## What it does

When a document of `COLLECTION_PATH` is deleted, `onDeleted` deletes, in
`BUCKET` only:

- **the files its fields reference**: each field of `FILE_FIELDS` may hold one
  reference or an array of them, at the top level or inside a map
  (`images.cover`);
- **its folder**, when `PREFIX_TEMPLATE` is set: every file whose name starts
  with the folder built from the document's path, at every level below it. For
  `COLLECTION_PATH=posts` and `PREFIX_TEMPLATE=posts/{documentId}/`, deleting
  `posts/p1` deletes `posts/p1/cover.png` and `posts/p1/drafts/a.png`, but not
  `posts/p10/x.png`.

A folder of more than 500 files is deleted one page of 500 at a time: the first
page in `onDeleted`, each further page in a `deletePrefixPage` task.

With `ON_UPDATE`, `onUpdated` also deletes a file when an update removes its
reference from the file fields. A reference that moves from one file field to
another, or is rewritten in another form (a `gs://` URL that becomes a download
URL), is kept: only the files the document no longer points to are deleted. An
update never touches the folder.

### Accepted references

| Form | Example |
| --- | --- |
| `gs://` URL | `gs://my-project.firebasestorage.app/posts/p1/cover.png` |
| Firebase download URL (`getDownloadURL()`) | `https://firebasestorage.googleapis.com/v0/b/my-project.firebasestorage.app/o/posts%2Fp1%2Fcover.png?alt=media&token=…` |
| Cloud Storage URL | `https://storage.googleapis.com/my-project.firebasestorage.app/posts/p1/cover.png` (also `storage.cloud.google.com`) |
| Bare path in `BUCKET` | `posts/p1/cover.png` or `/posts/p1/cover.png` |

These are the forms the Firebase Web SDK's own `ref(storage, url)` accepts. A
download URL of the Storage emulator (`http://127.0.0.1:9199/v0/b/…`) is accepted
too. Anything else is ignored: a URL of another host, a reference to another
bucket (logged as a warning, with a count, never deleted), an empty value, a
path ending in `/`, a path with an empty, `.` or `..` segment. Bucket names are
compared without regard to case; a project created before October 2024 has a
`<project>.appspot.com` default bucket, a newer one `<project>.firebasestorage.app`.

### Guards

- **One bucket.** Only `BUCKET`, never a bucket named by the document.
- **`ALLOWED_PREFIX`.** Files outside this folder are never deleted, whatever the
  document says. `uploads` and `uploads/` both mean the folder `uploads/`
  (`uploads-private/x.png` is outside it).
- **A folder belongs to one document.** `PREFIX_TEMPLATE` must end with `/`, use
  only wildcards of the collection path, and hold `{documentId}`. A template of
  `users/{uid}/` on `users/{uid}/orders` would delete a user's files with each of
  their orders, so it is refused. An event whose folder cannot be filled (an empty
  value, a value holding `/`, `.` or `..`) gets no folder deletion and a warning.
- **`MAX_OBJECTS_PER_DOCUMENT`** (default 1,000) counts the referenced files and
  the folder's files together. More references than that: nothing is deleted and
  an error is logged. A folder that would pass it: the deletion stops at the page
  that would pass it, with an error in the logs, and the rest stays.
- A setting that cannot work (no `FILE_FIELDS` and no `PREFIX_TEMPLATE`, a
  template refused as above) is logged as an error on every event and nothing is
  deleted.
- A deletion that fails (other than "already gone") makes the function fail after
  the other deletions, and the event, or the task, is retried. Running again is
  safe: a file already gone counts as deleted.

### A file used by two documents is deleted with the first

The kit cannot know whether another document points to the same file: when
either document is deleted, the file goes. If your documents share files (a
default avatar, a picture copied between posts), keep those outside
`ALLOWED_PREFIX`, or do not use this kit for that collection. Turn on the
bucket's soft delete (below) in any case.

Logs carry the event id, the document's path and the names of the files (a
sample of at most 20 per line, with the count): never the document's content.

## What it costs

- One `onDeleted` invocation per deleted document of the collection, one
  `deletePrefixPage` invocation per further page of 500 files.
- **`onUpdated` runs on every update of the collection, even when `ON_UPDATE`
  is No**: a kit cannot leave a function out by a setting, so it is deployed and
  returns at once. On a collection with many updates that is many short, billed
  invocations.
- Cloud Storage operations: one list per page of 500 (a Class A operation);
  deletions themselves are free. With soft delete on, deleted files are kept,
  and billed as stored data, for the retention period.

## Before you install

- The project must be on the Blaze plan.
- **Turn on soft delete for the bucket before you switch to Enforce.** Then a
  file deleted by mistake can be restored during the retention period (7 days by
  default). Fuego's Storage page shows soft-deleted files and restores them; so
  does the Google Cloud console.
- **The Storage role is project-wide.** The kit's service account gets
  `roles/storage.objectUser` on the whole project, not only on `BUCKET`: a role
  declared by a kit cannot name one bucket. `BUCKET` and `ALLOWED_PREFIX` are what
  keep the kit to one folder; if that is not enough for you, remove the project
  role after installing and grant the account `roles/storage.objectUser` on the
  bucket alone.
- Know where your Firestore database is (Firestore page of the console):
  `DATABASE_REGION` places the functions next to it.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `COLLECTION_PATH` | (required) | The collection whose deleted documents take their files with them, wildcards allowed (`users/{uid}/posts`). `{documentId}` is added for you. |
| `DATABASE` | `(default)` | The Firestore database that holds the collection. |
| `DATABASE_REGION` | (required) | Where that database is; the functions deploy to the matching Cloud Run region. |
| `BUCKET` | the project's default bucket | The bucket the files are deleted from. |
| `FILE_FIELDS` | empty | The fields that hold references: `photo`, `gallery`, `images.cover`. |
| `PREFIX_TEMPLATE` | empty | The document's folder, for example `posts/{documentId}/`. Empty: no folder. |
| `ALLOWED_PREFIX` | empty (whole bucket) | Files outside this folder are never deleted. |
| `ON_UPDATE` | No | Also delete a file when an update removes its reference. |
| `MODE` | `simulate` | `simulate` logs the files it would delete and deletes nothing; `enforce` deletes them. |
| `MAX_OBJECTS_PER_DOCUMENT` | 1000 | Most files one document may delete, references and folder together. |

At least one of `FILE_FIELDS` and `PREFIX_TEMPLATE` must be set.

## What gets created

- `onDeleted`: Firestore trigger on deleted documents of
  `<COLLECTION_PATH>/{documentId}` in `DATABASE`, retried on failure.
- `onUpdated`: Firestore trigger on updated documents of the same path.
- `deletePrefixPage`: a Cloud Tasks queue function (up to 5 tries, 6 at a time).
- Roles for the kit's service account: `roles/storage.objectUser` (list and
  delete files), `roles/cloudtasks.enqueuer` (queue the next folder page),
  `roles/eventarc.eventReceiver` and `roles/run.invoker` (receive the Firestore
  events and the tasks).
- APIs: Firestore, Cloud Storage, Cloud Tasks.

The kit stores nothing in Firestore: a folder's page token and counts travel in
the task.

## Try it in simulate mode

1. Install with `MODE=simulate` (the default) and your file fields or folder.
2. Delete a test document that references a few files.
3. In the logs of `onDeleted` (Fuego's Functions page, or the Cloud console),
   read the `[simulate] Would delete the referenced files.` and
   `[simulate] Would delete a page of the document's folder.` lines: the count,
   a sample of the names, and `The document's folder is done (simulated).` with
   the folder's total. Nothing was deleted.
4. Turn on the bucket's soft delete, then set `MODE` to `enforce`.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. Files
already deleted stay deleted (restore them from soft delete while you can).
