// Moves the kits of catalog/sources.json to their newest npm versions.
//
//   node scripts/update-versions.mjs              update sources.json
//   node scripts/update-versions.mjs --dry-run    only print what would change
//   node scripts/update-versions.mjs --summary <file>   also write a Markdown summary
//
// It reads each package's npm metadata (no kit code runs here) and applies
// scripts/lib/versions.mjs: the recommended version is the highest stable kit
// release, else the highest pre-release, and up to a few more versions stay
// installable. Kits with "autoUpdate": false are left alone. When anything
// moved, updatedAt becomes today's date (UTC). Run `npm run build:catalog`
// afterwards to regenerate catalog/v1.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatSources } from './lib/format.mjs';
import { fetchPackument, registryURL, updateSource } from './lib/versions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = join(ROOT, 'catalog/sources.json');

function argValue(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
    const dryRun = process.argv.includes('--dry-run');
    const summaryFile = argValue('--summary');
    const sources = JSON.parse(readFileSync(SOURCES, 'utf8'));
    const registry = registryURL();
    const changes = [];
    const warnings = [];
    const failures = [];
    const kits = [];
    for (const source of sources.kits) {
        try {
            const packument = await fetchPackument(source.package, { registry });
            const res = updateSource(source, packument);
            kits.push(res.source);
            changes.push(...res.changes);
            warnings.push(...res.warnings);
        } catch (err) {
            kits.push(source);
            failures.push(`${source.id}: ${err.message}`);
        }
    }
    const today = new Date().toISOString().slice(0, 10);
    const moved = changes.length > 0;
    const next = { ...sources, updatedAt: moved ? today : sources.updatedAt, kits };

    const lines = [];
    lines.push(moved ? `Kit versions from ${registry}:` : `No kit moved (${registry}).`);
    for (const c of changes) lines.push(`- ${c}`);
    for (const w of warnings) lines.push(`- ⚠️ ${w}`);
    for (const f of failures) lines.push(`- ❌ ${f}`);
    console.error(lines.join('\n'));
    if (summaryFile) writeFileSync(summaryFile, `${lines.join('\n')}\n`);

    if (moved && !dryRun) writeFileSync(SOURCES, `${formatSources(next)}\n`);
    // A registry failure must not look like "nothing new".
    if (failures.length) process.exitCode = 1;
}

main();
