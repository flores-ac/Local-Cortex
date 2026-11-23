#!/usr/bin/env node
/**
 * One-command install: Local Cortex (MCP) + Knowledge Explorer UI.
 * Plain `npm install` works; package.json overrides satisfy USE's stale tfjs 3.x peers.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

const major = Number(process.versions.node.split('.')[0]);
if (Number.isNaN(major) || major < 20) {
  console.error(`Local Cortex needs Node.js 20+. Found ${process.version}.`);
  process.exit(1);
}

console.error(`Node ${process.version} OK. Installing Local Cortex + Explorer…`);

const result = spawnSync('npm', ['install'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, LOCAL_CORTEX_SKIP_EXPLORER: '1' },
});

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

console.error('Installing explorer UI dependencies…');
const ex = spawnSync('npm', ['install', '--prefix', 'explorer'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (ex.status !== 0) {
  process.exit(ex.status ?? 1);
}

const mcpPath = path.join(root, 'index.js');
console.error(`
Setup complete — MCP server and Explorer UI are installed.

1) MCP (Cursor / Claude Code / any MCP client)
   name:    local-cortex
   command: node
   args:    ["${mcpPath}"]

   Writes: ~/.local-cortex
   Reads:  ~/.local-cortex, then legacy ~/.cursor-cortex if present

2) Knowledge Explorer (graph UI for the local + legacy stores)
   npm run ui
   → http://127.0.0.1:5180/
   (starts GraphQL hub :4000 + demo bridge :47123 + UI)
`);
