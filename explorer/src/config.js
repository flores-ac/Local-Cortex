/** Default GraphQL — override with ?graphql= in dev or Vite env */
export function getGraphqlUrl() {
  try {
    const q = new URLSearchParams(window.location.search).get('graphql');
    if (q) return q.includes('graphql') ? q.trim() : `${q.replace(/\/$/, '')}/graphql`;
  } catch {
    /* ignore */
  }
  if (import.meta.env.VITE_GRAPHQL_URL) return import.meta.env.VITE_GRAPHQL_URL;
  /** Same hostname as the page (127.0.0.1 vs localhost) so dev fetch targets match the tab origin. */
  if (typeof window !== 'undefined' && window.location?.hostname) {
    return `http://${window.location.hostname}:4000/graphql`;
  }
  return 'http://localhost:4000/graphql';
}

export function getBridgeUrl() {
  const p = new URLSearchParams(window.location.search);
  const port = p.get('bridgePort') || import.meta.env.VITE_BRIDGE_PORT || '47123';
  const host = p.get('bridgeHost') || '127.0.0.1';
  return `http://${host}:${port}/events`;
}

/**
 * Branch-note entries as tiny nodes under each branch.
 * Default: off. `?branchEntries=5` or `all` to opt in.
 */
/** When true (default), zoom the network to include every cumulatively glowing node after each glow change. */
/** Highlight graph edges whose endpoints are both context-glowing (off: `?contextGlowEdges=0`). */
export function getContextGlowEdges() {
  try {
    const p = new URLSearchParams(window.location.search);
    const raw = p.get('contextGlowEdges');
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
    return true;
  } catch {
    return true;
  }
}

export function getContextGlowAutofit() {
  try {
    const p = new URLSearchParams(window.location.search);
    const raw = p.get('contextGlowFocus');
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
    return true;
  } catch {
    return true;
  }
}

/** Comma-separated project names — limits the loaded graph (e.g. `?project=cortex-pitch`). */
export function getProjectNameFilter() {
  try {
    const p = new URLSearchParams(window.location.search).get('project');
    if (!p?.trim()) return null;
    const names = p.split(',').map((s) => s.trim()).filter(Boolean);
    return names.length ? names : null;
  } catch {
    return null;
  }
}

/** Ambient BFS wavefront on the graph (vanilla explorer parity). Off: `?ambientBfs=0`. */
export function getAmbientBfs() {
  try {
    const p = new URLSearchParams(window.location.search);
    const raw = p.get('ambientBfs');
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Cap branch-note entry triangles in the graph.
 * Default: off (0) — entry triangles cluster too hard on large local stores.
 * Opt in: `?branchEntries=5` (Cloud-style) or `?branchEntries=all`.
 * @returns {number|null} null = all entries; 0 = hide; >0 = newest N
 */
export function getBranchEntryCap() {
  try {
    const p = new URLSearchParams(window.location.search);
    const raw = p.get('branchEntries');
    if (raw === 'all') return null;
    if (raw === '0' || raw === 'false' || raw === 'off') return 0;
    if (raw == null || raw === '') return 0;
    const n = parseInt(raw, 10);
    if (Number.isNaN(n) || n < 0) return 0;
    return n;
  } catch {
    return 0;
  }
}
