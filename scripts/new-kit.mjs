#!/usr/bin/env node
// Starts a new kit: copies kits/_template/ to kits/<id>/ and fills in its id.
//
// Usage: node scripts/new-kit.mjs <id> [--name "Display name"] [--summary "One line"]
//        [--root <repository root>] [--no-install]
//
// Then: npm install (adds the workspace to the lockfile), write the kit, and
// `npm test -w kits/<id>`; the first run writes tests/manifest.snapshot.json.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Why `id` cannot be a kit id, or null. */
export function checkId(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        return 'an id is 1 to 40 characters of a-z, 0-9 and -, starting with a letter or digit';
    }
    if (id.endsWith('-') || id.includes('--')) {
        return 'an id has no trailing or doubled -';
    }
    if (id === 'template' || id === 'common') {
        return `${id} is reserved`;
    }
    return null;
}

function titleOf(id) {
    return id.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function fill(dir, values) {
    for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            fill(path, values);
        } else if (entry !== 'LICENSE') {
            let text = readFileSync(path, 'utf8');
            for (const [key, value] of Object.entries(values)) {
                text = text.split(key).join(value);
            }
            writeFileSync(path, text);
        }
    }
}

export function newKit({ root, id, name, summary }) {
    const problem = checkId(id);
    if (problem) {
        throw new Error(`invalid kit id ${JSON.stringify(id)}: ${problem}`);
    }
    const target = join(root, 'kits', id);
    if (existsSync(target)) {
        throw new Error(`kits/${id} already exists`);
    }
    cpSync(join(root, 'kits', '_template'), target, { recursive: true });
    fill(target, {
        __ID__: id,
        // JSON-safe: the summary also lands in package.json.
        __NAME__: (name || titleOf(id)).replace(/["\\]/g, ''),
        __SUMMARY__: (summary || `${name || titleOf(id)}, a Firebase function kit by Fuego.`).replace(/["\\]/g, ''),
    });
    return target;
}

function arg(args, flag) {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const id = args[0];
    if (!id || id.startsWith('--')) {
        console.error('usage: node scripts/new-kit.mjs <id> [--name "Display name"] [--summary "One line"] [--no-install]');
        process.exit(2);
    }
    const root = resolve(arg(args, '--root') || fileURLToPath(new URL('..', import.meta.url)));
    try {
        const target = newKit({ root, id, name: arg(args, '--name'), summary: arg(args, '--summary') });
        console.log(`Created ${target}`);
        if (!args.includes('--no-install')) {
            execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
        }
        console.log(`Next: write the kit, then npm test -w kits/${id} (the first run writes tests/manifest.snapshot.json).`);
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
}
