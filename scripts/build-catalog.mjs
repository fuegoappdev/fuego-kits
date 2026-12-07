// Builds catalog/v1/catalog.json from catalog/sources.json.
//
//   node scripts/build-catalog.mjs          write the catalog
//   node scripts/build-catalog.mjs --check  fail when the committed catalog is stale
//   node scripts/build-catalog.mjs --full   describe every version again (no reuse)
//   node scripts/build-catalog.mjs --fallback <previous sources.json> [--summary <file>]
//       (the daily job) a kit whose new versions fail to install or load goes
//       back to its previous entry, in sources.json too, and the failure is
//       appended to the summary, so one bad upstream release does not hold
//       back every other kit
//
// For every kit that is not "announced", each listed version (`version` plus
// `versions`) is installed in a throwaway directory (install scripts disabled)
// and its deploy manifest is read through firebase-functions' own discovery
// loader (lib/discover-kit.cjs, one child process per version). Params,
// functions, roles, APIs and lifecycle hooks therefore always match what
// `firebase deploy` will ask for and create.
//
// npm versions are immutable: a version the committed catalog already
// describes, with the same integrity and the same GENERATOR_REVISION, is
// reused instead of installed again (`--full` turns that off).
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeFunctions, GENERATOR_REVISION, migrationNotesOf, SCHEMA_VERSION, validateCatalog } from './lib/catalog.mjs';
import { formatSources } from './lib/format.mjs';
import { isPrerelease, newestFirst } from './lib/semver.mjs';
import { fetchPackument, registryURL, statusOf } from './lib/versions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = join(ROOT, 'catalog/sources.json');
const OUTPUT_DIR = join(ROOT, 'catalog/v1');
const OUTPUT = join(OUTPUT_DIR, 'catalog.json');
const README_DIR = join(OUTPUT_DIR, 'readme');
const DISCOVER = join(ROOT, 'scripts/lib/discover-kit.cjs');
/** Versions installed and discovered at the same time. */
const CONCURRENCY = 4;

function run(cmd, args, options) {
    return new Promise((resolve, reject) => {
        const child = execFile(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...options }, (err, stdout) =>
            err ? reject(err) : resolve(stdout)
        );
        child.stderr?.pipe(process.stderr);
    });
}

function httpsRepository(pkg) {
    const repo = pkg.repository;
    let url = typeof repo === 'string' ? repo : repo?.url;
    if (!url) return undefined;
    if (/^[\w-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}`;
    url = url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '');
    if (!url.startsWith('https://')) return undefined;
    const directory = typeof repo === 'object' ? repo.directory : undefined;
    return directory && url.startsWith('https://github.com/') ? `${url}/tree/HEAD/${directory}` : url;
}

const npmUrl = (pkg, version) => `https://www.npmjs.com/package/${pkg}/v/${version}`;

/** Installs package@version and reads its manifest. */
async function discover(pkgName, version) {
    const dir = mkdtempSync(join(tmpdir(), 'fuego-kit-'));
    try {
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'kit-probe', private: true }));
        await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev', `${pkgName}@${version}`], { cwd: dir });
        const kitDir = join(dir, 'node_modules', ...pkgName.split('/'));
        const pkg = JSON.parse(readFileSync(join(kitDir, 'package.json'), 'utf8'));
        if (pkg.version !== version) {
            throw new Error(`${pkgName}: installed ${pkg.version}, expected ${version}`);
        }
        const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
        const integrity = lock.packages?.[`node_modules/${pkgName}`]?.integrity;
        const out = await run(process.execPath, [DISCOVER, kitDir], {
            cwd: dir,
            // Discovery runs third-party code: hand it nothing but what it needs.
            // firebase-tools (15.27+) gives every kit its instance id at deploy
            // and discovery; some kits refuse to load without one.
            env: { PATH: process.env.PATH, HOME: dir, FIREBASE_KIT_INSTANCE_ID: 'catalog' }
        });
        const { firebaseFunctions, manifest } = JSON.parse(out);
        const readmePath = join(kitDir, 'README.md');
        return {
            pkg,
            integrity,
            readme: existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : undefined,
            firebaseFunctions,
            manifest
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** One `versions` entry from a discovery. */
function versionEntry(pkgName, version, packument, info) {
    const { manifest } = info;
    return JSON.parse(
        JSON.stringify({
            version,
            status: statusOf(version),
            integrity: info.integrity,
            publishedAt: packument.time?.[version],
            npmUrl: npmUrl(pkgName, version),
            node: info.pkg.engines?.node,
            firebaseFunctions: info.firebaseFunctions,
            functions: describeFunctions(manifest.endpoints),
            params: manifest.params ?? [],
            roles: manifest.requiredRoles ?? [],
            apis: manifest.requiredAPIs ?? [],
            lifecycleHooks: Object.keys(manifest.lifecycleHooks ?? {})
        })
    ); // stringify drops undefined fields
}

/** The committed catalog's version entries that may be reused, by package@version. */
function reusableVersions() {
    if (!existsSync(OUTPUT)) return new Map();
    const previous = JSON.parse(readFileSync(OUTPUT, 'utf8'));
    if (previous.generator?.revision !== GENERATOR_REVISION) return new Map();
    const map = new Map();
    for (const kit of previous.kits ?? []) {
        for (const v of kit.versions ?? []) map.set(`${kit.package}@${v.version}`, { entry: v, readme: kit.readme, id: kit.id, top: kit.version === v.version });
    }
    return map;
}

// Runs the tasks `limit` at a time. After a failure no new task starts, and the
// ones in flight finish (their throwaway directories are removed) before the
// first error is thrown.
async function pool(tasks, limit) {
    const results = new Array(tasks.length);
    let next = 0;
    let failure;
    const worker = async () => {
        while (next < tasks.length && !failure) {
            const i = next++;
            try {
                results[i] = await tasks[i]();
            } catch (err) {
                failure ??= err;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    if (failure) throw failure;
    return results;
}

async function buildAnnounced(source) {
    const view = JSON.parse(await run('npm', ['view', `${source.package}@${source.version}`, '--json'], { cwd: ROOT }));
    return {
        kit: kitFields(source, source.version, 'announced', view, view.dist?.integrity),
        readme: undefined
    };
}

function kitFields(source, version, status, pkg, integrity) {
    return {
        id: source.id,
        name: source.name,
        summary: source.summary ?? pkg.description,
        publisher: source.publisher,
        package: source.package,
        version,
        status,
        integrity,
        license: pkg.license,
        repository: httpsRepository(pkg),
        homepage: pkg.homepage?.startsWith('https://') ? pkg.homepage : undefined,
        npmUrl: npmUrl(source.package, version),
        readme: undefined,
        categories: source.categories ?? [],
        icon: source.icon,
        replaces: source.replaces ?? [],
        migrationNotes: migrationNotesOf(source),
        node: pkg.engines?.node
    };
}

async function buildKit(source, { reuse, full, registry }) {
    if (source.status === 'announced') return buildAnnounced(source);
    const versions = newestFirst([...new Set([source.version, ...(source.versions ?? [])])]);
    const packument = await fetchPackument(source.package, { registry });
    const described = await pool(
        versions.map((version) => async () => {
            const published = packument.versions?.[version];
            if (!published) throw new Error(`${source.package}@${version} is not published`);
            const kept = reuse.get(`${source.package}@${version}`);
            if (!full && kept && kept.entry.integrity === published.dist?.integrity) {
                // The README of the top-level version is the committed file.
                const readmeFile = kept.top && kept.id === source.id && kept.readme ? join(OUTPUT_DIR, kept.readme) : undefined;
                const needsReadme = version === source.version;
                if (!needsReadme || (readmeFile && existsSync(readmeFile))) {
                    console.error(`  = ${source.id}@${version}`);
                    return {
                        entry: kept.entry,
                        pkg: published,
                        readme: readmeFile && existsSync(readmeFile) ? readFileSync(readmeFile, 'utf8') : undefined
                    };
                }
            }
            console.error(`  + ${source.id}@${version}`);
            const info = await discover(source.package, version);
            if (info.integrity !== published.dist?.integrity) {
                throw new Error(`${source.package}@${version}: installed integrity differs from the registry's`);
            }
            // Kit-level metadata (license, repository, homepage) is read from the
            // registry for every version, discovered or reused, so a rebuild
            // never depends on which versions were reused.
            return { entry: versionEntry(source.package, version, packument, info), pkg: published, readme: info.readme };
        }),
        CONCURRENCY
    );
    const top = described[versions.indexOf(source.version)];
    // A pre-release is always a preview; sources.json may also flag a
    // released version as preview.
    const status = isPrerelease(source.version) || source.status === 'preview' ? 'preview' : 'available';
    const kit = kitFields(source, source.version, status, top.pkg, top.entry.integrity);
    kit.readme = top.readme !== undefined ? `readme/${source.id}.md` : undefined;
    const { node, firebaseFunctions, functions, params, roles, apis, lifecycleHooks } = top.entry;
    Object.assign(kit, { node, firebaseFunctions, functions, params, roles, apis, lifecycleHooks });
    kit.versions = described.map((d) => d.entry);
    return { kit: JSON.parse(JSON.stringify(kit)), readme: top.readme }; // stringify drops undefined fields
}

function argValue(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
    const check = process.argv.includes('--check');
    const full = process.argv.includes('--full');
    const fallbackFile = argValue('--fallback');
    const summaryFile = argValue('--summary');
    const sources = JSON.parse(readFileSync(SOURCES, 'utf8'));
    const previous = fallbackFile ? JSON.parse(readFileSync(fallbackFile, 'utf8')) : undefined;
    const reuse = full ? new Map() : reusableVersions();
    const registry = registryURL();
    const files = new Map(); // path relative to catalog/v1 -> content
    const kits = [];
    let sourcesChanged = false;
    for (const [index, s] of sources.kits.entries()) {
        console.error(`• ${s.id} (${s.package}@${s.version}${s.versions?.length ? ` +${s.versions.length}` : ''})`);
        let built;
        try {
            built = await buildKit(s, { reuse, full, registry });
        } catch (err) {
            const before = previous?.kits.find((p) => p.id === s.id);
            if (!before || JSON.stringify(before) === JSON.stringify(s)) throw err;
            const reason = String(err?.message ?? err).split('\n')[0];
            console.error(`  ✗ ${s.id}: ${reason}; keeping its previous entry`);
            if (summaryFile) appendFileSync(summaryFile, `- ❌ ${s.id}: the new versions failed (${reason}); it stays at ${before.version}\n`);
            built = await buildKit(before, { reuse, full, registry });
            sources.kits[index] = before;
            sourcesChanged = true;
        }
        if (built.readme !== undefined) files.set(built.kit.readme, built.readme);
        kits.push(built.kit);
    }
    if (sourcesChanged && !check) {
        // Nothing moved after all: the date stays too.
        if (previous && JSON.stringify(previous.kits) === JSON.stringify(sources.kits)) sources.updatedAt = previous.updatedAt;
        writeFileSync(SOURCES, `${formatSources(sources)}\n`);
    }
    kits.sort((a, b) => a.id.localeCompare(b.id));
    const catalog = {
        schemaVersion: SCHEMA_VERSION,
        generator: { revision: GENERATOR_REVISION },
        updatedAt: sources.updatedAt,
        publishers: sources.publishers,
        kits
    };
    const errors = validateCatalog(catalog);
    if (errors.length) {
        console.error(errors.map((e) => `✗ ${e}`).join('\n'));
        process.exitCode = 1;
        return;
    }
    files.set('catalog.json', `${JSON.stringify(catalog, null, 2)}\n`);

    const existing = existsSync(README_DIR) ? readdirSync(README_DIR).map((f) => `readme/${f}`) : [];
    const stale = existing.filter((f) => !files.has(f));
    if (check) {
        const changed = [...files].filter(([f, text]) => {
            const path = join(OUTPUT_DIR, f);
            return !existsSync(path) || readFileSync(path, 'utf8') !== text;
        });
        if (changed.length || stale.length) {
            console.error(`out of date: ${[...changed.map(([f]) => f), ...stale].join(', ')}`);
            console.error('run `npm run build:catalog` and commit catalog/v1');
            process.exitCode = 1;
            return;
        }
        console.error('catalog is up to date');
        return;
    }
    mkdirSync(README_DIR, { recursive: true });
    for (const f of stale) rmSync(join(OUTPUT_DIR, f));
    for (const [f, text] of files) writeFileSync(join(OUTPUT_DIR, f), text);
    console.error(`wrote ${OUTPUT} (${catalog.kits.length} kits, ${kits.reduce((n, k) => n + (k.versions?.length ?? 0), 0)} versions)`);
}

main().catch((err) => {
    console.error(err?.stack ?? String(err));
    process.exitCode = 1;
});
