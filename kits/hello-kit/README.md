# Hello kit

A kit that only logs a greeting once a day. It exists to test the release flow
of the Fuego kits (publish, list in the Kit Store, install, update, remove) and
is removed from the catalog afterwards. Do not use it in a real project.

## What it does

The function `greetDaily` runs once every 24 hours and writes the greeting to
the function logs. It reads and writes no data.

## What it costs

One Cloud Scheduler job (three per billing account are free) and one short
function run a day, within the free tier of most projects.

## Before you install

The project needs the Blaze plan, as every Cloud Function does.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `GREETING` | `Hello from Fuego` | The text written to the logs (at most 200 characters). |

## What gets created

- The function `kit-<instance>-greetDaily` (2nd gen).
- A Cloud Scheduler job that starts it every 24 hours.

## Try it

Run the job from the Cloud Scheduler page ("Force run") and look for the
greeting in the function's logs.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its function with
`firebase functions:delete` and remove its entry from `firebase.json`.
