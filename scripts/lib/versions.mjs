// Which versions of a kit the catalog lists, decided from the package's npm
// metadata only (its packument): no kit code is loaded here, so the daily job
// that runs it needs no sandbox.

import { compare, isPrerelease, newestFirst, parse } from './semver.mjs';

/** Stable releases listed per kit (newest first). */
export const KEEP_RELEASES = 4;
/** Pre-releases newer than the newest stable release. */
export const KEEP_PRERELEASES = 2;
/** Pre-releases listed for a kit that has no stable release yet. */
export const KEEP_PREVIEW_ONLY = 3;

/**
 * True when the version is a usable kit: not deprecated, and it depends on
 * firebase-functions. Google reserved every `@firebase-function-kits/*` name
 * with an empty 0.0.1 (no dependencies), which this leaves out.
 */
export function isKitRelease(manifest) {
    if (!manifest || manifest.deprecated) return false;
    if (!parse(manifest.version)) return false;
    return Boolean(manifest.dependencies?.['firebase-functions'] ?? manifest.peerDependencies?.['firebase-functions']);
}

/**
 * The versions to list for a package: the recommended one (highest stable kit
 * release, else highest pre-release, in semver order, never in dist-tag order)
 * and the installable ones, newest first. Null when the package has no kit
 * release yet.
 */
export function selectVersions(packument) {
    const releases = Object.values(packument?.versions ?? {})
        .filter(isKitRelease)
        .map((m) => m.version);
    if (!releases.length) return null;
    const sorted = newestFirst(releases);
    const stable = sorted.filter((v) => !isPrerelease(v));
    if (!stable.length) {
        const versions = sorted.slice(0, KEEP_PREVIEW_ONLY);
        return { recommended: versions[0], versions };
    }
    const recommended = stable[0];
    const newer = sorted.filter((v) => isPrerelease(v) && compare(v, recommended) > 0).slice(0, KEEP_PRERELEASES);
    return { recommended, versions: newestFirst([...newer, ...stable.slice(0, KEEP_RELEASES)]) };
}

/** Status of a kit (or of one version) from its version. */
export function statusOf(version) {
    return isPrerelease(version) ? 'preview' : 'available';
}

/**
 * Applies the npm metadata to one sources.json entry. Returns the new entry,
 * the human-readable changes (empty when nothing moved) and warnings for a
 * person to act on (they never count as a change). Entries with
 * `autoUpdate: false` are left alone.
 */
export function updateSource(source, packument) {
    if (source.autoUpdate === false) return { source, changes: [], warnings: [] };
    const picked = selectVersions(packument);
    const next = { ...source };
    if (!picked) {
        // Nothing installable (every release deprecated, or none is a kit):
        // the entry is left alone and a person decides, so the daily job
        // reports it without counting it as a change.
        if (source.status === 'announced') return { source, changes: [], warnings: [] };
        return { source, changes: [], warnings: [`${source.id}: no installable version on npm (deprecated?), left as is: review it`] };
    }
    next.version = picked.recommended;
    next.status = statusOf(picked.recommended);
    const extra = picked.versions.filter((v) => v !== picked.recommended);
    if (extra.length) next.versions = extra;
    else delete next.versions;

    const changes = [];
    if (source.version !== next.version) changes.push(`${source.id}: ${source.version} → ${next.version}`);
    const warnings = [];
    if (source.status !== next.status) {
        changes.push(`${source.id}: ${source.status} → ${next.status}`);
        if (next.status === 'available' && source.summary) {
            warnings.push(`${source.id}: now a stable release, check that its summary in sources.json no longer calls it a release candidate`);
        }
    }
    const before = new Set([source.version, ...(source.versions ?? [])]);
    const after = new Set([next.version, ...(next.versions ?? [])]);
    const added = [...after].filter((v) => !before.has(v));
    const removed = [...before].filter((v) => !after.has(v));
    if (added.length) changes.push(`${source.id}: lists ${newestFirst(added).join(', ')}`);
    if (removed.length) changes.push(`${source.id}: no longer lists ${removed.sort().join(', ')}`);
    return { source: next, changes, warnings };
}

/** Registry base URL (npm's own variable wins, as for npm itself). */
export function registryURL(env = process.env) {
    const url = env.npm_config_registry || env.NPM_CONFIG_REGISTRY || 'https://registry.npmjs.org/';
    return url.endsWith('/') ? url : `${url}/`;
}

/** Downloads the packument of `pkg` from the registry. */
export async function fetchPackument(pkg, { registry = registryURL(), fetchFn = fetch } = {}) {
    const res = await fetchFn(`${registry}${pkg.replace('/', '%2F')}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`${pkg}: registry answered HTTP ${res.status}`);
    return res.json();
}
