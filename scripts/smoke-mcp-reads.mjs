#!/usr/bin/env node
/**
 * Smoke-test Local Cortex MCP read tools over stdio JSON-RPC.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn('node', [path.join(root, 'index.js')], {
  stdio: ['pipe', 'pipe', 'pipe'],
  cwd: root,
});

let buf = '';
const pending = new Map();
let nextId = 1;

child.stderr.on('data', (d) => {
  const s = d.toString();
  if (/Storage|Legacy|Error|Failed/.test(s)) process.stderr.write(`[mcp] ${s}`);
});

child.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout ${method}`));
    }, 20000);
    pending.set(id, (msg) => {
      clearTimeout(t);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

function textOf(result) {
  const parts = result?.content || [];
  return parts.map((p) => p.text || '').join('\n');
}

async function callTool(name, args) {
  const result = await request('tools/call', { name, arguments: args });
  return textOf(result);
}

const tests = [];

async function main() {
  await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'local-cortex-smoke', version: '0.0.1' },
  });
  notify('notifications/initialized', {});

  const listed = await request('tools/list', {});
  const names = (listed.tools || []).map((t) => t.name);
  tests.push(['tools/list', names.includes('read_project_context') && names.includes('read_branch_notes'), `${names.length} tools`]);

  const projCtx = await callTool('read_project_context', {
    projectName: 'local-cortex',
    currentProject: 'local-cortex',
  });
  tests.push(['read_project_context', /Local Cortex|local-cortex|STORAGE|Write|~\.local-cortex/i.test(projCtx), projCtx.slice(0, 120).replace(/\n/g, ' ')]);

  const notes = await callTool('read_branch_notes', {
    projectName: 'local-cortex',
    branchName: 'main',
  });
  tests.push(['read_branch_notes', /Branch Note|local-cortex|Explorer|Storage|deps/i.test(notes), notes.slice(0, 120).replace(/\n/g, ' ')]);

  const listCtx = await callTool('list_context_files', {
    projectName: 'local-cortex',
    listAll: false,
    currentProject: 'local-cortex',
  });
  tests.push(['list_context_files', /local-cortex|context|project/i.test(listCtx), listCtx.slice(0, 120).replace(/\n/g, ' ')]);

  const tacit = await callTool('read_tacit_knowledge', {
    projectName: 'local-cortex',
    searchTerm: 'storage',
  });
  tests.push(['read_tacit_knowledge', /storage|dual|local-cortex|knowledge|No documents|Found/i.test(tacit), tacit.slice(0, 140).replace(/\n/g, ' ')]);

  const search = await callTool('comprehensive_knowledge_search', {
    searchTerm: 'explorer settle branchEntries',
    projectName: 'local-cortex',
    maxResults: 5,
    semanticSearch: false,
  });
  tests.push(['comprehensive_knowledge_search', /explorer|branchEntries|settle|Results|similarity|local-cortex/i.test(search), search.slice(0, 140).replace(/\n/g, ' ')]);

  let failed = 0;
  for (const [name, ok, detail] of tests) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);
    if (!ok) failed++;
  }
  child.kill('SIGTERM');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('SMOKE FAIL', e);
  child.kill('SIGTERM');
  process.exit(1);
});
