import { branchNodeId } from './mcpProtocol.js';

/**
 * 1:1 with `renderProjects` in demo/knowledge-explorer/index.html (full depth):
 * activity-ranked palette, branch & tacit satellites, related-project edges,
 * invisible similarity-chain springs (tension/layout only).
 */

const PALETTE = {
  /** Legacy stepped ramp (12); superseded by `projectActivityRankColor` for stronger contrast. */
  project: [
    '#c8626e', '#bf5b66', '#b45a68', '#a8545f',
    '#9e4e58', '#944851', '#8c4654', '#7f3d4a',
    '#743842', '#6b3540', '#5f2d38', '#532630',
  ],
  branch: 'rgba(160,154,150,0.55)',
  branchBorder: 'rgba(160,154,150,0.25)',
  knowledge: 'rgba(200,114,127,0.5)',
  knowledgeBorder: 'rgba(200,114,127,0.2)',
  edge: 'rgba(255,255,255,0.16)',
  edgeHover: 'rgba(255,255,255,0.32)',
  edgeHighlight: 'rgba(255,255,255,0.4)',
  gravityEdge: 'rgba(255,255,255,0.1)',
  entry: 'rgba(130,125,140,0.42)',
  entryBorder: 'rgba(160,155,175,0.22)',
  /** Team / online-only provenance (demo merge) */
  onlineBranch: 'rgba(110, 168, 175, 0.62)',
  onlineBranchBorder: 'rgba(140, 200, 210, 0.55)',
  onlineKnowledge: 'rgba(90, 150, 165, 0.55)',
  onlineKnowledgeBorder: 'rgba(130, 195, 205, 0.4)',
  bothBorder: 'rgba(160, 210, 220, 0.85)',
};

const FONT = 'Inter, system-ui, sans-serif';

function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** RGB endpoints: bright rose (most recent) → deep maroon (least recent). Wider gap than the old 12-step hex list. */
const PROJECT_RANK_FRESH = { r: 242, g: 152, b: 168 };
const PROJECT_RANK_STALE = { r: 42, g: 18, b: 24 };

/**
 * @param {number} rank 0 = newest activity among all projects, (total-1) = oldest
 * @param {number} totalProjects
 */
export function projectActivityRankColor(rank, totalProjects) {
  if (totalProjects <= 0) return '#e898a8';
  const t = totalProjects === 1 ? 0 : rank / (totalProjects - 1);
  const r = Math.round(PROJECT_RANK_FRESH.r + (PROJECT_RANK_STALE.r - PROJECT_RANK_FRESH.r) * t);
  const g = Math.round(PROJECT_RANK_FRESH.g + (PROJECT_RANK_STALE.g - PROJECT_RANK_FRESH.g) * t);
  const b = Math.round(PROJECT_RANK_FRESH.b + (PROJECT_RANK_STALE.b - PROJECT_RANK_FRESH.b) * t);
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

function truncName(name, max) {
  if (!name) return '';
  const clean = name.replace(/^feature[/_]/, '').replace(/^hotfix[/_]/, '').replace(/_/g, ' ');
  return clean.length > max ? `${clean.substring(0, max)}…` : clean;
}

function trunc(s, n) {
  const t = (s || '').trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

function parseDate(str) {
  if (!str) return 0;
  const s = str.trim();
  if (s.includes('Z') || s.includes('+')) return new Date(s).getTime() || 0;
  const d = new Date(`${s.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

/**
 * @param {object[]} projects
 * @param {{ projectA: string, projectB: string, similarity: number }[]} similarityData
 * @param {{ branchEntryCap?: number|null }} [options]
 *   branchEntryCap: null = all note entries as micro-nodes; 0 = skip; >0 = use whatever GraphQL returned (already capped)
 */
export function buildProjectGraph(projects, similarityData = [], options = {}) {
  const showBranchEntries = options.branchEntryCap !== 0;
  const nodes = [];
  const edges = [];
  const edgeSet = new Set();
  const projectNames = new Set(projects.map((p) => p.name));

  const projectDates = projects.map((p, i) => {
    let latest = 0;
    (p.branches || []).forEach((b) => {
      (b.entries || []).forEach((e) => {
        const d = parseDate(e.timestamp);
        if (d > latest) latest = d;
      });
    });
    (p.tacitKnowledge || []).forEach((tk) => {
      const d = parseDate(tk.dateCreated);
      if (d > latest) latest = d;
    });
    return { idx: i, date: latest };
  });

  const ranked = [...projectDates].sort((a, b) => b.date - a.date);
  const nProjects = ranked.length;
  const colorByIndex = [];
  const rankByIndex = [];
  ranked.forEach((entry, rank) => {
    rankByIndex[entry.idx] = rank;
    colorByIndex[entry.idx] = projectActivityRankColor(rank, nProjects);
  });

  projects.forEach((p, i) => {
    const entries = p.stats ? p.stats.totalBranchEntries : 0;
    const size = Math.max(20, Math.min(55, 20 + Math.sqrt(entries || 0) * 2.2));
    const color = colorByIndex[i];
    const rank = rankByIndex[i] ?? 0;
    const recencyT = nProjects <= 1 ? 0 : rank / (nProjects - 1);
    /** Fresher hubs: slightly stronger halo so the brightness scale reads at a glance. */
    const shadowAlpha = 0.1 + (1 - recencyT) * 0.26;
    const shadowSize = 11 + (1 - recencyT) * 16;

    const projOrigin = p._origin || 'local';
    const projBorder =
      projOrigin === 'online'
        ? PALETTE.onlineBranchBorder
        : projOrigin === 'both'
          ? PALETTE.bothBorder
          : 'rgba(255,255,255,0.06)';
    const projBg =
      projOrigin === 'online'
        ? '#4a7a82'
        : color;

    nodes.push({
      id: p.name,
      label: p.name,
      size,
      color: {
        background: projBg,
        border: projBorder,
        highlight: { background: projBg, border: 'rgba(255,255,255,0.25)' },
        hover: { background: projBg, border: 'rgba(255,255,255,0.15)' },
      },
      font: { color: 'rgba(232,228,225,0.85)', size: 11, face: FONT },
      shape: 'dot',
      shadow: { enabled: true, color: hexToRgba(projOrigin === 'online' ? '#4a7a82' : color, shadowAlpha), size: shadowSize, x: 0, y: 0 },
      borderWidth: projOrigin === 'local' ? 1 : 2.5,
      borderWidthSelected: 2,
      mass: 1.5,
      _type: 'project',
      _origin: projOrigin,
      _detail: {
        kind: 'project',
        name: p.name,
        description: p.description || '',
        origin: projOrigin,
        stats: {
          branches: p.stats?.totalBranches ?? (p.branches || []).length,
          entries: p.stats?.totalBranchEntries ?? 0,
          knowledge: (p.tacitKnowledge || []).length,
        },
        relatedProjects: [...(p.relatedProjects || [])],
        branchNames: (p.branches || []).map((b) => b.name),
      },
    });

    (p.branches || []).forEach((b) => {
      const bId = branchNodeId(p.name, b.name);
      if (!bId) return;
      const bOrigin = b._origin || projOrigin || 'local';
      const isOnline = bOrigin === 'online';
      const isBoth = bOrigin === 'both';
      const bBg = isOnline ? PALETTE.onlineBranch : PALETTE.branch;
      const bBorder = isOnline || isBoth ? PALETTE.onlineBranchBorder : PALETTE.branchBorder;
      const entryList = Array.isArray(b.entries) ? b.entries : [];
      nodes.push({
        id: bId,
        label: truncName(b.name, 18),
        size: isOnline || isBoth ? 8 : 7,
        color: {
          background: bBg,
          border: bBorder,
          highlight: {
            background: isOnline ? 'rgba(130, 190, 200, 0.8)' : 'rgba(160,154,150,0.75)',
            border: 'rgba(255,255,255,0.2)',
          },
          hover: {
            background: isOnline ? 'rgba(120, 180, 190, 0.7)' : 'rgba(160,154,150,0.65)',
            border: 'rgba(255,255,255,0.15)',
          },
        },
        font: {
          color: isOnline ? 'rgba(160, 210, 218, 0.75)' : 'rgba(160,154,150,0.6)',
          size: 8,
          face: FONT,
        },
        shape: 'dot',
        shadow: false,
        borderWidth: isOnline || isBoth ? 2 : 1,
        mass: 1,
        _type: 'branch',
        _origin: bOrigin,
        _detail: {
          kind: 'branch',
          project: p.name,
          name: b.name,
          origin: bOrigin,
          entryCount: entryList.length,
          entries: entryList.map((e) => ({
            timestamp: e.timestamp || '',
            content: e.content || '',
          })),
        },
      });
      edges.push({
        from: p.name,
        to: bId,
        color: { color: PALETTE.gravityEdge, highlight: PALETTE.edgeHover, hover: PALETTE.edgeHover },
        width: 0.8,
        length: 140 + Math.random() * 80,
        arrows: { to: { enabled: false } },
        smooth: false,
        hoverWidth: 0,
        selectionWidth: 0,
        _tier: 'branch',
      });

      if (showBranchEntries && Array.isArray(b.entries)) {
        b.entries.forEach((ent, ei) => {
          const eId = `${bId}::e::${ei}`;
          const raw = (ent.content || '').replace(/\s+/g, ' ').trim();
          const label = raw ? trunc(raw, 24) : trunc(String(ent.timestamp || '').replace(' ', '·'), 18);
          nodes.push({
            id: eId,
            label: label || '·',
            size: 3.5,
            color: {
              background: PALETTE.entry,
              border: PALETTE.entryBorder,
              highlight: { background: 'rgba(150,145,165,0.55)', border: 'rgba(255,255,255,0.2)' },
              hover: { background: 'rgba(145,140,160,0.5)', border: 'rgba(255,255,255,0.12)' },
            },
            font: { color: 'rgba(180,175,190,0.75)', size: 6, face: FONT },
            shape: 'triangleDown',
            shadow: false,
            borderWidth: 1,
            mass: 0.25,
            /** Leaves stay out of barnesHut — pinned around parents after stabilize. */
            physics: false,
            _type: 'branchEntry',
            _pinParent: bId,
            _detail: {
              kind: 'entry',
              project: p.name,
              branch: b.name,
              index: ei,
              timestamp: ent.timestamp || '',
              content: ent.content || '',
              origin: bOrigin,
            },
          });
          edges.push({
            from: bId,
            to: eId,
            color: { color: 'rgba(255,255,255,0.11)', highlight: PALETTE.edgeHover, hover: PALETTE.edgeHover },
            width: 0.5,
            length: 48 + Math.random() * 28,
            arrows: { to: { enabled: false } },
            smooth: false,
            hoverWidth: 0,
            selectionWidth: 0,
            _tier: 'branch-entry',
          });
        });
      }
    });

    (p.tacitKnowledge || []).forEach((tk, ti) => {
      const tkId = `${p.name}::tk::${ti}`;
      const fullTitle = (tk.title || '').trim();
      const tkOrigin = tk._origin || projOrigin || 'local';
      const tkOnline = tkOrigin === 'online';
      nodes.push({
        id: tkId,
        label: truncName(tk.title, 20),
        size: 5,
        color: {
          background: tkOnline ? PALETTE.onlineKnowledge : PALETTE.knowledge,
          border: tkOnline || tkOrigin === 'both' ? PALETTE.onlineKnowledgeBorder : PALETTE.knowledgeBorder,
          highlight: {
            background: tkOnline ? 'rgba(110, 175, 190, 0.75)' : 'rgba(200,114,127,0.7)',
            border: 'rgba(255,255,255,0.2)',
          },
          hover: {
            background: tkOnline ? 'rgba(100, 165, 180, 0.65)' : 'rgba(200,114,127,0.6)',
            border: 'rgba(255,255,255,0.15)',
          },
        },
        font: {
          color: tkOnline ? 'rgba(140, 200, 210, 0.65)' : 'rgba(200,114,127,0.5)',
          size: 7,
          face: FONT,
        },
        shape: 'diamond',
        shadow: false,
        borderWidth: tkOnline || tkOrigin === 'both' ? 2 : 1,
        mass: 1,
        physics: false,
        _type: 'knowledge',
        _pinParent: p.name,
        _tkTitle: fullTitle,
        _origin: tkOrigin,
        _detail: {
          kind: 'knowledge',
          project: p.name,
          title: fullTitle,
          tags: Array.isArray(tk.tags) ? [...tk.tags] : [],
          dateCreated: tk.dateCreated || tk.date || '',
          author: tk.author || '',
          content: tk.content || '',
          origin: tkOrigin,
        },
      });
      edges.push({
        from: p.name,
        to: tkId,
        color: { color: PALETTE.gravityEdge, highlight: PALETTE.edgeHover, hover: PALETTE.edgeHover },
        width: 0.55,
        length: 100 + Math.random() * 80,
        arrows: { to: { enabled: false } },
        smooth: false,
        hoverWidth: 0,
        selectionWidth: 0,
        _tier: 'knowledge',
      });
    });
  });

  projects.forEach((p) => {
    const related = p.relatedProjects || [];
    for (const rel of related) {
      if (!projectNames.has(rel)) continue;
      const key = [p.name, rel].sort().join('::');
      if (edgeSet.has(key)) continue;
      edgeSet.add(key);
      edges.push({
        from: p.name,
        to: rel,
        color: { color: PALETTE.edge, highlight: PALETTE.edgeHighlight, hover: PALETTE.edgeHover },
        width: 1.5,
        length: 180,
        hoverWidth: 0.5,
        selectionWidth: 0.5,
        arrows: { to: { enabled: false } },
        smooth: { type: 'curvedCW', roundness: 0.12 },
        _tier: 'project',
      });
    }
  });

  const bestMatch = new Map();
  for (const sim of similarityData) {
    if (!projectNames.has(sim.projectA) || !projectNames.has(sim.projectB)) continue;
    for (const [self, other] of [
      [sim.projectA, sim.projectB],
      [sim.projectB, sim.projectA],
    ]) {
      if (!bestMatch.has(self) || sim.similarity > bestMatch.get(self).similarity) {
        bestMatch.set(self, { other, similarity: sim.similarity });
      }
    }
  }
  const chainSet = new Set();
  for (const [proj, match] of bestMatch) {
    const key = [proj, match.other].sort().join('::');
    if (chainSet.has(key)) continue;
    chainSet.add(key);
    const dist = 120 + 200 * (1 - match.similarity) ** 0.4;
    edges.push({
      from: proj,
      to: match.other,
      length: dist,
      width: 0,
      color: { color: 'transparent', highlight: 'transparent', hover: 'transparent' },
      arrows: { to: { enabled: false } },
      smooth: false,
      selectionWidth: 0,
      hoverWidth: 0,
      _tier: 'similarity-chain',
    });
  }

  return { nodes, edges };
}

/**
 * Place physics:false leaves (branch entries / tacit) in a ring around their parent.
 * Call after hub+branch stabilization so parents have real coordinates.
 * @param {import('vis-network').Network} network
 * @param {import('vis-data').DataSet} nodesData
 */
export function pinLeafSatellitesAroundParents(network, nodesData) {
  if (!network || !nodesData) return 0;
  const leaves = nodesData.get({
    filter: (n) =>
      (n._type === 'branchEntry' || n._type === 'knowledge') && n._pinParent && n.physics === false,
  });
  if (!leaves.length) return 0;
  const parentIds = [...new Set(leaves.map((n) => n._pinParent))];
  const positions = network.getPositions(parentIds);
  const byParent = new Map();
  for (const n of leaves) {
    if (!byParent.has(n._pinParent)) byParent.set(n._pinParent, []);
    byParent.get(n._pinParent).push(n);
  }
  const updates = [];
  for (const [parentId, kids] of byParent) {
    const p = positions[parentId];
    if (!p) continue;
    const n = kids.length;
    const radius = kids[0]?._type === 'branchEntry' ? 52 : 90;
    kids.forEach((kid, i) => {
      const angle = (Math.PI * 2 * i) / n - Math.PI / 2;
      updates.push({
        id: kid.id,
        x: p.x + Math.cos(angle) * radius,
        y: p.y + Math.sin(angle) * radius,
        physics: false,
      });
    });
  }
  if (updates.length) nodesData.update(updates);
  return updates.length;
}

/** Same branch satellite as in `buildProjectGraph` — for live MCP when a branch is created or missing from GraphQL. */
export function templateBranchSatellite(projectName, branchName) {
  const bId = branchNodeId(projectName, branchName);
  if (!bId) throw new Error('templateBranchSatellite: invalid project/branch');
  return {
    node: {
      id: bId,
      label: truncName(branchName, 18),
      size: 7,
      color: {
        background: PALETTE.branch,
        border: PALETTE.branchBorder,
        highlight: { background: 'rgba(160,154,150,0.75)', border: 'rgba(255,255,255,0.2)' },
        hover: { background: 'rgba(160,154,150,0.65)', border: 'rgba(255,255,255,0.15)' },
      },
      font: { color: 'rgba(160,154,150,0.6)', size: 8, face: FONT },
      shape: 'dot',
      shadow: false,
      borderWidth: 1,
      mass: 1,
      _type: 'branch',
    },
    edge: {
      from: projectName,
      to: bId,
      color: { color: PALETTE.gravityEdge, highlight: PALETTE.edgeHover, hover: PALETTE.edgeHover },
      width: 0.8,
      length: 140 + Math.random() * 80,
      arrows: { to: { enabled: false } },
      smooth: false,
      hoverWidth: 0,
      selectionWidth: 0,
      _tier: 'branch',
    },
  };
}
