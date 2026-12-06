# Delete Stale Accounts

Deletes, on a schedule, old anonymous accounts, password accounts never verified and, if asked, accounts inactive for a long time.

<!-- Fixed outline (kits/README.md). Plain words; say "extension" only where this kit replaces one. -->

## What it does

## What it costs

## Before you install

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `MODE` | `simulate` | `simulate` logs what the kit would change and changes nothing; `enforce` makes the changes. |

## What gets created

## Try it in simulate mode

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`.
