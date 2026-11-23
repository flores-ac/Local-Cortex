/**
 * Merge local GraphQL projects with a team/online fixture.
 * Unions by project name and branch name; tags `_origin`: local | online | both.
 * Attach uses `buildTeamInjection` to add only missing nodes (no remount).
 */

import { buildProjectGraph } from './buildGraph.js';
import { branchNodeId } from './mcpProtocol.js';
import { filterFixtureForTeam, resolveTeamForAttach } from './demoAuth.js';

function countProjects(projects) {
  return (projects || []).length;
}

function countBranches(projects) {
  return (projects || []).reduce((n, p) => n + (p.branches?.length || 0), 0);
}

function countKnowledge(projects) {
  return (projects || []).reduce((n, p) => n + (p.tacitKnowledge?.length || 0), 0);
}

function cloneProject(p, origin) {
  return {
    ...p,
    _origin: origin,
    branches: (p.branches || []).map((b) => ({ ...b, entries: [...(b.entries || [])], _origin: origin })),
    tacitKnowledge: (p.tacitKnowledge || []).map((tk) => ({ ...tk, _origin: origin })),
    relatedProjects: [...(p.relatedProjects || [])],
  };
}

function mergeBranchLists(localBranches, onlineBranches) {
  const byName = new Map();
  for (const b of localBranches || []) {
    byName.set(b.name, {
      ...b,
      entries: [...(b.entries || [])],
      _origin: 'local',
    });
  }
  for (const b of onlineBranches || []) {
    const existing = byName.get(b.name);
    if (!existing) {
      byName.set(b.name, {
        ...b,
        entries: [...(b.entries || [])],
        _origin: 'online',
      });
      continue;
    }
    const seen = new Set(existing.entries.map((e) => `${e.timestamp}|${e.content || ''}`));
    for (const e of b.entries || []) {
      const key = `${e.timestamp}|${e.content || ''}`;
      if (!seen.has(key)) {
        existing.entries.push(e);
        seen.add(key);
      }
    }
    existing._origin = 'both';
  }
  return [...byName.values()];
}

function mergeTacitLists(localTk, onlineTk) {
  const out = [];
  const seen = new Set();
  for (const tk of localTk || []) {
    const key = (tk.title || '').trim().toLowerCase();
    seen.add(key);
    out.push({ ...tk, _origin: 'local' });
  }
  for (const tk of onlineTk || []) {
    const key = (tk.title || '').trim().toLowerCase();
    if (seen.has(key)) {
      const idx = out.findIndex((t) => (t.title || '').trim().toLowerCase() === key);
      if (idx >= 0) out[idx] = { ...out[idx], _origin: 'both' };
      continue;
    }
    seen.add(key);
    out.push({ ...tk, _origin: 'online' });
  }
  return out;
}

export function computeCompareStats(localProjects, onlineProjects) {
  const local = localProjects || [];
  const online = onlineProjects || [];
  const localNames = new Set(local.map((p) => p.name));
  const onlineNames = new Set(online.map((p) => p.name));
  const overlapNames = [...localNames].filter((n) => onlineNames.has(n));
  return {
    local: {
      projects: countProjects(local),
      branches: countBranches(local),
      knowledge: countKnowledge(local),
    },
    online: {
      projects: countProjects(online),
      branches: countBranches(online),
      knowledge: countKnowledge(online),
    },
    overlap: {
      projects: overlapNames.length,
      overlapPct:
        localNames.size + onlineNames.size === 0
          ? 0
          : Math.round(
              (100 * overlapNames.length) / Math.max(1, new Set([...localNames, ...onlineNames]).size),
            ),
    },
  };
}

/**
 * Full merge (tests / cold rebuild). Prefer `buildTeamInjection` for Attach.
 */
export function mergeLocalAndOnline(localProjects, localSim, onlineProjects, onlineSim) {
  const local = localProjects || [];
  const online = onlineProjects || [];
  const compare = computeCompareStats(local, online);

  const onlineByName = new Map(online.map((p) => [p.name, p]));
  const merged = [];

  for (const lp of local) {
    const op = onlineByName.get(lp.name);
    if (!op) {
      merged.push(cloneProject(lp, 'local'));
      continue;
    }
    const branches = mergeBranchLists(lp.branches, op.branches);
    const tacitKnowledge = mergeTacitLists(lp.tacitKnowledge, op.tacitKnowledge);
    const related = [...new Set([...(lp.relatedProjects || []), ...(op.relatedProjects || [])])];
    merged.push({
      name: lp.name,
      description: lp.description || op.description,
      stats: {
        totalBranches: branches.length,
        totalBranchEntries: branches.reduce((n, b) => n + (b.entries?.length || 0), 0),
      },
      branches,
      tacitKnowledge,
      relatedProjects: related,
      _origin: 'both',
    });
    onlineByName.delete(lp.name);
  }

  for (const op of onlineByName.values()) {
    merged.push(cloneProject(op, 'online'));
  }

  const simKey = (a, b) => [a, b].sort().join('::');
  const simMap = new Map();
  for (const s of [...(localSim || []), ...(onlineSim || [])]) {
    if (!s?.projectA || !s?.projectB) continue;
    const key = simKey(s.projectA, s.projectB);
    const prev = simMap.get(key);
    if (!prev || (s.similarity ?? 0) > (prev.similarity ?? 0)) simMap.set(key, s);
  }

  return {
    projects: merged,
    similarityData: [...simMap.values()],
    compare,
  };
}

/**
 * Build only nodes/edges missing from the live local graph.
 * Marks additions with `_teamInjected: true` for clean Detach.
 *
 * @param {object[]} localProjects
 * @param {Set<string>|string[]} existingNodeIds
 * @param {object} fixture `{ projects, similarityData }`
 * @param {{ branchEntryCap?: number }} [options]
 */
export function buildTeamInjection(localProjects, existingNodeIds, fixture, options = {}) {
  const existing = existingNodeIds instanceof Set ? existingNodeIds : new Set(existingNodeIds || []);
  const online = fixture?.projects || [];
  const onlineSim = fixture?.similarityData || [];
  const localByName = new Map((localProjects || []).map((p) => [p.name, p]));
  const compare = computeCompareStats(localProjects || [], online);

  const deltaProjects = [];
  const hubsToMarkBoth = [];

  for (const op of online) {
    const local = localByName.get(op.name);

    if (!local && !existing.has(op.name)) {
      deltaProjects.push(cloneProject(op, 'online'));
      continue;
    }

    if (existing.has(op.name) || local) {
      hubsToMarkBoth.push(op.name);
    }

    const localBranchNames = new Set((local?.branches || []).map((b) => b.name));
    const newBranches = (op.branches || [])
      .filter((b) => {
        const bid = branchNodeId(op.name, b.name);
        return bid && !existing.has(bid) && !localBranchNames.has(b.name);
      })
      .map((b) => ({ ...b, entries: [...(b.entries || [])], _origin: 'online' }));

    const localTkTitles = new Set(
      (local?.tacitKnowledge || []).map((t) => (t.title || '').trim().toLowerCase()),
    );
    const newTk = (op.tacitKnowledge || [])
      .filter((tk) => !localTkTitles.has((tk.title || '').trim().toLowerCase()))
      .map((tk) => ({ ...tk, _origin: 'online' }));

    if (!newBranches.length && !newTk.length) continue;

    deltaProjects.push({
      name: op.name,
      description: op.description,
      stats: {
        totalBranches: newBranches.length,
        totalBranchEntries: newBranches.reduce((n, b) => n + (b.entries?.length || 0), 0),
      },
      branches: newBranches,
      tacitKnowledge: newTk,
      relatedProjects: (op.relatedProjects || []).filter((r) => !existing.has(op.name) || true),
      _origin: existing.has(op.name) ? 'both' : 'online',
      _injectOntoExisting: existing.has(op.name),
    });
  }

  /** Include related-project / similarity only among names that will exist after inject. */
  const pendingHubs = new Set(deltaProjects.filter((p) => !p._injectOntoExisting).map((p) => p.name));
  const afterHubs = new Set([...existing, ...pendingHubs]);
  for (const p of deltaProjects) {
    p.relatedProjects = (p.relatedProjects || []).filter((r) => afterHubs.has(r));
  }

  const branchEntryCap = options.branchEntryCap ?? null;
  const filteredSim = (onlineSim || []).filter(
    (s) => afterHubs.has(s.projectA) && afterHubs.has(s.projectB),
  );

  const { nodes, edges } = buildProjectGraph(deltaProjects, filteredSim, { branchEntryCap });

  /** Remap tacit ids that collide with local `project::tk::i` indices. */
  const idRemap = new Map();
  const taken = new Set(existing);
  for (const n of nodes) {
    if (n._type === 'project' && deltaProjects.find((p) => p.name === n.id)?._injectOntoExisting) {
      continue;
    }
    if (existing.has(n.id) || taken.has(n.id)) {
      if (n._type === 'knowledge') {
        const project = String(n.id).split('::tk::')[0] || 'team';
        let i = 0;
        let nid = `${project}::tk::team::${i}`;
        while (taken.has(nid)) {
          i += 1;
          nid = `${project}::tk::team::${i}`;
        }
        idRemap.set(n.id, nid);
        taken.add(nid);
      }
      continue;
    }
    taken.add(n.id);
  }

  const nodesToAdd = [];
  for (const n of nodes) {
    if (n._type === 'project' && deltaProjects.find((p) => p.name === n.id)?._injectOntoExisting) {
      continue;
    }
    const id = idRemap.get(n.id) || n.id;
    if (existing.has(id)) continue;
    nodesToAdd.push({ ...n, id, _teamInjected: true });
  }

  const addedIds = new Set([...existing, ...nodesToAdd.map((n) => n.id)]);
  const edgesToAdd = [];
  for (const e of edges) {
    const from = idRemap.get(e.from) || e.from;
    const to = idRemap.get(e.to) || e.to;
    if (!addedIds.has(from) || !addedIds.has(to)) continue;
    if (existing.has(from) && existing.has(to)) continue;
    edgesToAdd.push({
      ...e,
      from,
      to,
      id: e.id || `team::${e._tier || 'e'}::${from}::${to}`,
      _teamInjected: true,
    });
  }

  const BOTH_BORDER = 'rgba(160, 210, 220, 0.85)';
  const nodeUpdates = hubsToMarkBoth
    .filter((id) => existing.has(id))
    .map((id) => ({
      id,
      borderWidth: 2.5,
      _origin: 'both',
      _teamMarkedBoth: true,
      color: { border: BOTH_BORDER },
    }));

  return {
    compare,
    nodesToAdd,
    edgesToAdd,
    nodeUpdates,
    hubsToMarkBoth,
  };
}

/**
 * Mock team API — async fixture fetch (simulates network).
 * When `auth` is passed, validates session/key/membership and filters by team.
 * @param {{ delayMs?: number, auth?: object }} options
 */
export async function fetchTeamMockApi({ delayMs = 280, auth = null } = {}) {
  if (!auth) {
    const err = new Error('Sign in to attach team memory');
    err.code = 'UNAUTHENTICATED';
    throw err;
  }

  const team = resolveTeamForAttach(auth);
  if (!auth.token || !String(auth.token).startsWith('demo.')) {
    const err = new Error('Invalid session token');
    err.code = 'UNAUTHENTICATED';
    throw err;
  }

  let fixture = await loadTeamFixture();
  fixture = filterFixtureForTeam(fixture, team);

  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return fixture;
}

export function loadTeamFixture() {
  return import('./data/team-fixture.json').then((m) => m.default || m);
}
