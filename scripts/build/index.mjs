/**
 * Build the package: clean dist, emit ESM and CommonJS with SWC, emit type
 * declarations with tsc, and write the module-type markers that let Node resolve
 * the dual build (ESM as `module`, CommonJS as `commonjs`).
 *
 * Run via `yarn build`, which puts `node_modules/.bin` on PATH.
 *
 * Usage:
 *   node scripts/build/index.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const SWC_IGNORE = '**/*.test.ts,**/*.d.ts';

const MODULE_MARKERS = [
  { dir: 'dist/esm', type: 'module' },
  { dir: 'dist/cjs', type: 'commonjs' },
];

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

// 1. Clean the previous build.
rmSync('dist', { recursive: true, force: true });

// 2. Emit ESM and CommonJS with SWC.
run('swc', ['src', '-d', 'dist/esm', '--strip-leading-paths', '--ignore', SWC_IGNORE]);
run('swc', [
  'src',
  '-d',
  'dist/cjs',
  '--config',
  'module.type=commonjs',
  '--strip-leading-paths',
  '--ignore',
  SWC_IGNORE,
]);

// 3. Emit type declarations with tsc.
run('tsc', ['--emitDeclarationOnly', '--outDir', 'dist/types', '--declarationDir', 'dist/types']);

// 4. Write the module-type markers.
for (const { dir, type } of MODULE_MARKERS) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/package.json`, `${JSON.stringify({ type }, null, 2)}\n`);
}
