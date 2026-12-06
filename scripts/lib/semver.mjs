// Exact semantic versions (MAJOR.MINOR.PATCH[-PRERELEASE][+BUILD]): parsing and
// precedence as defined by semver 2.0.0 §11. No ranges: the catalog only holds
// exact versions.

const EXACT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parsed version, or null when `v` is not an exact semantic version. */
export function parse(v) {
    const m = EXACT.exec(String(v ?? ''));
    if (!m) return null;
    const pre = m[4] ? m[4].split('.') : [];
    // semver 2.0.0 §2 and §9: no leading zeros in numbers, no empty
    // identifier (the Fuego app's Go semver rejects them too).
    const leadingZero = (id) => /^0\d+$/.test(id);
    if ([m[1], m[2], m[3]].some(leadingZero) || pre.some((id) => id === '' || leadingZero(id))) return null;
    return { major: +m[1], minor: +m[2], patch: +m[3], pre };
}

/** True when `v` is a pre-release (`1.0.0-rc.1`). */
export function isPrerelease(v) {
    return (parse(v)?.pre.length ?? 0) > 0;
}

function compareIdentifiers(a, b) {
    const na = /^\d+$/.test(a);
    const nb = /^\d+$/.test(b);
    if (na && nb) return Math.sign(Number(a) - Number(b));
    if (na) return -1; // numeric identifiers have lower precedence
    if (nb) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Negative, zero or positive as `a` precedes, equals or follows `b`. */
export function compare(a, b) {
    const pa = parse(a);
    const pb = parse(b);
    if (!pa || !pb) throw new Error(`not an exact version: ${pa ? b : a}`);
    for (const key of ['major', 'minor', 'patch']) {
        if (pa[key] !== pb[key]) return Math.sign(pa[key] - pb[key]);
    }
    if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length; // a release follows its pre-releases
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
        if (i >= pa.pre.length) return -1;
        if (i >= pb.pre.length) return 1;
        const c = compareIdentifiers(pa.pre[i], pb.pre[i]);
        if (c) return c;
    }
    return 0;
}

/** Versions sorted newest first (a copy). */
export function newestFirst(versions) {
    return [...versions].sort((a, b) => compare(b, a));
}
