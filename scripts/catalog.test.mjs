import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describeFunctions, MAX_MIGRATION_NOTE_CHARS, migrationNotesOf, triggerKind, validateCatalog } from './lib/catalog.mjs';

const valid = () => ({
    schemaVersion: 1,
    updatedAt: '2026-10-01',
    publishers: { fuego: { name: 'Fuego', verified: true } },
    kits: [
        {
            id: 'demo-kit',
            name: 'Demo',
            publisher: 'fuego',
            package: '@fuegoapp/kit-demo',
            version: '1.2.3',
            status: 'available',
            integrity: 'sha512-abc',
            readme: 'readme/demo-kit.md',
            replaces: ['firebase/firestore-send-email'],
            params: [{ name: 'COLLECTION', type: 'string' }]
        }
    ]
});

test('the committed catalog is valid', () => {
    const catalog = JSON.parse(readFileSync(new URL('../catalog/v1/catalog.json', import.meta.url)));
    assert.deepEqual(validateCatalog(catalog), []);
});

test('a valid catalog has no errors', () => {
    assert.deepEqual(validateCatalog(valid()), []);
});

test('invalid entries are reported', () => {
    const c = valid();
    c.kits.push({ ...c.kits[0] });
    c.kits[0].version = '^1.2.3';
    c.kits[0].integrity = 'sha1-x';
    c.kits[0].readme = 'https://evil.example/readme.md';
    c.kits[0].params.push({ name: 'lower', type: 'string' }, { name: 'COLLECTION', type: 'json' });
    const errors = validateCatalog(c).join('\n');
    for (const want of ['duplicate id', 'version must be exact', 'sha512 integrity', 'readme must be', 'invalid param name lower', 'duplicate param COLLECTION', 'invalid type json']) {
        assert.match(errors, new RegExp(want));
    }
});

test('announced kits need no integrity', () => {
    const c = valid();
    c.kits[0].status = 'announced';
    delete c.kits[0].integrity;
    assert.deepEqual(validateCatalog(c), []);
});

test('functions are summarised from the manifest endpoints', () => {
    const fns = describeFunctions({
        z: { taskQueueTrigger: {} },
        a: {
            eventTrigger: {
                eventType: 'google.cloud.firestore.document.v1.written',
                eventFilterPathPatterns: { document: '{{ params.COLLECTION }}/{id}' }
            }
        },
        s: { scheduleTrigger: { schedule: 'every 5 minutes' } }
    });
    assert.deepEqual(fns, [
        { name: 'a', trigger: 'firestore', eventType: 'google.cloud.firestore.document.v1.written', resource: '{{ params.COLLECTION }}/{id}' },
        { name: 's', trigger: 'scheduled', schedule: 'every 5 minutes' },
        { name: 'z', trigger: 'taskQueue' }
    ]);
    assert.equal(triggerKind({ eventTrigger: { eventType: 'custom.event.v1' } }), 'eventarc');
});

test('versions list every installable version, the top-level one included', () => {
    const c = valid();
    c.kits[0].versions = [
        { version: '1.3.0-rc.0', status: 'preview', integrity: 'sha512-new', params: [] },
        { version: '1.2.3', status: 'available', integrity: 'sha512-abc', params: [{ name: 'COLLECTION', type: 'string' }] }
    ];
    assert.deepEqual(validateCatalog(c), []);
});

test('invalid versions are reported', () => {
    const c = valid();
    c.kits[0].versions = [
        { version: '1.2.3', status: 'available', integrity: 'sha512-other' },
        { version: '1.2.3', status: 'beta', integrity: 'md5-x', npmUrl: 'http://x', params: [{ name: 'x', type: 'string' }] },
        { version: 'latest', status: 'preview', integrity: 'sha512-y' }
    ];
    const errors = validateCatalog(c).join('\n');
    for (const want of ['disagree on the integrity', 'duplicate version', 'invalid status', 'sha512 integrity is required', 'npmUrl must be https', 'invalid param name x', 'latest: version must be exact']) {
        assert.match(errors, new RegExp(want));
    }
    c.kits[0].versions = [];
    assert.match(validateCatalog(c).join('\n'), /non-empty array/);
    c.kits[0].versions = [{ version: '9.9.9', status: 'available', integrity: 'sha512-z' }];
    assert.match(validateCatalog(c).join('\n'), /must include 1\.2\.3/);
    c.kits[0].versions = Array.from({ length: 11 }, (_, i) => ({ version: `1.2.${i + 3}`, status: 'available', integrity: i ? 'sha512-x' : 'sha512-abc' }));
    c.kits[0].versions[0].version = '1.2.3';
    assert.match(validateCatalog(c).join('\n'), /at most 10 versions/);
});

test('migration notes: up to five plain-text lines of a kit that replaces an extension', () => {
    const c = valid();
    c.kits[0].migrationNotes = ['Remove the extension’s function once the kit is deployed.', 'é'.repeat(MAX_MIGRATION_NOTE_CHARS)];
    assert.deepEqual(validateCatalog(c), []);
    c.kits[0].migrationNotes.push('🙂'.repeat(MAX_MIGRATION_NOTE_CHARS)); // counted as code points
    assert.deepEqual(validateCatalog(c), []);
});

test('invalid migration notes are reported', () => {
    const cases = [
        [['a', 'b', 'c', 'd', 'e', 'f'], 'at most 5 migration notes'],
        ['one note', 'migrationNotes must be an array'],
        [[42], 'note 1 must be a string'],
        [['  '], 'note 1 is empty'],
        [[' padded'], 'leading or trailing spaces'],
        [['x'.repeat(MAX_MIGRATION_NOTE_CHARS + 1)], 'longer than 300 characters'],
        [['two\nlines'], 'control character or a line break'],
        [['tab\there'], 'control character'],
        [['para\u2029graph'], 'line break'],
        [['<b>bold</b>'], 'must be plain text'],
        [['a > b'], 'must be plain text']
    ];
    for (const [notes, want] of cases) {
        const c = valid();
        c.kits[0].migrationNotes = notes;
        assert.match(validateCatalog(c).join('\n'), new RegExp(want), JSON.stringify(notes));
    }
    const c = valid();
    c.kits[0].replaces = [];
    c.kits[0].migrationNotes = ['A note.'];
    assert.match(validateCatalog(c).join('\n'), /migrationNotes needs replaces/);
});

test('the generator copies migration notes from sources.json, and leaves out an empty list', () => {
    assert.deepEqual(migrationNotesOf({ migrationNotes: ['A note.'] }), ['A note.']);
    assert.equal(migrationNotesOf({ migrationNotes: [] }), undefined);
    assert.equal(migrationNotesOf({}), undefined);
});
