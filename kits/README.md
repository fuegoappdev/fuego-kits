# Fuego kits

Each directory here is one function kit published to npm, ported from a
deprecated Firebase Extension or written from scratch. A kit follows the same
contract as Google's `@firebase-function-kits/*` packages, so it deploys with the
plain Firebase CLI as well as from Fuego:

- an npm package whose entry point **exports** its Cloud Functions (2nd gen,
  `firebase-functions` 7+, Node.js 22+);
- configuration read with `firebase-functions/params` (`defineString`,
  `defineInt`, `select`, …), never from `process.env` at the top level, so the
  CLI and the catalog generator can discover the params;
- IAM roles and APIs declared in code with `requiresRole` / `requiresAPI`;
- optional `./default-options` subpath with the recommended `setGlobalOptions`;
- a `README.md` (copied into the catalog) documenting install, settings and
  the resources the kit creates.

A kit ported from `firebase/extensions` keeps its Apache-2.0 license and a
NOTICE crediting the original authors.

After publishing a version, add or bump its entry in `catalog/sources.json` and
run `npm run build:catalog`.

## Kits written by Fuego

Package `@fuegoapp/kit-<id>`, Apache-2.0, `id` 1–40 characters of `a-z0-9-`.

### Layout

```
kits/<id>/
  package.json        firebase-functions and firebase-admin in dependencies, nothing else from Fuego
  src/index.ts        params, roles, APIs and the exported functions, nothing else
  src/config.ts       param definitions and configFromParams()
  src/lib.ts          handlers as pure functions over injected clients (the "./lib" export)
  tests/lib.test.ts   unit tests of the handlers
  tests/discovery.test.ts + manifest.snapshot.json
  tests/emulator/     optional emulator tests (run by the emulator job only)
  README.md  CHANGELOG.md  LICENSE
```

- Start a kit with `node scripts/new-kit.mjs <id> --name "…" --summary "…"`
  (copies `kits/_template/`, then runs `npm install` to add the workspace).
  `npm test -w kits/<id>` builds, type-checks and tests it; its first run
  writes `tests/manifest.snapshot.json` (under `CI=true` a missing snapshot
  fails instead).
- To throw a generated kit away, delete its folder and restore
  `package-lock.json` from git: npm keeps a deleted workspace in the lockfile
  as `extraneous`.
- `kits/_common/` holds the code the kits share (logging, `MODE`, task
  chains, Firestore values as JSON, path templates, the Firestore region,
  `listValue()` for list params: the Functions emulator passes a list as its
  `.env` text, on which `ListParam.value()` throws).
  It is never published: a kit imports it **by relative path**
  (`../../_common/src/log.js`) and `scripts/build-kit.mjs` bundles it into
  the kit's `lib/` with esbuild, while every npm package stays external. A
  bare import of `@fuego-kits/common` would be left external and break the
  published kit; the discovery test would catch it.
- The versions of `firebase-functions`, `firebase-admin`, TypeScript and
  vitest are pinned once in the root `package.json` (`overrides`,
  `devDependencies`).

### The discovery snapshot

`tests/discovery.test.ts` packs the kit (`npm pack`), installs the tarball
alone in a temporary folder (production dependencies, no scripts) and loads it
through firebase-functions' discovery loader with an empty environment plus
`FIREBASE_KIT_INSTANCE_ID`, exactly as the catalog generator and
`firebase deploy` do (`scripts/lib/kit-manifest.mjs`). It compares the
functions, params, roles, APIs and lifecycle hooks (what the catalog writes) with
`tests/manifest.snapshot.json`. It also compiles, around the packed kit, the
strict TypeScript project an install creates (`export * from "<kit>"`), which
needs the types `scripts/build-kit.mjs` writes in `lib/`. A renamed param breaks every installed
instance: update the snapshot only on purpose (`npx vitest run -u` in the
kit) and say so in the CHANGELOG.

### Rules shared by every Fuego kit

1. **Lazy start.** No Admin SDK call, no `param.value()`, no network and no
   `process.env` read at module load. The one exception is the Firestore
   region (rule 9).
2. **Simulate first.** A kit that deletes or disables anything has a `MODE`
   param, `simulate` (the default) or `enforce` (`_common/src/mode.ts`:
   anything but `enforce` is `simulate`). In `simulate` it does every read,
   logs what it would do and writes nothing. Every log line names the mode.
3. **Caps.** A kit that deletes in bulk has a per-run cap param with a
   conservative default, and stops with an error log when a run would exceed
   it.
4. **Idempotent.** Events may be delivered more than once: every handler is
   safe to run twice for the same event id.
5. **Least privilege.** Only the roles the handlers use, each with a comment
   naming the call that needs it.
6. **No Firestore unless needed.** A kit that does not work on Firestore data
   keeps no state there. Long runs carry their cursor in the task payload.
7. **Long runs** are a chain of task queue invocations (`onTaskDispatched`),
   one page each (`_common/src/tasks.ts`: the queue is the export name,
   unprefixed; firebase-admin adds `kit-<instance>-`).
8. **Logs** go through `kitLogger` (`_common/src/log.ts`): structured, with
   `kit` and `instance`, and never a secret, a token, an email or a
   document's content.
9. **Firestore region.** A Firestore trigger must run in a region allowed for
   the database's location. Each Firestore kit has a `DATABASE` param
   (default `(default)`) and a `DATABASE_REGION` param (a select of Firestore
   locations, like the official kits'), and spreads `regionOption()`
   (`_common/src/region.ts`, the official kits' mapping: `nam5`/`nam7` →
   `us-central1`, `eur3` → `europe-west1`) into its functions' options. The
   param puts the value in the instance's `.env`; `regionOption()` reads it
   from `process.env` when the module loads, as the official kits do (the one
   exception to rule 1), so the catalog and the snapshot never show a region.
10. **README** in a fixed outline: what it does, what it costs, before you
    install, settings, what gets created, how to try it in simulate mode, how
    to remove it. Plain words, no "extension" except where a kit replaces one.

### Kits ported from an extension

A port keeps the extension's name as its id and its function names, params
(name, type, label, description, default, example, validation, select
options) and data contract, as the official `@firebase-function-kits` ports
do. Keep a copy of the extension's `extension.yaml` in `tests/fixtures/` and
compare it with the kit's params in `tests/migration.test.ts` with
`compareParams` (`_common/src/extension-params.ts`, test-only, never imported
by `src/`): every difference is a setting Fuego's migration assistant cannot
carry over. List what the kit leaves out or adds, with the reason, in the
test's `notPorted` / `added`.

### Releasing a Fuego kit

See "Releasing a Fuego kit" in the root README.
