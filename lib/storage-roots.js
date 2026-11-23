/**
 * Local Cortex storage roots.
 *
 * WRITE root: ~/.local-cortex (always)
 * READ: prefer ~/.local-cortex, fall back to legacy ~/.cursor-cortex when a
 * path is missing locally. Never write into the legacy tree.
 *
 * Override write root: LOCAL_CORTEX_HOME
 * Override legacy root: CURSOR_CORTEX_HOME (default ~/.cursor-cortex)
 */
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

export const WRITE_ROOT =
  process.env.LOCAL_CORTEX_HOME || path.join(os.homedir(), '.local-cortex');

export const LEGACY_ROOT =
  process.env.CURSOR_CORTEX_HOME || path.join(os.homedir(), '.cursor-cortex');

/** Primary / write storage root (MCP mkdir, creates, updates). */
export function getStorageRoot() {
  return WRITE_ROOT;
}

export function getLegacyStorageRoot() {
  return LEGACY_ROOT;
}

export function legacyStoreExists() {
  try {
    return fs.existsSync(LEGACY_ROOT);
  } catch {
    return false;
  }
}

/** Roots to scan for reads/listings: local first, then legacy if present. */
export function getReadRoots() {
  const roots = [WRITE_ROOT];
  if (legacyStoreExists() && path.resolve(LEGACY_ROOT) !== path.resolve(WRITE_ROOT)) {
    roots.push(LEGACY_ROOT);
  }
  return roots;
}

function existsSync(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * Resolve a file path for reading: local if present, else legacy if present,
 * else the local path (caller may create it).
 */
export function resolveReadablePath(...segments) {
  const localPath = path.join(WRITE_ROOT, ...segments);
  if (existsSync(localPath)) return localPath;
  const legacyPath = path.join(LEGACY_ROOT, ...segments);
  if (existsSync(legacyPath)) return legacyPath;
  return localPath;
}

/** Always the local path — use for all writes. */
export function resolveWritablePath(...segments) {
  return path.join(WRITE_ROOT, ...segments);
}

/**
 * Read UTF-8 from local, else legacy. Throws if neither exists.
 */
export async function readTextPreferLocal(...segments) {
  const localPath = path.join(WRITE_ROOT, ...segments);
  try {
    return await fsp.readFile(localPath, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const legacyPath = path.join(LEGACY_ROOT, ...segments);
  return fsp.readFile(legacyPath, 'utf8');
}

/**
 * Unique basenames / relative entries across roots (local wins on conflict).
 * @param {string[]} relativeDirSegments dir under each root
 * @param {(name: string) => boolean} [filter]
 */
export async function listUniqueNames(relativeDirSegments, filter = () => true) {
  const seen = new Set();
  const names = [];
  for (const root of getReadRoots()) {
    const dir = path.join(root, ...relativeDirSegments);
    let entries;
    try {
      entries = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!filter(name) || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** Ensure write-root subdirs used by the MCP server exist. */
export async function ensureWriteLayout() {
  const sub = [
    '',
    'branch_notes',
    'context',
    'knowledge',
    'checklists',
    'embeddings',
    'critical_thinking',
  ];
  for (const s of sub) {
    await fsp.mkdir(s ? path.join(WRITE_ROOT, s) : WRITE_ROOT, { recursive: true });
  }
  return WRITE_ROOT;
}
