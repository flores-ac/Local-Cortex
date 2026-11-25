#!/usr/bin/env node

import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.join(__dirname, '..');

describe('Local Cortex Testing Infrastructure', () => {
  test('Node.js testing framework is working', () => {
    assert.strictEqual(1 + 1, 2);
  });

  test('package name is local-cortex', async () => {
    const packagePath = path.join(root, 'package.json');
    const packageContent = await fs.readFile(packagePath, 'utf8');
    const packageData = JSON.parse(packageContent);
    assert.strictEqual(packageData.name, 'local-cortex');
  });

  test('index.js file exists', async () => {
    const indexPath = path.join(root, 'index.js');
    await fs.access(indexPath);
    assert.ok(true);
  });

  test('stdio guard and MCP entry imports exist', async () => {
    const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf8');
    assert.ok(indexSrc.includes("import './mcp-stdio-guard.mjs'"));
    assert.ok(indexSrc.includes('@modelcontextprotocol/sdk'));
  });

  test('tfjs-node is a runtime dependency (native encode)', async () => {
    const packageData = JSON.parse(
      await fs.readFile(path.join(root, 'package.json'), 'utf8'),
    );
    assert.ok(
      packageData.dependencies?.['@tensorflow/tfjs-node'],
      'tfjs-node required for native embeddings; MCP must lazy-load embeddings-cpu.js',
    );
    const indexSrc = await fs.readFile(path.join(root, 'index.js'), 'utf8');
    assert.ok(
      indexSrc.includes('loadEmbeddingsModule') &&
        indexSrc.includes("import('./embeddings-cpu.js')"),
      'embeddings must stay lazy-loaded so native TF cannot block MCP handshake',
    );
  });

  test('write root is ~/.local-cortex with legacy read fallback', async () => {
    const { WRITE_ROOT, LEGACY_ROOT, getStorageRoot, getReadRoots } = await import(
      '../lib/storage-roots.js'
    );
    assert.ok(WRITE_ROOT.endsWith('.local-cortex'));
    assert.ok(LEGACY_ROOT.endsWith('.cursor-cortex'));
    assert.strictEqual(getStorageRoot(), WRITE_ROOT);
    assert.ok(getReadRoots().includes(WRITE_ROOT));
  });
});

console.error('Local Cortex basic tests starting');
