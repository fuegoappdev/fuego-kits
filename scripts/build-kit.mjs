#!/usr/bin/env node
// Builds the kit in the current directory into lib/: src/index.ts (the
// functions) and src/lib.ts (side-effect-free handlers) are bundled with
// esbuild, CommonJS, Node 22. Every npm package stays external (they are the
// kit's `dependencies`); code reached by a relative path, kits/_common
// included, is bundled, so a published kit depends on no other Fuego package.
//
// Usage (from a kit's package.json): node ../../scripts/build-kit.mjs
import { build } from 'esbuild';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const kitDir = process.cwd();
const pkg = JSON.parse(readFileSync(join(kitDir, 'package.json'), 'utf8'));
for (const forbidden of ['@fuego-kits/common']) {
    if (pkg.dependencies?.[forbidden] || pkg.peerDependencies?.[forbidden]) {
        throw new Error(`${pkg.name}: ${forbidden} must not be a dependency (it is bundled)`);
    }
}
for (const required of ['firebase-functions', 'firebase-admin']) {
    if (!pkg.dependencies?.[required]) {
        throw new Error(`${pkg.name}: ${required} must be in dependencies (the catalog installs with --omit=dev)`);
    }
}

const entryPoints = ['src/index.ts', 'src/lib.ts'].filter((f) => existsSync(join(kitDir, f)));
rmSync(join(kitDir, 'lib'), { recursive: true, force: true });
await build({
    absWorkingDir: kitDir,
    entryPoints,
    outdir: 'lib',
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: true,
    sourcesContent: false,
    logLevel: 'warning',
    legalComments: 'inline',
});
