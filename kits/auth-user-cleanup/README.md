# Delete Stale Accounts

Deletes, on a schedule, the Firebase Authentication accounts nobody uses: old
anonymous accounts, email and password accounts never verified and, if you ask
for it, any account inactive for a long time. It installs in **simulate mode**:
it only counts and logs until you switch it to enforce.

> **Read this first.**
>
> - **A deleted account cannot be restored.** Its uid, sign-in methods and
>   custom claims are gone; the person must sign up again and gets a new uid.
>   Start in simulate mode and read the first run's log.
> - **Users who sign in with custom tokens look anonymous.** An account
>   created by `signInWithCustomToken` has no email, no phone and no sign-in
>   provider, exactly like an anonymous one, so the anonymous rule deletes it
>   once unused for `ANONYMOUS_AFTER_DAYS`. If you use custom tokens, give those
>   accounts a custom claim and name it in `PROTECT_CLAIM`, or set
>   `ANONYMOUS_AFTER_DAYS` to 0.
> - **The inactive rule deletes any account**, verified or not, paying
>   customers included. It is off by default and accepts 90 days or more.
> - **Each run deletes at most `MAX_DELETIONS_PER_RUN` accounts**, then stops
>   with an error in the logs.

## What it does

Every `SCHEDULE` (default every 24 hours), `startCleanup` starts a run. The run
is a chain of `cleanupPage` tasks: each lists one page of 1,000 users, picks the
ones a rule matches, deletes them (enforce) or only counts them (simulate), and
queues the next page. Nothing is stored anywhere: the page token travels in the
task, and the kit works without Firestore.

| Rule | Setting | Deletes | Measured from |
| --- | --- | --- | --- |
| Anonymous | `ANONYMOUS_AFTER_DAYS` (30) | Accounts with no email, no phone number and no sign-in provider (custom-token users included) | The last activity: last token refresh, else last sign-in, else creation |
| Unverified | `UNVERIFIED_AFTER_DAYS` (30) | Accounts that sign in with email and password only and never verified the address | The creation date |
| Inactive | `INACTIVE_AFTER_DAYS` (0, off) | Any account | The last activity, as above |

The rules are checked in that order and the first that matches names the
reason in the logs. Whatever the rules say, the kit never deletes:

- a **disabled** account (someone disabled it on purpose);
- an account carrying the **`PROTECT_CLAIM`** custom claim, with any value;
- an account whose dates cannot be read;
- an email and password account that also signs in another way (Google,
  phone…): it is never "unverified", only the inactive rule can reach it.

A rule set to 0 is off. With every rule off, a run logs "nothing to do" and
lists no account.

**The cap.** A run deletes at most `MAX_DELETIONS_PER_RUN` accounts (1,000 by
default). When more match, it deletes up to the cap and stops with an error
line saying how many it deleted and how many matched so far; the pages after
it are not read. The next run starts from the beginning and goes on. In
simulate mode the run counts every page and warns once that enforce would stop
at the cap.

**Logs.** Every line names the mode (`[simulate]` or `[enforce]`) and the run.
Each page logs how many accounts it listed, how many matched per rule, and at
most 20 of their uids; never an email or a phone number. The last page logs the
run's totals (`Run finished: …`).

**Delete one by one, and the Delete User Data kit.** With
`DELETE_ONE_BY_ONE` on (the default), the kit deletes each account with its own
call, about 10 per second, so functions that listen for deleted users (the
Delete User Data kit, your own `onUserDeleted`) run for every one of them.
Turned off, the kit deletes each page with one bulk call: much faster, but
Firebase documents that a bulk deletion does not send the user-deleted event to
1st gen functions, so those functions may not run and the data they would
clean stays behind. Leave it on if anything listens for deleted users.

The same task may be delivered twice: an account already gone counts as
deleted, and a page already queued is not queued again. A run started twice by
the scheduler for the same time starts only once.

## What it costs

Two 2nd gen functions, one Cloud Scheduler job (three jobs a month are free
per billing account) and one Cloud Tasks queue. A run makes one task per 1,000
users, each a few seconds long, plus about 0.1 second per deleted account with
`DELETE_ONE_BY_ONE`. Firebase Authentication does not charge for listing or
deleting users. Most projects stay within the free tiers.

## Before you install

- The project is on the Blaze plan, as for every Cloud Function.
- You can grant IAM roles on the project (Owner, or Project IAM Admin): the
  deploy gives the kit's service account the roles listed below.
- Decide which accounts you need to keep. If some anonymous or unverified
  accounts matter (test accounts, accounts being migrated), give them a custom
  claim and name it in `PROTECT_CLAIM`.
- If you use Identity Platform multi-tenancy, one installed instance cleans one
  tenant (`TENANT_ID`); install it once per tenant.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `SCHEDULE` | `every 24 hours` | When a run starts, in Cloud Scheduler syntax (`every monday 03:00`, `0 3 * * *`). |
| `MODE` | `simulate` | `simulate` lists every account and logs what it would delete; `enforce` deletes. |
| `ANONYMOUS_AFTER_DAYS` | `30` | Anonymous accounts not used for this many days. 0 turns the rule off. |
| `UNVERIFIED_AFTER_DAYS` | `30` | Email and password accounts never verified, this many days after their creation. 0 turns the rule off. |
| `INACTIVE_AFTER_DAYS` | `0` | Any account not used for this many days. 0 turns the rule off; otherwise 90 or more (a run refuses 1 to 89). |
| `PROTECT_CLAIM` | (empty) | Accounts carrying this custom claim, whatever its value, are never deleted. Empty: none. |
| `MAX_DELETIONS_PER_RUN` | `1000` | A run deletes at most this many accounts, then stops with an error. |
| `DELETE_ONE_BY_ONE` | `true` | One call per account (about 10 per second), so user-deleted functions run. `false`: one bulk call per page. |
| `TENANT_ID` | (empty) | The Identity Platform tenant to clean. Empty: the project's own users. |

## What gets created

- The function `kit-<instance>-startCleanup` (2nd gen, scheduled) and its Cloud
  Scheduler job.
- The function `kit-<instance>-cleanupPage` (2nd gen, task queue) and its Cloud
  Tasks queue: one page at a time, 3 attempts, 9 minutes per page.
- A service account for the kit with these roles on the project:
  - `roles/firebaseauth.admin` (Firebase Authentication Admin): lists and
    deletes users;
  - `roles/cloudtasks.enqueuer` (Cloud Tasks Enqueuer): queues the next page;
  - `roles/run.invoker` (Cloud Run Invoker): lets Cloud Scheduler call
    `startCleanup` and Cloud Tasks call `cleanupPage`.
- The Identity Toolkit, Cloud Tasks and Cloud Scheduler APIs are enabled.

## Try it in simulate mode

1. Install with `MODE` on `simulate` (the default).
2. Start a run now instead of waiting for the schedule: in the Google Cloud
   console, Cloud Scheduler → the `startCleanup` job → Force run, or
   `gcloud scheduler jobs run <job name> --location=<region>`.
3. Read the logs in Fuego (Functions → the kit → Logs) or with
   `firebase functions:log`. Each page logs a line such as
   `[simulate] Page 0: would delete 412 accounts.` with the counts per rule and
   some uids; the last one `[simulate] Run finished: would have deleted 412 accounts.`
4. Open a few of the uids in Fuego's Authentication page and check they are
   accounts you are happy to lose. If the counts are too high, raise the days,
   turn a rule off, or protect accounts with `PROTECT_CLAIM`.
5. When the log looks right, switch `MODE` to `enforce` (reconfigure the kit in
   Fuego, or edit the instance's `.env` and deploy). A first enforce run with a
   small `MAX_DELETIONS_PER_RUN`, such as 5, is a good last check.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. The
deploy removes the Cloud Scheduler job with the scheduled function. Accounts
already deleted stay deleted.
