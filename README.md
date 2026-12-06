# fuego-kits

Function kits for Firebase and the catalog behind the **Kit Store** of
[Fuego](https://fuegoapp.dev).

Google is shutting down Firebase Extensions on **2027-03-31** and replacing them
with *function kits*: npm packages of Cloud Functions you deploy with the
Firebase CLI. This repository holds:

| Path | What |
| --- | --- |
| `catalog/sources.json` | The curated list of kits: package, recommended and other installable versions, publisher, category, the extensions each one replaces, status. **The only file edited by hand** (and by the daily update job). |
| `catalog/v1/catalog.json` | The generated catalog Fuego downloads from `https://raw.githubusercontent.com/fuegoappdev/fuego-kits/main/catalog/v1/catalog.json` (the repository must stay public). Never edit it: run `npm run build:catalog`. |
| `catalog/v1/readme/<id>.md` | Each kit's README at its recommended version, generated. |
| `kits/` | Source of the kits maintained by Fuego (see `kits/README.md`), npm workspaces. |
| `scripts/` | The catalog generator, the kit build, `new-kit.mjs` and their tests. |

## How the catalog is built

`npm run build:catalog` reads `catalog/sources.json` and, for each version of
each kit that is not `announced` (`version` and the `versions` listed with it):

1. installs the exact `package@version` in a throwaway directory
   (`--ignore-scripts`) and records its npm `sha512` integrity;
2. loads it through **firebase-functions' own discovery loader** (the code path
   `firebase deploy` uses) in a separate process with an empty environment —
   except `FIREBASE_KIT_INSTANCE_ID`, which firebase-tools (15.27+) gives every
   kit and some kits require to load;
3. writes the resulting params, functions and triggers, required IAM roles,
   required APIs and lifecycle hooks into the catalog entry, and copies the
   package README next to it.

Nothing about a kit's configuration is transcribed by hand, so the store always
asks for exactly what `firebase deploy` will ask for, whichever version the user
picks.

npm versions are immutable, so a version the committed catalog already
describes (same integrity, same `generator.revision`) is reused instead of
installed again; `--full` describes every version again. Bump
`GENERATOR_REVISION` in `scripts/lib/catalog.mjs` whenever the discovery or the
fields it writes change.

CI (`.github/workflows/catalog.yml`) runs the tests and
`npm run check:catalog` (a full rebuild), which fails when the committed catalog
does not match `sources.json`.

## Daily update

`.github/workflows/update-catalog.yml` runs every day (and by hand from the
Actions tab):

1. `npm run update:versions` reads each package's npm metadata (no kit code
   runs) and moves `version`, `versions` and `status` in `sources.json`:
   - a version counts only when it depends on `firebase-functions` and is not
     deprecated, which leaves out Google's empty `0.0.1` name reservations;
   - the recommended `version` is the highest stable release, else the highest
     pre-release, in semver order (never by dist-tag: `next` can be older than
     `latest`);
   - `versions` keeps the 4 newest stable releases and up to 2 pre-releases
     newer than them, or the 3 newest pre-releases of a kit with no stable
     release;
   - `status` is `available` for a stable recommended version, `preview` for a
     pre-release; an `announced` kit becomes installable with its first release;
   - `updatedAt` becomes today's date when anything moved.
   A kit left with no installable version (every release deprecated) is only
   reported, never changed.
2. It rebuilds the catalog and runs the tests and `check:catalog` in a job with
   a read-only token and no secrets (discovery runs kit code). A kit whose new
   versions fail to install or load keeps its previous entry and the failure
   is noted in the summary, so the other kits still move.
3. A second job, which runs no npm or kit code, commits the result to
   `bot/update-catalog` and opens or updates one pull request with a summary.
   Merging it publishes the new versions; review the packages first. When main
   already matches npm, an open bot pull request is closed instead.

The workflow only runs on `main`.

The repository setting *Actions ▸ General ▸ Allow GitHub Actions to create and
approve pull requests* must be on. `npm run update:versions -- --dry-run`
prints what would move; `npm_config_registry` points both scripts at another
npm registry.

## Adding a kit

1. Add an entry to `catalog/sources.json` (`id` ≤ 40 chars of `a-z0-9_-`, exact
   `version`, `status` one of `available`, `preview`, `announced`; optional
   `versions`, other exact versions the user may install; optional
   `"autoUpdate": false` keeps the daily job away from the entry).

   - `available`: a released version.
   - `preview`: a pre-release, installable but flagged as such in Fuego — today
     the release candidates Google publishes under the `next` tag of
     `@firebase-function-kits/*` (`npm view <package> dist-tags`).
   - `announced`: a reserved package that is not usable yet (its `version` is
     only recorded, nothing is installed).
2. Run `npm run build:catalog` and commit `catalog/`.
3. Open a pull request. Loading a kit runs its code: review the package before
   merging, and only list publishers you trust.

## Releasing a Fuego kit

The kits Fuego writes live in `kits/<id>/` (rules and layout in
`kits/README.md`) and are published as `@fuegoapp/kit-<id>`. Nothing is
published from a laptop:

1. In a pull request, set `version` in `kits/<id>/package.json` and add a
   `## <version>` section to its `CHANGELOG.md`. The **Kits** workflow
   (`.github/workflows/kits.yml`) builds and tests the kit, the discovery
   snapshot included. Merge it.
2. Tag the merge commit `kit-<id>@<version>` and push the tag. The **Release
   kit** workflow (`.github/workflows/release-kit.yml`) checks that the tag
   matches the package's name, version and changelog, that the version is not
   on npm yet, builds and tests again, then runs
   `npm publish --provenance --access public` with the dist-tag `next` for a
   pre-release (`0.2.0-rc.1`) and `latest` for a stable version. It publishes
   through npm trusted publishing (configure this repository and
   `release-kit.yml` as the package's trusted publisher on npmjs.com). npm
   allows that only once the package exists, so the first publish of each new
   kit uses the `NPM_TOKEN` secret of the `npm` environment (a granular token).
3. A kit must be on npm before it can be listed (the catalog installs the
   published package). Add or bump its entry in `catalog/sources.json`
   (`"publisher": "fuego"`, `"replaces": []` for an original kit, status
   `preview` for a pre-release), run `npm run build:catalog` and open a pull
   request. From then on the daily update job keeps the entry current like
   any other kit.

A kit's emulator tests (`tests/emulator/`, with the emulators they need in
`tests/emulator/emulators.txt`) run only on pull requests labelled
`emulator-tests`.

## Catalog format (v1)

```jsonc
{
  "schemaVersion": 1,
  "generator": { "revision": 2 },         // ignored by Fuego
  "updatedAt": "2026-10-01",               // bump when editing sources.json
  "publishers": { "firebase": { "name": "Firebase", "url": "…", "verified": true } },
  "kits": [{
    "id": "firestore-bigquery-export",
    "name": "Stream Firestore to BigQuery",
    "summary": "…",
    "publisher": "firebase",
    "package": "@firebase-function-kits/firestore-bigquery-export",
    "version": "0.1.1",                     // recommended: what older Fuego builds install
    "status": "available",                  // available | preview | announced
    "integrity": "sha512-…",                // npm dist.integrity of that version
    "license": "Apache-2.0",
    "repository": "https://github.com/…",
    "npmUrl": "https://www.npmjs.com/package/…/v/0.1.1",
    "readme": "readme/firestore-bigquery-export.md",  // relative to catalog.json
    "categories": ["analytics"],
    "icon": "IconChartBar",                 // Tabler icon name
    "replaces": ["firebase/firestore-bigquery-export"],
    "migrationNotes": ["…"],                // optional, copied from sources.json
    "node": ">=22",
    "firebaseFunctions": "7.4.0",
    "functions": [{ "name": "fsexportbigquery", "trigger": "firestore",
                    "eventType": "google.cloud.firestore.document.v1.written",
                    "resource": "{{ params.COLLECTION_PATH }}/{documentId}" }],
    "params": [ /* firebase-functions param specs, as `firebase deploy` reads them */ ],
    "roles": ["roles/bigquery.dataEditor"],
    "apis": [{ "api": "bigquery.googleapis.com", "reason": "…" }],
    "lifecycleHooks": ["afterFirstDeploy", "afterRedeploy"],
    "versions": [{                          // every installable version, newest first (≤ 10)
      "version": "0.1.1", "status": "available", "integrity": "sha512-…",
      "publishedAt": "…", "npmUrl": "…", "node": ">=22", "firebaseFunctions": "7.4.0",
      "functions": [ … ], "params": [ … ], "roles": [ … ], "apis": [ … ], "lifecycleHooks": [ … ]
    }]
  }]
}
```

`versions` always includes the top-level `version`, with the same integrity.
Fuego builds that predate it ignore the member and install the top-level
version, so it stays in format v1.

`migrationNotes` is optional, copied as is from the kit's `sources.json`
entry: what someone migrating from an extension in `replaces` must know (a
function to remove, a setting that changes meaning), which Fuego's migration
dialog shows before the kit is installed. At most 5 notes of at most 300
characters each; a note is one line of plain text (trimmed, no control
characters or line breaks, no `<` or `>`), and only a kit with `replaces` may
have them. Fuego builds that predate the member ignore it.

The rules in `scripts/lib/catalog.mjs` are also enforced by Fuego
(`internal/functions/catalog/validate.go`) before it trusts a downloaded
catalog: change both together. A format change that old Fuego versions cannot
read goes to a new `catalog/v2/` directory.

## License

Apache-2.0 (see `LICENSE`). Kits ported from
[firebase/extensions](https://github.com/firebase/extensions) keep their original
copyright notices.
