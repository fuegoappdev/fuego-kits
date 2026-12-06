// The deploy manifest of a kit in this repository, read the way the catalog
// reads a published one: `npm pack` the kit, install the tarball alone in a
// throwaway directory (production dependencies only, no install scripts) and
// load it through firebase-functions' discovery loader (discover-kit.cjs) with
// an empty environment plus FIREBASE_KIT_INSTANCE_ID.
//
// Testing the packed package, not the workspace folder, catches what only
// shows once published: shared code left unbundled, a workspace package in
// `dependencies`, `lib/` missing from `files`, firebase-functions bundled by
// mistake (its registrations then land on another copy and the manifest comes
// out empty).
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeFunctions, PARAM_TYPES } from './catalog.mjs';

const DISCOVER = fileURLToPath(new URL('./discover-kit.cjs', import.meta.url));

function run(cmd, args, options) {
    return new Promise((ok, fail) => {
        execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
            if (err) {
                fail(new Error(`${cmd} ${args.join(' ')} failed:\n${stderr || err.message}`));
            } else {
                ok(stdout);
            }
        });
    });
}

/** The catalog's view of a manifest: what a changed snapshot means for users. */
export function manifestSummary(manifest) {
    const params = manifest.params ?? [];
    for (const p of params) {
        if (!PARAM_TYPES.includes(p.type)) {
            throw new Error(`param ${p.name}: type ${p.type} is not one the catalog knows (${PARAM_TYPES.join(', ')})`);
        }
    }
    return {
        functions: describeFunctions(manifest.endpoints),
        params,
        roles: manifest.requiredRoles ?? [],
        apis: manifest.requiredAPIs ?? [],
        lifecycleHooks: Object.keys(manifest.lifecycleHooks ?? {}),
        endpoints: manifest.endpoints ?? {},
    };
}

/**
 * Packs the (already built) kit in `kitDir`, installs it alone and returns
 * `{ package, version, firebaseFunctions, summary }`.
 */
export async function discoverPackedKit(kitDir, { instanceId = 'catalog' } = {}) {
    kitDir = resolve(kitDir instanceof URL ? fileURLToPath(kitDir) : kitDir);
    const dir = mkdtempSync(join(tmpdir(), 'fuego-kit-pack-'));
    try {
        const packed = JSON.parse(await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], { cwd: kitDir }));
        const tarball = join(dir, packed[0].filename);
        const app = join(dir, 'app');
        await run('mkdir', ['-p', app]);
        writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'kit-probe', private: true }));
        await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev', '--prefer-offline', tarball], { cwd: app });
        const name = packed[0].name;
        const installed = join(app, 'node_modules', ...name.split('/'));
        const out = await run(process.execPath, [DISCOVER, installed], {
            cwd: app,
            env: { PATH: process.env.PATH, HOME: dir, FIREBASE_KIT_INSTANCE_ID: instanceId },
        });
        const { firebaseFunctions, manifest } = JSON.parse(out);
        const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
        return { package: name, version: pkg.version, firebaseFunctions, files: packed[0].files.map((f) => f.path).sort(), summary: manifestSummary(manifest) };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
