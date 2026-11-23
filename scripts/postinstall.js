#!/usr/bin/env node
/**
 * After root install: pull explorer UI deps in the same shot.
 * Skip with LOCAL_CORTEX_SKIP_EXPLORER=1.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const explorerPkg = path.join(root, 'explorer', 'package.json');

console.error(
  'Local Cortex: CPU TensorFlow.js for embeddings. Prefer: npm run setup (Node 20+).',
);

if (process.env.LOCAL_CORTEX_SKIP_EXPLORER === '1') {
  console.error('Skipping explorer install (LOCAL_CORTEX_SKIP_EXPLORER=1).');
  process.exit(0);
}

if (!fs.existsSync(explorerPkg)) {
  console.error('explorer/ not present; MCP-only install.');
  process.exit(0);
}

console.error('Installing explorer UI dependencies…');
const result = spawnSync(
  'npm',
  ['install', '--prefix', 'explorer'],
  { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' },
);
process.exit(result.status ?? 1);
