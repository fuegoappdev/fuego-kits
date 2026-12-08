# Create User Documents

Creates a Firestore document for every Firebase Authentication user, at sign-up and for the users that already exist.

Most apps keep one document per user (`users/{uid}`). Creating it from the app
races the first screen and can be forged by any client; this kit creates it on
the server, from the account itself.

## What it does

- **`onUserCreatedDoc`** runs when an account is created (event
  `google.firebase.auth.user.v2.created`) and creates `USERS_COLLECTION/{uid}`
  with `uid`, the fixed values of `EXTRA_FIELDS` and the account fields picked in
  `FIELDS`. A value the account does not have (an anonymous user has no email) is
  left out, never written as `null`. `createdAt` is a Firestore timestamp;
  `providerIds` is a list (`["password", "google.com"]`, `[]` for an anonymous
  user).
- **When the document already exists** (your app wrote it first, or the event is
  delivered twice), `ON_EXISTING=merge-missing` adds, in a transaction, only the
  fields the document lacks: a value your app wrote always wins. `skip` leaves it
  as it is.
- **`onUserDeletedDoc`** runs when an account is deleted: `ON_DELETE=keep` leaves
  the document, `delete` deletes it, `mark` sets `deletedAt` (a server timestamp)
  on it when it exists, once.
- **`backfillUsers`** (a task queue) creates the documents of the accounts that
  already exist. It runs once, right after the first install, and only when
  `BACKFILL` is on. Each task lists one page of 1,000 accounts, reads their
  documents with one request, creates the missing ones in batches of 500 (with the
  same `ON_EXISTING` rule if a sign-up races it) and queues the next page, at most
  one page a second. The last page logs the totals (`backfill done`).

Every handler is safe to run twice: events are delivered at least once, and a
failed Firestore write is retried. A wrong setting (an `EXTRA_FIELDS` that is not a
JSON object, a path that is not a collection) is logged as an error and nothing is
written, without retries.

Logs carry the event id and the result (`created`, `merged`, `existing`,
`marked`…), never the email or the document.

Later changes to the account (a new email, a new display name) are **not**
copied: Firebase Authentication sends no event for them.

### Security rules

The kit writes with admin rights, so your rules only decide what clients can do.
A common start, letting each user read their own document and change only the
fields you allow:

```
match /users/{uid} {
  allow read: if request.auth != null && request.auth.uid == uid;
  allow update: if request.auth != null && request.auth.uid == uid
    && request.resource.data.diff(resource.data).affectedKeys().hasOnly(["displayName", "photoURL"]);
  allow create, delete: if false;
}
```

If the app writes the document first (`allow create` for its owner), keep
`ON_EXISTING=merge-missing`: the kit then only fills in what is missing.

### With the Delete User Data kit

If Delete User Data is installed and removes `users/{uid}`, leave *When the
account is deleted* (`ON_DELETE`) on `keep`: two kits acting on the same document
would race.

## What it costs

- **Per sign-up:** one function run and one document write (two reads and a write
  more when the document already exists and `merge-missing` fills it).
- **Per deleted account:** nothing with `keep`; one delete, or one read and one
  write with `mark`.
- **Backfill, once:** one document read per existing account, one write per
  missing document, and one task per 1,000 accounts. 100,000 accounts cost 100,000
  reads, up to 100,000 writes and 100 short function runs.

The functions run on Cloud Run (the Blaze plan is required); at these volumes most
projects stay inside the free tiers.

## Before you install

- The project is on the **Blaze** plan, with Firestore and Firebase Authentication
  turned on.
- **To confirm on a real project:** the 2nd gen user events
  (`google.firebase.auth.user.v2.created` / `.deleted`) are delivered through
  Eventarc; whether they need the Identity Platform upgrade has not been checked
  yet on a deployed project. Whether accounts added with `auth:import` /
  `importUsers` fire the created event is not confirmed either (the Auth emulator
  does not fire it for imports: run the backfill for them).
- Pick the collection: `users` unless your app already uses another one.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `USERS_COLLECTION` | `users` | The collection of user documents, one per uid. A nested collection works (`tenants/acme/users`). |
| `DATABASE` | `(default)` | The Firestore database that holds it. |
| `DATABASE_REGION` | none | The database's location (`nam5`, `eur3`, `europe-west1`…). The functions deploy to the matching Cloud Run region, next to the data. |
| `FIELDS` | email, displayName, photoURL, createdAt | Which account fields to copy: `email`, `displayName`, `photoURL`, `phoneNumber`, `emailVerified`, `providerIds`, `createdAt`. `uid` is always written. |
| `EXTRA_FIELDS` | empty | A JSON object of fixed values for every new document, e.g. `{"role":"user"}`. The account's fields win over the same key; `uid` cannot be set. |
| `ON_EXISTING` | `merge-missing` | `merge-missing` adds only the missing fields; `skip` leaves the document. |
| `ON_DELETE` | `keep` | `keep`, `delete` the document, or `mark` it with `deletedAt`. |
| `BACKFILL` | off | After the first install, create the documents of the accounts that already exist. |

Changing a setting later applies to new events only: the backfill runs once, after
the first install.

## What gets created

- Three functions: `onUserCreatedDoc` and `onUserDeletedDoc` (Auth event triggers)
  and `backfillUsers` (a Cloud Tasks queue of the same name).
- The functions' service account gets `roles/datastore.user` (the writes),
  `roles/firebaseauth.viewer` (the backfill's account list),
  `roles/cloudtasks.enqueuer` (the backfill's next page),
  `roles/eventarc.eventReceiver` and `roles/run.invoker` (event delivery).
- APIs: Firestore, Identity Toolkit (Firebase Authentication), Cloud Tasks.
- One document per account in `USERS_COLLECTION`.

## Try it in simulate mode

This kit has no simulate mode: it only creates documents, and deletes one only
when you pick `ON_DELETE=delete`. To try it safely:

1. Install it with `BACKFILL` off, or on a test project, or with
   `USERS_COLLECTION` set to a scratch collection (`users_try`).
2. Sign up a test account and check its document in Fuego.
3. Delete that account and check what `ON_DELETE` did.
4. Point `USERS_COLLECTION` at the real collection when it looks right; turn on
   `BACKFILL` only on a fresh install (it runs after the first deploy).

The Firebase emulators run the two event functions (Auth + Firestore + Functions);
they never run the backfill, which starts from a deploy hook.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. The user
documents stay: delete the collection yourself if you no longer want them.
