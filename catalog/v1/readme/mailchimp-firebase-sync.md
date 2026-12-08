# Manage Marketing with Mailchimp

Syncs your Firebase users and Firestore data with a Mailchimp audience, for
sending personalized email marketing campaigns.

This kit replaces Mailchimp's Firebase Extension
`mailchimp/mailchimp-firebase-sync` (0.5.4), which stops working with Firebase
Extensions on 2027-03-31 and is no longer maintained by Mailchimp. It is a
port: same five functions, same settings, same document formats. See
"Migrating from the extension" below.

## What it does

- **`addUserToList`**: when a Firebase Authentication user is created, adds
  their email address to the audience `MAILCHIMP_AUDIENCE_ID` with the status
  `MAILCHIMP_CONTACT_STATUS` (`subscribed`, or `pending` for double opt-in). A
  user without an email (anonymous, phone) is skipped.
- **`removeUserFromList`**: when a user is deleted, removes their email
  address from the audience.
- **`memberTagsHandler`**: when a document of
  `MAILCHIMP_MEMBER_TAGS_WATCH_PATH` is written, turns the values of the
  configured fields into Mailchimp tags of the subscriber: new values become
  active tags, removed values inactive ones.
- **`mergeFieldsHandler`**: when a document of
  `MAILCHIMP_MERGE_FIELDS_WATCH_PATH` is written, copies the changed fields to
  the subscriber's merge fields (and, optionally, their status), creating the
  subscriber when missing.
- **`memberEventsHandler`**: when a document of
  `MAILCHIMP_MEMBER_EVENTS_WATCH_PATH` is written, sends every event name added
  to the configured fields as a Mailchimp member event, which can start
  Mailchimp automations.

Subscribers are found by their email address (Mailchimp's subscriber hash, the
MD5 of the lowercased address). The Firestore handlers read the address from
the document before the write, or after it when it had none.

A Mailchimp answer of 404 (for example a member not created yet) is retried up
to `MAILCHIMP_RETRY_ATTEMPTS` times, with a short backoff, by every function
but `addUserToList`. Other errors are logged and not retried.

## What it costs

- Cloud Functions (2nd gen), Cloud Firestore and Firebase Authentication, which
  have associated charges beyond their no-cost tier. Your project must be on the
  Blaze (pay as you go) plan.
- [Mailchimp](https://mailchimp.com/pricing): you need a Mailchimp account, and
  you are responsible for its charges and limits.

## Before you install

- Set up [Firebase Authentication](https://firebase.google.com/docs/auth) to
  manage your users, and a
  [Cloud Firestore database](https://firebase.google.com/docs/firestore/quickstart)
  if you use the tags, merge fields or events.
- Have a Mailchimp account, an audience and an API key. The key ends with its
  data center (`…-us6`): the kit sends its requests there.

### Privacy

This kit sends your users' email addresses to Mailchimp, and every document
field you map in the three configurations below. Make sure your privacy policy
and your users' consent cover it. The function logs name the user ids, the
audience and the subscriber hashes, as the extension's did, never the API key.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `MAILCHIMP_API_KEY` | (none) | Your Mailchimp API key or OAuth token, in the form `key-dc` (for example `0123…-us6`). A plain setting, as in the extension, not a secret. |
| `MAILCHIMP_AUDIENCE_ID` | (none) | The audience new users join: in Mailchimp, Audience ▸ Settings ▸ Audience ID (for example `27735fc60a`). |
| `MAILCHIMP_RETRY_ATTEMPTS` | `2` | How many times a 404 answer is retried, from 0 to 9. |
| `MAILCHIMP_CONTACT_STATUS` | `subscribed` | The status of a new member: `subscribed` (receives campaigns) or `pending` (must confirm first). |
| `MAILCHIMP_MEMBER_TAGS_WATCH_PATH` | `_unused_` | The collection whose documents drive member tags. |
| `MAILCHIMP_MEMBER_TAGS_CONFIG` | `{}` | The member tags configuration (below). `{}` turns the function off. |
| `MAILCHIMP_MERGE_FIELDS_WATCH_PATH` | `_unused_` | The collection whose documents drive merge fields. |
| `MAILCHIMP_MERGE_FIELDS_CONFIG` | `{}` | The merge fields configuration (below). `{}` turns the function off. |
| `MAILCHIMP_MEMBER_EVENTS_WATCH_PATH` | `_unused_` | The collection whose documents drive member events. |
| `MAILCHIMP_MEMBER_EVENTS_CONFIG` | `{}` | The member events configuration (below). `{}` turns the function off. |
| `DATABASE_REGION` | (empty) | Added by the kit. Where the `(default)` Firestore database is located (`nam5`, `eur3`, `europe-west1`…). Empty deploys the Firestore functions in the region chosen for the kit. Set it when a deploy says the Firestore triggers must run in a region allowed for the database: `nam5` and `nam7` deploy to `us-central1`, `eur3` to `europe-west1`. |

The functions you do not use stay deployed, as in the extension: with a `{}`
configuration they do nothing, and the default path `_unused_` is a collection
nobody writes to.

The three configurations are JSON. A configuration that is not valid JSON, or
does not match its format, is logged when the functions start
(`Error when initializing extension`, or `<setting> syntax is invalid`), and the
function then does nothing. Field paths are [JMESPath](https://jmespath.org/)
queries.

### Member tags

```json
{
  "memberTags": ["jobTitle", { "documentPath": "meta.tags[*].value" }],
  "subscriberEmail": "emailAddress"
}
```

- `memberTags` (required): the fields that hold tags, as a path or as
  `{ "documentPath": "…" }`. A field may hold one value or a list.
- `subscriberEmail` (required): the field holding the subscriber's email.

With this document in the watched collection, the subscriber gets the tags
`Marketing Manager`, `red` and `team1`:

```json
{
  "emailAddress": "ada@example.com",
  "jobTitle": "Marketing Manager",
  "meta": { "tags": [{ "label": "Red", "value": "red" }, { "label": "Team 1", "value": "team1" }] }
}
```

### Merge fields

```json
{
  "mergeFields": {
    "firstName": "FNAME",
    "lastName": { "mailchimpFieldName": "LNAME", "when": "always" },
    "address.city": { "mailchimpFieldName": "ADDRESS.city" },
    "birthday": { "mailchimpFieldName": "BIRTHDAY", "typeConversion": "timestampToDate" },
    "age": { "mailchimpFieldName": "AGE", "typeConversion": "stringToNumber" }
  },
  "statusField": { "documentPath": "meta.optIn", "statusFormat": "boolean" },
  "subscriberEmail": "emailAddress"
}
```

- `mergeFields` (required): document field path → Mailchimp merge field name,
  or an object with `mailchimpFieldName` (required; a dotted name such as
  `ADDRESS.city` fills an object merge field), `typeConversion` (`none`,
  `timestampToDate` for a Firestore Timestamp to `YYYY-MM-DD` in UTC,
  `stringToNumber`) and `when` (`changed`, the default, or `always`: sent on
  every write of the document).
- `statusField` (optional): a field holding the subscriber's status,
  `documentPath` (required) and `statusFormat` (`string`, the default, sent as
  is; `boolean`: truthy is `subscribed`, otherwise `unsubscribed`).
- `subscriberEmail` (required): the field holding the subscriber's email. A
  subscriber who does not exist yet is created with `MAILCHIMP_CONTACT_STATUS`.

### Member events

```json
{
  "memberEvents": ["activity", { "documentPath": "meta.events[*].title" }],
  "subscriberEmail": "emailAddress"
}
```

- `memberEvents` (required): the fields holding event names, one value or a
  list. Only names added by a write are sent; a removed name sends nothing.
- `subscriberEmail` (required): the field holding the subscriber's email.

Writing `activity: ["registered", "paid"]` over `activity: ["registered"]`
sends one event, `paid`.

## What gets created

- Five 2nd gen functions, deployed as `kit-<instance>-<name>`:
  `addUserToList` and `removeUserFromList` (Firebase Authentication user
  created and deleted events), `memberTagsHandler`, `mergeFieldsHandler` and
  `memberEventsHandler` (every write to a document directly inside their
  watched collection of the `(default)` database).
- A service account for the functions with the roles Eventarc Event Receiver
  and Cloud Run Invoker (they deliver the events to the functions). The kit
  reads nothing from Firestore or Authentication: the events carry the
  document and the user.
- Nothing in your database: the kit only reads the documents it is given.

## Try it

1. Add a user with an email address in the Authentication page of the Firebase
   console (or in Fuego). In a few seconds the address appears in your
   Mailchimp audience.
2. With `MAILCHIMP_MEMBER_TAGS_WATCH_PATH` set to `registrations` and the
   member tags configuration above, create a document in `registrations` with
   that user's `emailAddress` and a `jobTitle`. The tag appears on the
   subscriber in Mailchimp.
3. Delete the user: the address leaves the audience.

The function logs show each step (`Adding user: …`, `Added user: …`,
`Removing user: …`).

## Migrating from the extension

Nothing to change in your app, your documents or your Mailchimp audience: the
kit reads the same collections and fields and calls the same Mailchimp
endpoints. The migration in Fuego (Extensions tab, Migrate) carries every
setting over, the API key included, and the functions keep the extension's
region.

- **Delete the extension's `memberEventsHandler` right after the kit is
  deployed**, as Fuego offers to. While both run, every member event is sent
  twice, and a doubled event can start a Mailchimp automation twice (two
  welcome emails). Remove the other four extension functions at the same time:
  while both run a new user is added twice (Mailchimp refuses the second as an
  existing member), a deleted user is removed twice, and tags and merge fields
  are written twice with the same values, which is harmless.
- Log filters and dashboards built on the function names translate by their
  prefix: `ext-<instance>-addUserToList` becomes `kit-<instance>-addUserToList`.
  The log messages are the extension's.
- The Authentication triggers are now the 2nd gen user created and deleted
  events. Whether these need Identity Platform on your project has not been
  checked yet; watch the first deploy.

## What changed from the extension

- It is an npm package (`@fuegoapp/kit-mailchimp-firebase-sync`) deployed as a
  function kit, on 2nd gen Cloud Functions and Node.js 22 (the extension: 1st
  gen, Node.js 18). Dependencies: `firebase-functions` 7, `firebase-admin` 14,
  `lodash` 4.18 and `jsonschema` 1.5; the Mailchimp client stays
  `@mailchimp/mailchimp_marketing` 3.0.80, still its latest version.
- The Authentication functions use the 2nd gen events
  (`google.firebase.auth.user.v2.created` / `deleted`) instead of the 1st gen
  `user.create` / `user.delete`.
- `DATABASE_REGION` is new (see Settings). Empty, the functions deploy where
  the extension's did.
- `Initializing extension with configuration` is logged on the first event
  instead of when the functions load, with the API key masked to its data
  center (`***-us6`): the extension logged it in clear.
- The functions run as a service account holding only the roles listed above.
- Tests were added next to the extension's own (ported from jest to vitest):
  the startup and its errors, the subscriber hash, the retries, each handler's
  diff, the settings against the extension's, and an emulator test.

Kept as the extension had them, though they look odd:

- A Mailchimp error is logged as `Attempted added user already in mailchimp
  audience` only when it carries a `title` of `Member Exists`; the Mailchimp
  client puts the title in the response body, so an existing member is usually
  logged as `Error when adding user to Mailchimp audience`. Either way nothing
  is retried.
- Only a 404 answer is retried.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. Your
Mailchimp audience, its members, tags and events stay as they are.

## License

Apache-2.0. A port of the Firebase Extension `mailchimp-firebase-sync` 0.5.4
by Mailchimp, with Google LLC's licence headers (see `NOTICE`).
