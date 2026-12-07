import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatSources } from './lib/format.mjs';
import { compare, isPrerelease, newestFirst } from './lib/semver.mjs';
import { fetchPackument, isKitRelease, registryURL, selectVersions, updateSource } from './lib/versions.mjs';

const kit = (version, extra = {}) => ({ version, dependencies: { 'firebase-functions': '^7.4.0' }, ...extra });
const packument = (...manifests) => ({ versions: Object.fromEntries(manifests.map((m) => [m.version, m])) });

test('semver precedence', () => {
    assert.ok(compare('0.1.3', '0.1.3-rc.0') > 0);
    assert.ok(compare('0.0.2-rc.10', '0.0.2-rc.9') > 0);
    assert.ok(compare('1.0.0-alpha', '1.0.0-alpha.1') < 0);
    assert.ok(compare('1.0.0-alpha.beta', '1.0.0-alpha.1') > 0);
    assert.ok(compare('1.0.0-beta.11', '1.0.0-rc.1') < 0);
    assert.equal(compare('1.2.3', '1.2.3+build'), 0);
    assert.deepEqual(newestFirst(['0.1.0', '0.1.3-rc.0', '0.1.3', '0.0.2-rc.17']), ['0.1.3', '0.1.3-rc.0', '0.1.0', '0.0.2-rc.17']);
    assert.ok(isPrerelease('0.0.2-rc.1'));
    assert.ok(!isPrerelease('0.1.0'));
    assert.throws(() => compare('^1.0.0', '1.0.0'));
    // Leading zeros are not semver (Go's x/mod/semver agrees).
    assert.throws(() => compare('1.1.0-rc.01', '1.0.0'));
    assert.throws(() => compare('01.0.0', '1.0.0'));
});

test('name reservations and deprecated versions are not kit releases', () => {
    assert.equal(isKitRelease({ version: '0.0.1' }), false);
    assert.equal(isKitRelease(kit('0.0.2', { deprecated: 'broken' })), false);
    assert.equal(isKitRelease({ version: '0.0.3', peerDependencies: { 'firebase-functions': '^7' } }), true);
    assert.equal(isKitRelease(kit('0.0.4')), true);
});

test('the highest stable release is recommended, in semver order', () => {
    // npm's next tag of firestore-bigquery-export (0.1.3-rc.0) is older than latest (0.1.3).
    const p = packument({ version: '0.0.1' }, kit('0.0.2-rc.17'), kit('0.1.0'), kit('0.1.1'), kit('0.1.2'), kit('0.1.3-rc.0'), kit('0.1.3'));
    assert.deepEqual(selectVersions(p), { recommended: '0.1.3', versions: ['0.1.3', '0.1.2', '0.1.1', '0.1.0'] });
});

test('pre-releases newer than the stable release stay installable', () => {
    const p = packument(kit('1.0.0'), kit('1.1.0-rc.0'), kit('1.1.0-rc.1'), kit('1.1.0-rc.2'), kit('0.9.0-rc.1'));
    assert.deepEqual(selectVersions(p), { recommended: '1.0.0', versions: ['1.1.0-rc.2', '1.1.0-rc.1', '1.0.0'] });
});

test('a kit with only pre-releases recommends the newest', () => {
    const p = packument({ version: '0.0.1' }, kit('0.0.2-rc.0'), kit('0.0.2-rc.1'), kit('0.0.2-rc.2'), kit('0.0.2-rc.3'), kit('0.0.2-rc.10'));
    assert.deepEqual(selectVersions(p), { recommended: '0.0.2-rc.10', versions: ['0.0.2-rc.10', '0.0.2-rc.3', '0.0.2-rc.2'] });
    assert.equal(selectVersions(packument({ version: '0.0.1' })), null);
});

test('updateSource moves the version, the status and the extra versions', () => {
    const source = { id: 'resize', package: '@x/resize', version: '0.0.2-rc.6', status: 'preview' };
    // Once a stable release exists, the older release candidates are no longer listed.
    const { source: next, changes } = updateSource(source, packument(kit('0.0.2-rc.6'), kit('0.0.2-rc.7'), kit('0.1.0')));
    assert.deepEqual(next, { id: 'resize', package: '@x/resize', version: '0.1.0', status: 'available' });
    const rc = updateSource(source, packument(kit('0.0.2-rc.5'), kit('0.0.2-rc.6'), kit('0.0.2-rc.7'))).source;
    assert.deepEqual(rc, { ...source, version: '0.0.2-rc.7', versions: ['0.0.2-rc.6', '0.0.2-rc.5'] });
    assert.match(changes.join('\n'), /0\.0\.2-rc\.6 → 0\.1\.0/);
    assert.match(changes.join('\n'), /preview → available/);
});

test('updateSource keeps the fields it does not manage, migrationNotes included', () => {
    const source = { id: 'shorten', package: '@x/shorten', version: '0.2.7-rc.0', status: 'preview', replaces: ['firebase/x'], migrationNotes: ['Remove the extension function.'] };
    const { source: next } = updateSource(source, packument(kit('0.2.7-rc.0'), kit('0.2.7-rc.1')));
    assert.deepEqual(next, { ...source, version: '0.2.7-rc.1', versions: ['0.2.7-rc.0'] });
});

test('updateSource leaves pinned and announced-only kits alone', () => {
    const pinned = { id: 'p', package: '@x/p', version: '1.0.0', status: 'available', autoUpdate: false };
    assert.deepEqual(updateSource(pinned, packument(kit('1.0.0'), kit('2.0.0'))), { source: pinned, changes: [], warnings: [] });
    const announced = { id: 'a', package: '@x/a', version: '0.0.1', status: 'announced' };
    assert.deepEqual(updateSource(announced, packument({ version: '0.0.1' })), { source: announced, changes: [], warnings: [] });
    // An announced kit becomes installable as soon as a kit release appears.
    assert.equal(updateSource(announced, packument({ version: '0.0.1' }, kit('0.0.2-rc.0'))).source.status, 'preview');
});

test('updateSource reports nothing when npm has nothing new', () => {
    const source = { id: 's', package: '@x/s', version: '1.0.0', status: 'available', versions: ['0.9.0'] };
    assert.deepEqual(updateSource(source, packument(kit('0.9.0'), kit('1.0.0'))).changes, []);
});

test('packuments come from the configured registry', async () => {
    assert.equal(registryURL({}), 'https://registry.npmjs.org/');
    assert.equal(registryURL({ npm_config_registry: 'https://mirror.example/npm' }), 'https://mirror.example/npm/');
    let asked;
    const fetchFn = async (url) => {
        asked = url;
        return { ok: true, json: async () => ({ versions: {} }) };
    };
    await fetchPackument('@scope/name', { registry: 'https://r.example/', fetchFn });
    assert.equal(asked, 'https://r.example/@scope%2Fname');
    await assert.rejects(fetchPackument('x', { registry: 'https://r.example/', fetchFn: async () => ({ ok: false, status: 404 }) }), /HTTP 404/);
});

test('sources keep their layout', () => {
    assert.equal(formatSources({ a: 1, b: ['x', 'y'], c: [{ d: true }] }), '{\n  "a": 1,\n  "b": ["x", "y"],\n  "c": [\n    {\n      "d": true\n    }\n  ]\n}');
});

test('a kit left with no installable version is a warning, never a change', () => {
    const source = { id: 'k', package: '@x/k', version: '1.0.0', status: 'available' };
    const res = updateSource(source, packument(kit('1.0.0', { deprecated: 'broken' })));
    assert.deepEqual(res.source, source);
    assert.deepEqual(res.changes, []);
    assert.match(res.warnings.join(), /no installable version/);
});

test('a kit promoted to stable asks for its summary to be checked', () => {
    const source = { id: 'k', package: '@x/k', summary: 'Release candidate of the official kit.', version: '0.0.2-rc.1', status: 'preview' };
    const res = updateSource(source, packument(kit('0.0.2-rc.1'), kit('0.0.2')));
    assert.equal(res.source.status, 'available');
    assert.match(res.warnings.join(), /summary/);
});
