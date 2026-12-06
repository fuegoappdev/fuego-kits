# Export User Data

Give a user a copy of their data from Firestore, the Realtime Database, Cloud
Storage and Authentication: the access request of the GDPR (article 15) and
of similar laws, the counterpart of the Delete User Data kit. A signed-in user
asks for it from your app, or an admin asks for it for any user; the kit
writes a zip file (or a folder) to Cloud Storage and keeps a status document
the app can watch.

> **Read this first.**
>
> - **The kit exports only the paths you list.** It cannot find where a
>   user's data lives: a collection you forget is not in the export. The
>   settings are written like Delete User Data's, so list the same paths in
>   both kits.
> - **The export holds personal data.** Anyone who can read the output
>   folder can read every export. Give users read access to their own folder
>   only (the Storage rule below) and nobody else.
> - **Your security rules must forbid client writes to `EXPORTS_COLLECTION`.**
>   A document created there with a `uid` is an admin's request for that
>   user's data (rule below).

## What it does

Four functions:

| Function | Kind | What it does |
| --- | --- | --- |
| `requestExport` | Callable | A signed-in user asks for their own data. It only ever exports the caller (`request.auth.uid`); nothing in the request can name another user. Returns `{exportId, statusPath}`. |
| `onExportRequested` | Firestore, on create in `EXPORTS_COLLECTION` | A document created with just `{uid: "…"}` (by an admin, the console, Fuego or a backend) is an admin request for that user. Documents the kit writes itself carry a `status` and are ignored. |
| `runExport` | Task queue | Writes one export, then marks it done. Up to 30 minutes, 1 GiB of memory, two exports at a time. |
| `deleteExpiredExports` | Scheduled, every 6 hours | Deletes the exports past their retention. |

**Limits.** A user has one export at a time (`already-exists` while one is
pending or running), and may ask again `MIN_INTERVAL_HOURS` after their last
one started (`resource-exhausted`, with `details.retryAfterSeconds`). An
unauthenticated call is refused with `unauthenticated`. With
`ENFORCE_APP_CHECK`, calls without a valid App Check token are refused. Admin
requests have no interval limit.

**What is exported**, under `<OUTPUT_PREFIX>/<uid>/<export id>.zip` (or the
folder `<OUTPUT_PREFIX>/<uid>/<export id>/` with `ZIP` off):

| File | From | Content |
| --- | --- | --- |
| `auth.json` | Authentication (`INCLUDE_AUTH_RECORD`) | The user record: uid, email, phone, providers, sign-in times, custom claims. Never the password hash or salt. |
| `firestore/<path>.json` | A document of `FIRESTORE_PATHS` | `{"path": …, "data": …}` |
| `firestore/<path>.ndjson` | A collection of `FIRESTORE_PATHS` | One document per line, `{"path": …, "data": …}`. Subcollections are not followed: list them too. |
| `firestore/<collection>.where-<field>.ndjson` | `FIRESTORE_QUERIES` | The documents whose field equals the uid, one per line. |
| `database/<path>.json` | `RTDB_PATHS` | The value at the path. |
| `storage/<bucket>/<object>` | `STORAGE_PATHS` | A copy of each file: the object itself, or every object under the folder. |
| `manifest.json` | | `{uid, exportId, createdAt, sources, files: [{path, bytes}], notes}`, written last. `notes` lists what was configured but held nothing for this user (a missing document, an empty collection, a null path, no file). |

Firestore values are plain JSON: timestamps as ISO 8601 strings, references
as their path, geopoints as `{latitude, longitude}`, bytes as base64.

**The status document** `EXPORTS_COLLECTION/<export id>`:

| Field | Meaning |
| --- | --- |
| `uid` | The user exported. |
| `status` | `pending` → `running` → `done` or `error`; `expired` once deleted. |
| `requestedBy` | `user` or `admin`. |
| `createdAt`, `startedAt`, `finishedAt` | Timestamps. |
| `bucket`, `storagePath` | Where the export is: the `.zip` object or the folder (ending in `/`). |
| `files`, `bytes` | How many files and bytes (before compression), the manifest included. |
| `expiresAt` | When `deleteExpiredExports` deletes it. |
| `error` | A short code (`permission-denied`, `invalid-settings`, …), never data. A failed export's partial output is deleted at `expiresAt` too. |

**Retention.** An export is deleted `RETENTION_DAYS` after it finishes (an
export that failed, or whose run died, as well). Only objects under
`OUTPUT_PREFIX` are ever deleted: change `OUTPUT_PREFIX` and the exports
written under the old one stay where they are. An export that cannot be
deleted (its bucket gone, an object under a hold) is logged and tried again on
the next run; the others go on. One run handles up to 2,000 expired exports.

**Duplicates.** Every function is safe to run twice: a request is enqueued
under a task id made from its export id, a delivered-again task finds the
export already done (or, while it is still running, fails so Cloud Tasks tries
again 15 minutes later), and a run that died is taken over after 40 minutes.

**Logs** carry the export id and the counts, never the user's data, email or
the content of a file.

## What it costs

- **Cloud Functions:** one callable call and one task per export, plus a
  Firestore trigger per status document created and four scheduled runs a day.
  `runExport` runs with 1 GiB of memory for as long as the export takes.
- **Firestore:** one read per exported document (paged by 500), a few reads and
  writes of the status document, and one query per request (the user's
  previous exports).
- **Realtime Database:** the download of each listed path.
- **Cloud Storage:** reading each exported file and storing the export for
  `RETENTION_DAYS`. A zip export streams every file through the function; a
  folder export copies files on the server side.
- **Authentication:** one user lookup per export.

## Before you install

- A project on the Blaze plan (Cloud Functions, Cloud Tasks).
- Write down where your users' data lives, as for Delete User Data.
- **Storage rule** so a user can download their own exports (adapt the folder
  to `OUTPUT_PREFIX`):

  ```
  rules_version = '2';
  service firebase.storage {
    match /b/{bucket}/o {
      match /user-exports/{uid}/{allPaths=**} {
        allow read: if request.auth != null && request.auth.uid == uid;
        allow write: if false;
      }
    }
  }
  ```

- **Firestore rule** for the status documents (adapt to `EXPORTS_COLLECTION`):
  users may read their own, nobody may write from a client.

  ```
  match /user_exports/{exportId} {
    allow read: if request.auth != null && resource.data.uid == request.auth.uid;
    allow write: if false;
  }
  ```

- **Size and time.** One export must finish in 30 minutes, the longest a task
  queue function may run. The zip is streamed (one file at a time, never the
  whole archive in memory), so memory is not the limit; time is. Exports of
  several gigabytes, or of a collection with hundreds of thousands of
  documents, may not fit: try your largest user first.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `FIRESTORE_PATHS` | empty | Documents and collections, separated by commas, `{UID}` for the user's id: `users/{UID},users/{UID}/orders`. Even number of segments = a document, odd = a collection. |
| `FIRESTORE_QUERIES` | empty | `collection:field` pairs, separated by commas: `orders:userId` exports the documents of `orders` whose `userId` is the uid. A field path with dots reaches into maps (`owner.uid`). |
| `DATABASE` | `(default)` | The Firestore database of the data and of the status documents. |
| `DATABASE_REGION` | | Where that database is: the functions deploy to its region. |
| `SELECTED_DATABASE_INSTANCE` | empty | The Realtime Database instance id (empty: the project's default). |
| `SELECTED_DATABASE_LOCATION` | `us-central1` | Its location. |
| `RTDB_PATHS` | empty | Realtime Database paths, separated by commas, with `{UID}`. |
| `STORAGE_PATHS` | empty | Files or folders, separated by commas, each starting with its bucket; `{DEFAULT}` is the default bucket: `{DEFAULT}/uploads/{UID},my-logs/{UID}-logs.txt`. A path is a file or a folder: `uploads/u1` exports `uploads/u1` and `uploads/u1/…`, never `uploads/u10`. |
| `INCLUDE_AUTH_RECORD` | `true` | Adds `auth.json`. |
| `OUTPUT_BUCKET` | the default bucket | Where the exports are written. |
| `OUTPUT_PREFIX` | `user-exports` | The folder of the exports. Nothing in it is ever exported, and nothing outside it is ever deleted. |
| `ZIP` | `true` | One `.zip` per export; off writes a folder of files. |
| `EXPORTS_COLLECTION` | `user_exports` | The status documents, and where admins create requests. |
| `RETENTION_DAYS` | `7` | Days an export is kept after it finishes. |
| `MIN_INTERVAL_HOURS` | `24` | Hours a user waits between two exports. |
| `ENFORCE_APP_CHECK` | `false` | Refuse `requestExport` calls without a valid App Check token. |

## What gets created

- The four functions above, named `kit-<instance>-<function>`.
- A Cloud Tasks queue for `runExport` and a Cloud Scheduler job for
  `deleteExpiredExports`.
- The status documents in `EXPORTS_COLLECTION`, and the exports under
  `OUTPUT_PREFIX` in `OUTPUT_BUCKET`. The retention removes the exports; the
  status documents stay, marked `expired`, as a record.
- The kit's service account gets: Cloud Datastore User (status documents and
  reads), Firebase Realtime Database Viewer, Storage Object Admin (reads the
  files, writes and deletes the exports), Firebase Authentication Viewer
  (`getUser`), Cloud Tasks Enqueuer, Eventarc Event Receiver (the Firestore
  trigger) and Cloud Run Invoker (tasks, schedule and trigger call the
  functions).

## Try it

The kit changes none of your data: it only reads, and deletes nothing but its
own expired exports, so it has no simulate mode. Try it on a test user.

From your app, call the function, then watch the status document:

```js
import { getFunctions, httpsCallable } from "firebase/functions";
import { doc, getFirestore, onSnapshot } from "firebase/firestore";
import { getDownloadURL, getStorage, ref } from "firebase/storage";

// The deployed name is kit-<instance id>-requestExport.
const requestExport = httpsCallable(getFunctions(), "kit-export-user-data-requestExport");

const { data } = await requestExport();
const stop = onSnapshot(doc(getFirestore(), data.statusPath), async (snap) => {
  const s = snap.data();
  if (s?.status === "done") {
    stop();
    const url = await getDownloadURL(ref(getStorage(), s.storagePath));
    window.location.assign(url);
  } else if (s?.status === "error") {
    stop();
    console.error("export failed:", s.error);
  }
});
```

A refused call rejects with the code `unauthenticated`, `already-exists`
(`details.exportId` is the export in progress) or `resource-exhausted`
(`details.retryAfterSeconds`).

As an admin, create a document in `EXPORTS_COLLECTION` with only a `uid`
field (from the Firebase console or from Fuego), then watch it: the kit adds
`status` and the rest.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. The
exports still under `OUTPUT_PREFIX` and the status documents stay: delete the
folder and the collection if you no longer need them.
