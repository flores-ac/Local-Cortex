#!/usr/bin/env node
/**
 * Local Cortex one-command explorer launcher.
 *
 *   node serve.mjs   (or: npm start)
 *
 * Brings up the whole demo stack with zero reconfig and opens the browser:
 *   - UI        static-serves ./dist on http://127.0.0.1:5180
 *   - Bridge    SSE GET /events + POST /demo on http://127.0.0.1:47123
 *               (MCP default → local-cortex glows the page with no client config)
 *   - Hub       spawns `node <CORTEX_ROOT>/graphql/server.cjs` on :4000 for graph data
 *
 * Page defaults already target these ports (see src/config.js): GraphQL :4000,
 * bridge :47123, same hostname as the tab. Nothing to pass in the URL.
 *
 * Each piece is health-checked and skipped if already running, so re-running is
 * safe. SIGINT (Ctrl-C) tears down anything this process started.
 *
 * Env overrides: UI_PORT, BRIDGE_PORT, HUB_PORT, CORTEX_ROOT, NO_OPEN=1.
 *
 * When vendored under local-cortex/explorer/, CORTEX_ROOT defaults to the parent
 * repo root (this checkout). Override only for unusual layouts.
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const UI_PORT = Number(process.env.UI_PORT || 5180);
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 47123);
const HUB_PORT = Number(process.env.HUB_PORT || 4000);
const HOST = '127.0.0.1';
const CORTEX_ROOT =
  process.env.CORTEX_ROOT || path.join(__dirname, '..');
const HUB_ENTRY = path.join(CORTEX_ROOT, 'graphql', 'server.cjs');
const DIST_DIR = path.join(__dirname, 'dist');

/** Things we started, torn down on exit. */
const startedServers = [];
let hubChild = null;

function log(tag, msg) {
  console.error(`[local-cortex] ${tag.padEnd(7)} ${msg}`);
}

/** True if something is already listening on the port (so we skip starting our own). */
function portInUse(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: HOST, port }, () => {
      sock.destroy();
      resolve(true);
    });
    sock.on('error', () => resolve(false));
    sock.setTimeout(800, () => {
      sock.destroy();
      resolve(false);
    });
  });
}

/** Poll until a port accepts connections (used after spawning the hub). */
async function waitForPort(port, { tries = 40, delayMs = 250 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await portInUse(port)) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

/**
 * Resolve a Node 18+ binary (global fetch) for the hub child — mirrors
 * cursor-cortex/scripts/mcp-launch.sh so a Node-16 login shell can't break us.
 */
function resolveNode18() {
  const candidates = ['/opt/homebrew/bin/node'];
  const nvmDir = path.join(os.homedir(), '.nvm', 'versions', 'node');
  try {
    const versions = fs
      .readdirSync(nvmDir)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) candidates.push(path.join(nvmDir, v, 'bin', 'node'));
  } catch {
    /* no nvm */
  }
  candidates.push('/usr/local/bin/node', process.execPath);

  for (const bin of candidates) {
    try {
      if (!fs.existsSync(bin)) continue;
      execFileSync(bin, ['-e', 'if (typeof fetch !== "function") process.exit(1)'], {
        stdio: 'ignore',
      });
      return bin;
    } catch {
      /* too old or unusable */
    }
  }
  return null;
}

// ── Bridge: SSE /events + POST /demo (copied from knowledge-explorer/scripts/demo-bridge.mjs) ──
/** @type {Set<import('node:http').ServerResponse>} */
const bridgeClients = new Set();

function cors(res, methods = 'GET, POST, OPTIONS') {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function bridgeBroadcast(obj) {
  const payload = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of bridgeClients) {
    try {
      res.write(payload);
    } catch {
      bridgeClients.delete(res);
    }
  }
}

function bridgeHandler(req, res) {
  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    return res.end();
  }

  if (req.url === '/events' && req.method === 'GET') {
    cors(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    bridgeClients.add(res);
    res.write(': cortex-launcher bridge\n\n');
    req.on('close', () => bridgeClients.delete(res));
    return;
  }

  if (req.url === '/demo' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      cors(res);
      try {
        const msg = JSON.parse(body || '{}');
        bridgeBroadcast(msg);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, deliveredTo: bridgeClients.size }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(e.message) }));
      }
    });
    return;
  }

  if (req.url === '/' || req.url === '/health') {
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(`cortex-launcher bridge · ${bridgeClients.size} SSE client(s)`);
  }

  cors(res);
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

// ── UI: static-serve ./dist (SPA fallback to index.html) ──
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function uiHandler(req, res) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  let filePath = path.join(DIST_DIR, rel);

  // Block path traversal outside dist; fall back to SPA index for unknown routes.
  if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      return res.end('Internal error');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

function openBrowser(url) {
  if (process.env.NO_OPEN === '1') return;
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref();
  } catch {
    log('open', `could not auto-open browser — visit ${url}`);
  }
}

function listen(server, port, label) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.removeListener('error', reject);
      startedServers.push({ server, label });
      resolve();
    });
  });
}

async function startHub() {
  if (await portInUse(HUB_PORT)) {
    log('hub', `already running on :${HUB_PORT} — reusing`);
    return;
  }
  if (!fs.existsSync(HUB_ENTRY)) {
    log('hub', `WARN not found at ${HUB_ENTRY} (set CORTEX_ROOT). Graph will be empty.`);
    return;
  }
  const nodeBin = resolveNode18();
  if (!nodeBin) {
    log('hub', 'WARN no Node 18+ binary found — cannot start hub. Graph will be empty.');
    return;
  }
  // Spawn from CORTEX_ROOT so Apollo resolves this checkout's node_modules
  // (same as `npm run hub`). Cold Apollo import can exceed 10s.
  log('hub', `starting in ${CORTEX_ROOT}`);
  log('hub', `${path.basename(nodeBin)} graphql/server.cjs → :${HUB_PORT}`);
  hubChild = spawn(nodeBin, [HUB_ENTRY], {
    cwd: CORTEX_ROOT,
    env: { ...process.env, PORT: String(HUB_PORT) },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  hubChild.on('exit', (code) => {
    if (code != null && code !== 0) log('hub', `exited with code ${code}`);
    hubChild = null;
  });
  // ~60s window — matches slow cold starts; do not continue until bound when we spawned it.
  if (await waitForPort(HUB_PORT, { tries: 120, delayMs: 500 })) {
    log('hub', `up on http://${HOST}:${HUB_PORT}/graphql`);
  } else {
    log(
      'hub',
      `WARN still not reachable on :${HUB_PORT} after 60s — UI will load with an empty graph. ` +
        `Or start manually: cd "${CORTEX_ROOT}" && npm run explorer`,
    );
  }
}

async function startBridge() {
  if (await portInUse(BRIDGE_PORT)) {
    log('bridge', `already running on :${BRIDGE_PORT} — reusing (glow still flows)`);
    return;
  }
  const server = http.createServer(bridgeHandler);
  try {
    await listen(server, BRIDGE_PORT, 'bridge');
    log('bridge', `SSE http://${HOST}:${BRIDGE_PORT}/events · POST /demo`);
  } catch (e) {
    if (e.code === 'EADDRINUSE') log('bridge', `:${BRIDGE_PORT} taken — reusing existing bridge`);
    else throw e;
  }
}

async function startUI() {
  if (!fs.existsSync(DIST_DIR)) {
    log('ui', `dist/ missing — run \`npm run build\` first (${DIST_DIR})`);
    process.exit(1);
  }
  if (await portInUse(UI_PORT)) {
    log('ui', `:${UI_PORT} already in use — open http://${HOST}:${UI_PORT}/ manually`);
    return;
  }
  const server = http.createServer(uiHandler);
  await listen(server, UI_PORT, 'ui');
  log('ui', `serving dist on http://${HOST}:${UI_PORT}/`);
}

function shutdown(signal) {
  log('exit', `${signal} — shutting down`);
  for (const { server } of startedServers) {
    try {
      server.close();
    } catch {
      /* ignore */
    }
  }
  if (hubChild) {
    try {
      hubChild.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
}

async function main() {
  log('start', 'Local Cortex launcher — hub + bridge + UI');
  await startHub();
  await startBridge();
  await startUI();

  const query = process.env.OPEN_QUERY ? `?${process.env.OPEN_QUERY.replace(/^\?/, '')}` : '';
  const url = `http://${HOST}:${UI_PORT}/${query}`;
  log('ready', `Explorer at ${url}  (Ctrl-C to stop)`);
  openBrowser(url);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((e) => {
  log('error', e.stack || String(e));
  process.exit(1);
});
