import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkId, newKit } from './new-kit.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function filesOf(dir) {
    return readdirSync(dir).flatMap((e) => (statSync(join(dir, e)).isDirectory() ? filesOf(join(dir, e)) : [join(dir, e)]));
}

test('kit ids follow the catalog rules', () => {
    for (const ok of ['hello-kit', 'a', 'x1', 'a'.repeat(40)]) assert.equal(checkId(ok), null, ok);
    for (const bad of ['', '_template', 'Hello', 'a_b', '-a', 'a-', 'a--b', 'a'.repeat(41), 'template', 'common', 'a/b']) {
        assert.notEqual(checkId(bad), null, bad);
    }
});

test('newKit copies the template with every placeholder filled', () => {
    const root = mkdtempSync(join(tmpdir(), 'fuego-new-kit-'));
    try {
        cpSync(join(ROOT, 'kits', '_template'), join(root, 'kits', '_template'), { recursive: true });
        const dir = newKit({ root, id: 'my-kit', name: 'My "kit"', summary: 'Does things.' });
        for (const file of filesOf(dir)) {
            assert.doesNotMatch(readFileSync(file, 'utf8'), /__(ID|NAME|SUMMARY)__/, file);
        }
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        assert.equal(pkg.name, '@fuegoapp/kit-my-kit');
        assert.equal(pkg.repository.directory, 'kits/my-kit');
        assert.equal(pkg.description, 'Does things.');
        assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /^# My kit$/m);
        assert.throws(() => newKit({ root, id: 'my-kit' }), /already exists/);
        assert.throws(() => newKit({ root, id: '_x' }), /invalid kit id/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('the template stays a publishable kit', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'kits/_template/package.json'), 'utf8'));
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['firebase-admin', 'firebase-functions']);
    assert.deepEqual(pkg.files, ['lib', 'README.md', 'CHANGELOG.md', 'LICENSE']);
    assert.equal(pkg.repository.url, 'git+https://github.com/fuegoappdev/fuego-kits.git');
    assert.equal(pkg.publishConfig.access, 'public');
});

test('every kit in kits/ is a workspace with the shared rules', () => {
    for (const id of readdirSync(join(ROOT, 'kits'))) {
        const dir = join(ROOT, 'kits', id);
        if (id.startsWith('_') || !statSync(dir).isDirectory()) continue;
        assert.equal(checkId(id), null, id);
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        assert.equal(pkg.name, `@fuegoapp/kit-${id}`);
        assert.equal(pkg.repository.directory, `kits/${id}`);
        assert.equal(pkg.license, 'Apache-2.0');
        assert.ok(!pkg.dependencies?.['@fuego-kits/common'], `${id}: _common is bundled, never a dependency`);
        for (const f of ['README.md', 'CHANGELOG.md', 'LICENSE', 'src/index.ts', 'src/config.ts', 'src/lib.ts', 'tests/discovery.test.ts', 'tests/manifest.snapshot.json']) {
            assert.ok(statSync(join(dir, f), { throwIfNoEntry: false }), `${id}: ${f} missing`);
        }
    }
});
