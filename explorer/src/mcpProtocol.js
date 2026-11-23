/**
 * Maps MCP-shaped bridge payloads → glow steps (ordered, optional delays).
 * POST from tools / thin assistant / shell.
 */

export function parseDemoPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.type === 'mcp') return { kind: 'mcp', data: raw };
  if (
    raw.type === 'focus'
    || raw.type === 'select'
    || raw.type === 'fit'
    || raw.type === 'clearGlow'
    || raw.type === 'clear_glow'
  ) {
    return { kind: 'legacy', data: raw };
  }
  return null;
}

/**
 * Matches cursor-cortex branch note paths (`branchName.replace(/[^a-zA-Z0-9-_]/g, '_')` in getBranchNotePath).
 * GraphQL `branches { name }` uses the **filename** stem (e.g. `demo_knowledge-explorer`), while MCP often
 * sends git-style `demo/knowledge-explorer` — same file, different string; we must align ids or glow misses nodes.
 */
export function sanitizeBranchNameForGraphId(branchName) {
  if (branchName == null || typeof branchName !== 'string') return '';
  const t = branchName.trim();
  if (!t) return '';
  return t.replace(/[^a-zA-Z0-9-_]/g, '_');
}

export function branchNodeId(projectName, branchName) {
  if (!projectName || !branchName) return null;
  const safe = sanitizeBranchNameForGraphId(branchName);
  if (!safe) return null;
  return `${projectName}::branch::${safe}`;
}

/** Primary `branchName` plus optional `branchNames` / `branches` from the bridge (multi-read). */
/**
 * Branch **head** nodes for a project in the loaded graph (`_type === 'branch'`, id `project::branch::name`).
 * Skips entry triangles (`::e::`) and other satellites.
 * @param {{ getIds: () => string[], get: (id: string) => object | null }} nodes vis-data DataSet
 */
export function collectBranchNodeIdsForProject(nodes, projectName) {
  if (!nodes || !projectName) return [];
  const prefix = `${projectName}::branch::`;
  const out = [];
  for (const id of nodes.getIds()) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) continue;
    if (id.includes('::e::')) continue;
    const n = nodes.get(id);
    if (n?._type === 'branch') out.push(id);
  }
  out.sort();
  return out;
}

/**
 * Nodes to glow for a branch-note **read**: each branch head plus every “surface” note —
 * GraphQL `::e::` triangles and live MCP `live::note::…` satellites (edge from that head).
 * @param {{ getIds: () => string[], get: (id: string) => object | null }} nodes
 * @param {{ getIds: () => string[], get: (id: string) => object | null } | null} edges
 * @param {string[]} branchHeadIds e.g. `project::branch::main`
 */
export function collectBranchReadSurfaceNodeIds(nodes, edges, branchHeadIds) {
  if (!nodes || !branchHeadIds?.length) return [];
  const heads = branchHeadIds.filter((id) => typeof id === 'string');
  if (!heads.length) return [];
  const headSet = new Set(heads);
  const out = new Set(heads);

  for (const id of nodes.getIds()) {
    if (typeof id !== 'string' || !id.includes('::e::')) continue;
    const n = nodes.get(id);
    if (n?._type !== 'branchEntry') continue;
    for (const bid of heads) {
      if (id.startsWith(`${bid}::e::`)) {
        out.add(id);
        break;
      }
    }
  }

  if (edges) {
    for (const eid of edges.getIds()) {
      const e = edges.get(eid);
      if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
      if (!headSet.has(e.from)) continue;
      const n = nodes.get(e.to);
      if (n?._type === 'branchEntry') out.add(e.to);
    }
  }

  return [...out].sort();
}

/** MCP payloads may nest Cursor-style `arguments`. Some clients send `arguments` as a JSON string. */
export function extractTacitReadHints(msg) {
  if (!msg || typeof msg !== 'object') return { documentName: '', searchTerm: '' };
  let a = msg.arguments;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      a = null;
    }
  }
  const fromArgs = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  const documentName = String(
    msg.documentName ?? fromArgs.documentName ?? fromArgs.document ?? '',
  ).trim();
  const searchTerm = String(
    msg.searchTerm ?? fromArgs.searchTerm ?? fromArgs.search ?? '',
  ).trim();
  return { documentName, searchTerm };
}

/**
 * When a tacit read matches diamonds, also glow the project hub so the graph does not look like
 * “one tiny satellite only” with no parent context.
 * @param {{ get: (id: string) => object | null }} nodes
 */
export function tacitReadGlowIdsWithProject(projectName, diamondIds, nodes) {
  const ids = (diamondIds || []).filter((id) => typeof id === 'string');
  if (!projectName || !nodes) return ids;
  if (nodes.get(projectName)) return [projectName, ...ids];
  return ids;
}

/** Collapse text for fuzzy match (alphanumeric only, lowercased). */
export function normalizeMatchKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '');
}

function filenameStemMatchKeys(documentName) {
  let s = String(documentName || '').trim();
  if (!s) return [];
  if (s.toLowerCase().endsWith('.md')) s = s.slice(0, -3);
  s = s.replace(/^\d{4}-\d{2}-\d{2}[-_]/, '');
  const spaced = s.replace(/_+/g, ' ').trim();
  const compact = s.replace(/_/g, '');
  return [...new Set([spaced, compact, s].map(normalizeMatchKey))].filter(Boolean);
}

export function tacitTitleMatchesDocumentName(title, documentName) {
  const t = normalizeMatchKey(title);
  if (!t) return false;
  const keys = filenameStemMatchKeys(documentName);
  for (const k of keys) {
    if (!k) continue;
    if (t.includes(k) || k.includes(t)) return true;
  }
  return false;
}

/**
 * Tacit knowledge diamonds: `project::tk::i` from GraphQL order. Match MCP `documentName` (filename)
 * or `searchTerm` to node `_tkTitle`.
 * @param {{ getIds: () => string[], get: (id: string) => object | null }} nodes
 */
export function collectTacitReadNodeIds(nodes, projectName, msg) {
  if (!nodes || !projectName) return [];
  const prefix = `${projectName}::tk::`;
  const candidates = [];
  for (const id of nodes.getIds()) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) continue;
    const n = nodes.get(id);
    if (n?._type !== 'knowledge') continue;
    candidates.push(id);
  }
  if (!candidates.length) return [];

  const { documentName, searchTerm } = extractTacitReadHints(msg);
  if (documentName) {
    const hits = candidates.filter((id) =>
      tacitTitleMatchesDocumentName((nodes.get(id)._tkTitle || '').trim(), documentName),
    );
    if (hits.length) return [...hits].sort();
  }
  if (searchTerm) {
    const q = normalizeMatchKey(searchTerm);
    if (q) {
      const hits = candidates.filter((id) =>
        normalizeMatchKey((nodes.get(id)._tkTitle || '').trim()).includes(q),
      );
      if (hits.length) return [...hits].sort();
    }
  }
  return [];
}

export function resolveBranchNodeIds(msg) {
  if (!msg?.projectName) return [];
  const pn = msg.projectName;
  const out = [];
  const seen = new Set();
  const push = (name) => {
    if (!name || typeof name !== 'string') return;
    const t = name.trim();
    if (!t) return;
    const id = branchNodeId(pn, t);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (typeof msg.branchName === 'string') push(msg.branchName);
  const extra = msg.branchNames ?? msg.branches;
  if (Array.isArray(extra)) {
    for (const b of extra) {
      if (typeof b === 'string') push(b);
      else if (b && typeof b === 'object' && typeof b.name === 'string') push(b.name);
    }
  }
  return out;
}

/**
 * @returns {{ ids: string[], delayMs: number }[]}
 */
export function mcpToGlowSteps(msg) {
  const tool = (msg.tool || '').toLowerCase().replace(/-/g, '_');
  const projectName = msg.projectName;
  const branchName = msg.branchName;
  const steps = [];

  switch (tool) {
    case 'read_branch_notes':
    case 'read_branch_note': {
      /** Notes-only read: glow branch node(s), not the project (that is `read_project_context`). */
      const branchIds = resolveBranchNodeIds(msg);
      if (branchIds.length) steps.push({ ids: branchIds, delayMs: 0 });
      break;
    }
    case 'read_project_context':
      if (projectName) steps.push({ ids: [projectName], delayMs: 0 });
      break;
    case 'read_branch_context': {
      const bids = resolveBranchNodeIds(msg);
      if (bids.length) steps.push({ ids: bids, delayMs: 0 });
      break;
    }
    case 'branch_created':
    case 'create_branch': {
      const bids = resolveBranchNodeIds(msg);
      if (bids.length) {
        steps.push({ ids: bids, delayMs: 0 });
      } else if (projectName && branchName) {
        steps.push({ ids: [`${projectName}::branch::${branchName}`], delayMs: 0 });
      }
      break;
    }
    case 'search_branch_notes':
    case 'comprehensive_knowledge_search':
    case 'list_context_files':
    case 'read_pipeline_context':
      if (projectName) steps.push({ ids: [projectName], delayMs: 0 });
      break;
    case 'read_tacit_knowledge':
      // Project fallback when no diamond match (see collectTacitReadNodeIds in NetworkView).
      break;
    case 'request_critical_thinking_space':
    case 'request_thinking_guidance':
    case 'check_critical_thinking_status':
      if (projectName && branchName) {
        steps.push({ ids: [`${projectName}::branch::${branchName}`], delayMs: 0 });
        steps.push({ ids: [projectName], delayMs: 480 });
      } else if (projectName) {
        steps.push({ ids: [projectName], delayMs: 0 });
      }
      break;
    default:
      break;
  }
  if (steps.length === 0 && projectName) {
    if (tool !== 'read_branch_notes' && tool !== 'read_branch_note') {
      steps.push({ ids: [projectName], delayMs: 0 });
    }
  }
  return steps;
}

/**
 * `create` = write / branch creation (cool blue glow); `read` = everything else (warm glow).
 * @param {{ tool?: string }} msg
 * @param {{ ids: string[], delayMs?: number, glowMode?: string }[]} steps
 */
export function annotateGlowSteps(msg, steps) {
  if (!steps?.length) return [];
  const t = (msg?.tool || '').toLowerCase().replace(/-/g, '_');
  const defaultMode =
    isWriteTool(msg?.tool || '') || t === 'branch_created' || t === 'create_branch' ? 'create' : 'read';
  return steps.map((s) => ({
    ...s,
    glowMode: s.glowMode === 'create' || s.glowMode === 'read' ? s.glowMode : defaultMode,
  }));
}

/** All graph node ids an MCP payload touches (for citation / selection UI). */
export function collectReferencedNodeIds(msg) {
  if (!msg || typeof msg !== 'object') return [];
  const toolRaw = msg.tool || '';
  if (isWriteTool(toolRaw) && msg.projectName) {
    const ids = new Set([msg.projectName]);
    const t = toolRaw.toLowerCase().replace(/-/g, '_');
    if (t.includes('update_branch_note') && msg.branchName) {
      const bid = branchNodeId(msg.projectName, msg.branchName);
      if (bid) ids.add(bid);
    }
    return [...ids];
  }
  const steps = mcpToGlowSteps(msg);
  const out = new Set();
  for (const s of steps) for (const id of s.ids) out.add(id);
  return [...out];
}

/**
 * Ordered glow steps within **one** MCP call (replay “Play path”). The overall tool **series** is the numbered citation list.
 * @returns {{ ids: string[], delayMs: number }[]}
 */
export function pathStepsForCitation(msg) {
  if (!msg || typeof msg !== 'object') return [];
  const toolRaw = msg.tool || '';
  const tool = toolRaw.toLowerCase().replace(/-/g, '_');
  if (isWriteTool(toolRaw) && msg.projectName) {
    if (tool.includes('update_branch_note') && msg.branchName) {
      const bid = branchNodeId(msg.projectName, msg.branchName);
      /** Replay targets the branch dot if the live note id is unknown (citation before pulse). */
      if (bid) {
        return annotateGlowSteps(msg, [{ ids: [bid], delayMs: 0 }]);
      }
    }
    return annotateGlowSteps(msg, [{ ids: [msg.projectName], delayMs: 0 }]);
  }
  const steps = annotateGlowSteps(msg, mcpToGlowSteps(msg));
  const filtered = steps.filter((s) => s.ids?.length);
  if (filtered.length) return filtered;
  const refs = collectReferencedNodeIds(msg);
  return refs.length ? annotateGlowSteps(msg, [{ ids: refs, delayMs: 0 }]) : [];
}

/** Ephemeral “write ping” star — attach to project (fallback / generic writes) */
export function makeWriteEventNode(projectName, toolLabel) {
  const id = `live::write::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`;
  return {
    node: {
      id,
      label: truncLabel(toolLabel || 'write', 28),
      size: 10,
      color: {
        background: 'rgba(255,200,120,0.45)',
        border: 'rgba(255,230,180,0.9)',
        highlight: { background: 'rgba(255,210,140,0.7)', border: '#fff' },
        hover: { background: 'rgba(255,210,140,0.6)', border: '#fff' },
      },
      font: { color: 'rgba(255,248,230,0.95)', size: 9, face: 'Inter, system-ui, sans-serif' },
      shape: 'star',
      shadow: { enabled: true, color: 'rgba(255,190,100,0.45)', size: 22, x: 0, y: 0 },
      borderWidth: 2,
      mass: 0.8,
      _type: 'liveWrite',
      _detail: {
        kind: 'liveWrite',
        title: toolLabel || 'write',
        content: toolLabel || 'Ephemeral write event',
        origin: 'local',
      },
    },
    edge: {
      from: projectName,
      to: id,
      color: { color: 'rgba(255,200,120,0.45)', highlight: 'rgba(255,230,200,0.6)' },
      width: 1.2,
      length: 90,
      arrows: { to: { enabled: false } },
      dashes: [4, 4],
    },
  };
}

/** Same palette as `buildGraph.js` tacit diamonds (`PALETTE.knowledge`). */
const TACIT_NODE_FONT = 'Inter, system-ui, sans-serif';

/**
 * Ephemeral tacit satellite for `create_tacit_knowledge` — same visual as GraphQL `…::tk::i` diamonds
 * (edge from **project** hub, not a star).
 */
export function makeTacitCreatePulseNode(projectName, titlePreview) {
  const id = `live::tk::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`;
  const raw = (titlePreview || '').replace(/\s+/g, ' ').trim();
  const label = raw ? truncLabel(raw, 20) : 'New tacit';
  return {
    node: {
      id,
      label: label || '·',
      size: 5,
      color: {
        background: 'rgba(200,114,127,0.5)',
        border: 'rgba(200,114,127,0.2)',
        highlight: { background: 'rgba(200,114,127,0.7)', border: 'rgba(255,255,255,0.2)' },
        hover: { background: 'rgba(200,114,127,0.6)', border: 'rgba(255,255,255,0.15)' },
      },
      font: { color: 'rgba(200,114,127,0.5)', size: 7, face: TACIT_NODE_FONT },
      shape: 'diamond',
      shadow: false,
      borderWidth: 1,
      mass: 1,
      _type: 'knowledge',
      _tkTitle: raw,
      _detail: {
        kind: 'knowledge',
        project: projectName,
        title: raw || 'New tacit',
        tags: [],
        dateCreated: '',
        origin: 'local',
      },
    },
    edge: {
      from: projectName,
      to: id,
      color: {
        color: 'rgba(255,255,255,0.035)',
        highlight: 'rgba(255,255,255,0.15)',
        hover: 'rgba(255,255,255,0.15)',
      },
      width: 0.3,
      length: 100 + Math.random() * 80,
      arrows: { to: { enabled: false } },
      smooth: false,
      hoverWidth: 0,
      selectionWidth: 0,
      _tier: 'knowledge',
    },
  };
}

/**
 * Match `branchEntry` in buildGraph.js — small triangle off the **branch name** node (`…::branch::name`),
 * not a second grey dot (which reads like another branch satellite from the project).
 */
const ENTRY_NOTE_FONT = 'Inter, system-ui, sans-serif';

/**
 * New note entry satellite — edge `from` must be the branch node id (`branchNodeId(project, branch)`).
 */
export function makeBranchNoteEntryNode(attachBranchId, messagePreview, branchShortLabel) {
  const id = `live::note::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`;
  const raw = (messagePreview || '').replace(/\s+/g, ' ').trim();
  const headline = raw ? truncLabel(raw, 24) : truncLabel(`Note · ${branchShortLabel || 'branch'}`, 24);
  return {
    node: {
      id,
      label: headline || '·',
      size: 3.5,
      color: {
        background: 'rgba(130,125,140,0.42)',
        border: 'rgba(160,155,175,0.22)',
        highlight: { background: 'rgba(150,145,165,0.55)', border: 'rgba(255,255,255,0.2)' },
        hover: { background: 'rgba(145,140,160,0.5)', border: 'rgba(255,255,255,0.12)' },
      },
      font: { color: 'rgba(180,175,190,0.75)', size: 6, face: ENTRY_NOTE_FONT },
      shape: 'triangleDown',
      shadow: false,
      borderWidth: 1,
      mass: 0.25,
      _type: 'branchEntry',
      _detail: {
        kind: 'entry',
        project: '',
        branch: branchShortLabel || '',
        content: raw || messagePreview || '',
        timestamp: '',
        origin: 'local',
      },
    },
    edge: {
      from: attachBranchId,
      to: id,
      color: {
        color: 'rgba(255,255,255,0.04)',
        highlight: 'rgba(255,255,255,0.15)',
        hover: 'rgba(255,255,255,0.15)',
      },
      width: 0.25,
      length: 48 + Math.random() * 28,
      arrows: { to: { enabled: false } },
      smooth: false,
      hoverWidth: 0,
      selectionWidth: 0,
      _tier: 'branch-entry',
    },
  };
}

function truncLabel(s, n) {
  const t = String(s);
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

export function isWriteTool(tool) {
  const t = (tool || '').toLowerCase().replace(/-/g, '_');
  return (
    t.includes('update_branch_note')
    || t.includes('update_context_file')
    || t.includes('create_tacit')
    || t.includes('create_tacit_knowledge')
    || (t.includes('write') && t.includes('note'))
  );
}
