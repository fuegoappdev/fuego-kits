# Stop Billing at a Budget

Unlinks the project's billing account when a budget notification says the
budget is spent. It installs in **simulate mode**: it only logs what it would
do until you switch it to enforce.

> **Read this first.**
>
> - **Unlinking billing stops every paid service of the project**, this
>   function included. Firestore, Storage, Cloud Functions and every other
>   service past its free quota stop working, and the project falls back to
>   the no-cost limits. Google may delete resources of a project left without
>   billing (see "Disable billing" in Google's Cloud Billing docs). Linking the
>   billing account again turns the services back on; deleted data does not
>   come back.
> - **Notifications arrive hours after the cost.** Cloud Billing reports costs
>   with a delay, and a budget notification can come several hours later, so
>   the cost can go past the budget before the stop fires. A threshold under
>   1.0 leaves room for that lag.
> - **A budget that covers several projects stops only this one.** Scope the
>   budget to this project alone.
> - **Three things are done by hand** (the kit cannot, budgets belong to the
>   billing account): create the budget scoped to this project, connect it to
>   the kit's Pub/Sub topic, and switch the kit to enforce once a rehearsal
>   looked right. Steps below.

## What it does

Cloud Billing sends the status of a budget to a Pub/Sub topic several times a
day, even while the cost is under the budget. The function `onBudgetAlert`
reads each notification and compares the cost so far (`costAmount`) with the
budget amount (`budgetAmount`) times `THRESHOLD`:

| Situation | Simulate | Enforce |
| --- | --- | --- |
| Cost under budget × threshold | info line with both amounts | same |
| Cost at or over, billing on | "would unlink" line, nothing changed | billing account unlinked |
| Cost at or over, billing already off | nothing to do | nothing to do |
| Billing cannot be read (API off, missing role) | error line, nothing changed | error line, nothing changed |
| Message that is not a budget notification, or a bad setting | error line, nothing changed | same |

Every log line names the mode (`[simulate]` or `[enforce]`) and carries the
amounts, the currency and the threshold, never the notify URL. The same
notification may arrive twice: once billing is off, the kit does nothing more.
The function is not retried; the next notification repeats the decision.

When `NOTIFY_URL` is set, the kit posts one JSON message to it whenever the
stop fires or would fire:

```json
{"project":"my-project","mode":"simulate","costAmount":120,"budgetAmount":100,"currency":"EUR","action":"would-unlink"}
```

`action` is `would-unlink`, `unlinked` or `unlink-failed`. A message that cannot
be sent is a warning in the logs and never changes the decision.

## What it costs

One 2nd gen function that runs a few times a day per budget, a Pub/Sub topic
with a few messages a day, and one Secret Manager secret (`NOTIFY_URL`, one
active version). All of it stays within the free tiers of most projects.

## Before you install

- The project is on the Blaze plan with a billing account linked, as for every
  Cloud Function.
- You can grant IAM roles on the project (Owner, or Project IAM Admin): the
  deploy gives the kit's service account the roles listed below.
- Plan the budget: it is created in the Billing console by someone with access
  to the billing account (Billing Account Administrator or Costs Manager).

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `BUDGET_TOPIC` | `fuego-budget-alerts` | The Pub/Sub topic the budget sends to. The deploy creates it when it is missing. |
| `MODE` | `simulate` | `simulate` reads the billing and logs what it would do; `enforce` unlinks the billing account. |
| `THRESHOLD` | `1.0` | Act when the cost reaches this share of the budget amount: `0.8` at 80%, `1.2` at 120%. A number above 0. |
| `NOTIFY_URL` | (secret) | An HTTPS address told when the stop fires or would fire. Enter `none` to send nothing. Kept in Secret Manager. |

## What gets created

- The function `kit-<instance>-onBudgetAlert` (2nd gen), triggered by
  `BUDGET_TOPIC`.
- The Pub/Sub topic `BUDGET_TOPIC`, if it did not exist.
- The secret `kit-<instance>-NOTIFY_URL` in Secret Manager (one per installed instance).
- A service account for the kit with these roles on the project, and none on
  the billing account:
  - `roles/billing.projectManager` (Project Billing Manager): unlinks the
    billing account (`resourcemanager.projects.deleteBillingAssignment`);
  - `roles/browser` (Browser): reads whether billing is on
    (`resourcemanager.projects.get`, which the first role lacks);
  - `roles/eventarc.eventReceiver` and `roles/run.invoker`: let the Pub/Sub
    trigger reach the function.
- The Cloud Billing API (`cloudbilling.googleapis.com`) is enabled.

## Set up the budget

1. **Topic.** The deploy creates `BUDGET_TOPIC` for you. If you install with a
   topic that should exist beforehand, or want to check it:
   `gcloud pubsub topics create fuego-budget-alerts --project=<project id>`
   (an "already exists" answer is fine).
2. **Budget scoped to this project.** Billing console → Budgets & alerts →
   Create budget. Under Scope, pick **this project only** and the services you
   want covered; set the amount.
3. **Connect the budget to the topic.** In the budget, under Actions → Manage
   notifications, tick "Connect a Pub/Sub topic to this budget" and pick
   `projects/<project id>/topics/<BUDGET_TOPIC>`. The first notification can
   take a few hours.

## Try it in simulate mode

With `MODE` on `simulate`, publish a notification over the budget yourself:

```bash
gcloud pubsub topics publish fuego-budget-alerts --project=<project id> \
  --message='{"budgetDisplayName":"Rehearsal","costAmount":120,"budgetAmount":100,"currencyCode":"EUR"}'
```

Then read the function's logs (Fuego: Functions → the kit → Logs, or
`firebase functions:log`). You should see a line like
`[simulate] Over the threshold: would unlink the project's billing account.`
and no error line. If you see
`[simulate] Over the threshold, but the project's billing could not be read…`,
the Cloud Billing API is off or the kit's service account lacks the Browser
role: fix it and publish again. A message under the budget
(`"costAmount":10`) logs `Under the threshold: nothing to do.`

Simulate cannot try the unlink itself. When the rehearsal is clean, switch
`MODE` to `enforce` (reconfigure the kit in Fuego, or edit the instance's
`.env` and deploy).

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`. Then
remove by hand what the uninstall leaves behind:

- the budget's Pub/Sub connection (Billing console) and the topic:
  `gcloud pubsub topics delete fuego-budget-alerts --project=<project id>`;
- the instance's secret:
  `firebase functions:secrets:destroy kit-<instance>-NOTIFY_URL`.

If the kit already unlinked billing, link the billing account again in the
Billing console (Account management → the project → Change billing).
