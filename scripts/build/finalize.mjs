/**
 * Write the module-type markers that let Node resolve the dual build correctly:
 * ESM output as `module`, CommonJS output as `commonjs`.
 *
 * Usage:
 *   node scripts/build/finalize.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';

const targets = [
  { dir: 'dist/esm', type: 'module' },
  { dir: 'dist/cjs', type: 'commonjs' },
];

for (const { dir, type } of targets) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/package.json`, `${JSON.stringify({ type }, null, 2)}\n`);
}
