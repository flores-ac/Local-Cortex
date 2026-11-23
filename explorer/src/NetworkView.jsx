import React, { useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';
import { DataSet } from 'vis-data';
import { Network } from 'vis-network/standalone';
import { loadExplorerGraphData } from './graphql.js';
import { buildProjectGraph, pinLeafSatellitesAroundParents, templateBranchSatellite } from './buildGraph.js';
import { buildTeamInjection, fetchTeamMockApi } from './mergeGraphs.js';
import { attachAmbientBfsWavefront } from './bfsWavefront.js';
import {
  parseDemoPayload,
  mcpToGlowSteps,
  makeWriteEventNode,
  makeTacitCreatePulseNode,
  makeBranchNoteEntryNode,
  branchNodeId,
  isWriteTool,
  collectBranchNodeIdsForProject,
  collectBranchReadSurfaceNodeIds,
  collectTacitReadNodeIds,
  tacitReadGlowIdsWithProject,
  resolveBranchNodeIds,
  collectReferencedNodeIds,
  pathStepsForCitation,
  annotateGlowSteps,
} from './mcpProtocol.js';
import {
  getAmbientBfs,
  getBridgeUrl,
  getBranchEntryCap,
  getContextGlowAutofit,
  getContextGlowEdges,
  getProjectNameFilter,
} from './config.js';

/** Must match `drawNetwork` in demo/knowledge-explorer/index.html (vanilla explorer) */
const PALETTE_EDGE = 'rgba(255,255,255,0.16)';
const PALETTE_EDGE_HIGHLIGHT = 'rgba(255,255,255,0.4)';

const netOptionsBase = {
  physics: {
    enabled: true,
    solver: 'barnesHut',
    barnesHut: {
      gravitationalConstant: -2500,
      centralGravity: 0.6,
      springLength: 220,
      springConstant: 0.05,
      damping: 0.45,
      avoidOverlap: 0.4,
    },
    stabilization: {
      enabled: true,
      iterations: 350,
      updateInterval: 25,
      fit: true,
    },
    maxVelocity: 25,
    minVelocity: 1.0,
  },
  interaction: {
    hover: true,
    tooltipDelay: 150,
    zoomView: true,
    dragView: true,
    zoomSpeed: 0.5,
    navigationButtons: false,
    dragNodes: true,
  },
  nodes: {
    borderWidth: 1,
    borderWidthSelected: 2,
    shadow: { enabled: true, color: 'rgba(0,0,0,0.15)', size: 8, x: 0, y: 2 },
    chosen: {
      node(values) {
        values.shadowSize = 18;
        values.size *= 1.06;
      },
    },
  },
  edges: {
    color: { color: PALETTE_EDGE, highlight: PALETTE_EDGE_HIGHLIGHT },
    width: 1,
    arrows: { to: { enabled: false } },
    smooth: { type: 'curvedCW', roundness: 0.12 },
  },
};

/** Soften barnesHut when the graph is large — leaves are physics:false already. */
function netOptionsForSize(nodeCount) {
  // Don't structuredClone — netOptionsBase.nodes.chosen has functions (DataCloneError).
  const opts = {
    ...netOptionsBase,
    physics: {
      ...netOptionsBase.physics,
      barnesHut: { ...netOptionsBase.physics.barnesHut },
      stabilization: { ...netOptionsBase.physics.stabilization },
    },
    nodes: { ...netOptionsBase.nodes },
    edges: { ...netOptionsBase.edges },
    interaction: { ...netOptionsBase.interaction },
  };
  if (nodeCount > 600) {
    opts.physics.barnesHut.avoidOverlap = 0;
    opts.physics.barnesHut.gravitationalConstant = -1800;
    opts.physics.stabilization.iterations = 220;
    opts.physics.stabilization.updateInterval = 40;
    opts.nodes.shadow = false;
    opts.edges.smooth = false;
  }
  if (nodeCount > 1500) {
    opts.physics.stabilization.iterations = 140;
    opts.physics.barnesHut.damping = 0.55;
    opts.physics.minVelocity = 2.5;
  }
  return opts;
}

const AMBIENT_BFS_AUTO_OFF_NODES = 1200;

const GLOW_SHADOW = { enabled: true, color: 'rgba(255, 150, 175, 0.72)', size: 34, x: 0, y: 0 };
const GLOW_BORDER = 'rgba(255, 245, 248, 0.95)';
/** Write / branch-creation MCP — distinct from read context glow */
const GLOW_SHADOW_CREATE = { enabled: true, color: 'rgba(120, 195, 255, 0.78)', size: 36, x: 0, y: 0 };
const GLOW_BORDER_CREATE = 'rgba(200, 235, 255, 0.98)';
/** New branch-note entries (triangles): subtle create halo vs full project/branch create */
const GLOW_SHADOW_CREATE_SUBTLE = { enabled: true, color: 'rgba(110, 185, 255, 0.42)', size: 20, x: 0, y: 0 };
const GLOW_BORDER_CREATE_SUBTLE = 'rgba(190, 225, 255, 0.88)';
const FIT_ANIM = { duration: 520, easingFunction: 'easeInOutQuad' };
const CONTEXT_EDGE_GLOW = {
  color: 'rgba(255, 175, 198, 0.52)',
  highlight: 'rgba(255, 230, 240, 0.9)',
  hover: 'rgba(255, 205, 220, 0.68)',
};
const CONTEXT_EDGE_CREATE = {
  color: 'rgba(140, 200, 255, 0.55)',
  highlight: 'rgba(210, 235, 255, 0.92)',
  hover: 'rgba(170, 215, 255, 0.75)',
};

/**
 * Hold the load bar until vis has actually painted nodes.
 * @param {'stabilize'|'draw'} mode stabilize = cold load; draw = inject (positions already set)
 */
function waitUntilGraphPainted(network, { timeoutMs = 14000, onProgress, mode = 'stabilize' } = {}) {
  if (!network) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    let hardTid = null;

    const finish = () => {
      if (done) return;
      done = true;
      if (hardTid) clearTimeout(hardTid);
      try {
        network.off('stabilizationProgress', onStabProgress);
      } catch {
        /* ignore */
      }
      try {
        network.off('stabilizationIterationsDone', onStabDone);
      } catch {
        /* ignore */
      }
      try {
        network.off('afterDrawing', onDrawnOnce);
      } catch {
        /* ignore */
      }
      resolve();
    };

    const onStabProgress = (params) => {
      const total = Math.max(1, params?.total || 1);
      const iterations = Math.max(0, params?.iterations || 0);
      onProgress?.(Math.min(0.99, 0.88 + (iterations / total) * 0.11));
    };

    const onStabDone = () => {
      onProgress?.(0.995);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    };

    const onDrawnOnce = () => {
      onProgress?.(0.99);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    };

    hardTid = setTimeout(finish, timeoutMs);

    if (mode === 'draw') {
      try {
        network.once('afterDrawing', onDrawnOnce);
        network.redraw();
      } catch {
        finish();
      }
      return;
    }

    try {
      network.on('stabilizationProgress', onStabProgress);
      network.once('stabilizationIterationsDone', onStabDone);
    } catch {
      try {
        network.once('afterDrawing', onDrawnOnce);
        network.redraw();
      } catch {
        finish();
      }
    }
  });
}

const MOMENTARY_CREATE_GLOW_MS = 3200;

const NetworkView = forwardRef(function NetworkView(
  {
    onActivity,
    onMcpReference,
    onGraphSelect,
    onStats,
    onNodeList,
    onCompare,
    onLoadProgress,
    teamAttached = false,
    teamAuth = null,
    onTeamAttachError,
  },
  ref,
) {
  const containerRef = useRef(null);
  const api = useRef({ nodes: null, edges: null, network: null });
  const snap = useRef(new Map());
  const edgeSnap = useRef(new Map());
  /** Current org depth level: 'compact' | 'branches' (default) | 'full'. */
  const depthRef = useRef('branches');
  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;
  const onNodeListRef = useRef(onNodeList);
  onNodeListRef.current = onNodeList;
  const onCompareRef = useRef(onCompare);
  onCompareRef.current = onCompare;
  const onLoadProgressRef = useRef(onLoadProgress);
  onLoadProgressRef.current = onLoadProgress;
  const teamAuthRef = useRef(teamAuth);
  teamAuthRef.current = teamAuth;
  const onTeamAttachErrorRef = useRef(onTeamAttachError);
  onTeamAttachErrorRef.current = onTeamAttachError;
  /** Local GraphQL payload kept so Attach can inject without remount. */
  const localGraphRef = useRef({ projects: [], similarityData: [], branchEntryCap: null });
  const teamStyleRevertRef = useRef(new Map());
  const teamAttachedLiveRef = useRef(false);
  const teamAttachedPropRef = useRef(teamAttached);
  teamAttachedPropRef.current = teamAttached;
  /** Serial glow queue: rapid MCP reads run one-after-another instead of canceling each other. */
  const serialGlowQueue = useRef([]);
  const serialGlowBusy = useRef(false);
  const serialJobTimers = useRef([]);
  const pathTimers = useRef([]);
  const onMcpReferenceRef = useRef(onMcpReference);
  onMcpReferenceRef.current = onMcpReference;
  const onGraphSelectRef = useRef(onGraphSelect);
  onGraphSelectRef.current = onGraphSelect;

  const cite = useCallback((tool, nodeIds, extra = {}) => {
    const ids = (nodeIds || []).filter(Boolean);
    if (!ids.length) return;
    onMcpReferenceRef.current?.({
      t: Date.now(),
      tool: tool || 'mcp',
      nodeIds: [...new Set(ids)],
      ...extra,
    });
  }, []);

  const emit = useCallback(
    (line) => {
      if (onActivity) onActivity({ t: Date.now(), line });
    },
    [onActivity],
  );
  const emitRef = useRef(emit);
  emitRef.current = emit;

  const syncContextEdgeGlow = useCallback(() => {
    if (!getContextGlowEdges()) return;
    const { edges, network } = api.current;
    if (!edges) return;
    const glowing = new Set(snap.current.keys());
    const batch = [];

    edges.getIds().forEach((eid) => {
      const edge = edges.get(eid);
      if (!edge) return;

      const skip =
        edge._tier === 'similarity-chain'
        || (edge.width === 0 && edge.color?.color === 'transparent');
      if (skip) {
        const saved = edgeSnap.current.get(eid);
        if (saved) {
          batch.push({ id: eid, ...saved });
          edgeSnap.current.delete(eid);
        }
        return;
      }

      const fromG = glowing.has(edge.from);
      const toG = glowing.has(edge.to);
      const bothGlowing = fromG && toG && glowing.size > 0;
      const edgePalette = (() => {
        if (!bothGlowing) return null;
        const a = snap.current.get(edge.from)?.glowMode;
        const b = snap.current.get(edge.to)?.glowMode;
        if (a === 'create' || b === 'create') return CONTEXT_EDGE_CREATE;
        return CONTEXT_EDGE_GLOW;
      })();

      if (bothGlowing && edgePalette) {
        if (!edgeSnap.current.has(eid)) {
          edgeSnap.current.set(eid, {
            color: edge.color ? JSON.parse(JSON.stringify(edge.color)) : undefined,
            width: edge.width,
            hoverWidth: edge.hoverWidth,
            selectionWidth: edge.selectionWidth,
          });
        }
        const baseW = edgeSnap.current.get(eid)?.width ?? edge.width ?? 1;
        batch.push({
          id: eid,
          color: {
            color: edgePalette.color,
            highlight: edgePalette.highlight,
            hover: edgePalette.hover,
          },
          width: Math.max(Number(baseW) || 1, 2.5),
          hoverWidth: Math.max(edge.hoverWidth ?? 0, 1),
          selectionWidth: Math.max(edge.selectionWidth ?? 0, 1.2),
        });
      } else {
        const saved = edgeSnap.current.get(eid);
        if (saved) {
          batch.push({ id: eid, ...saved });
          edgeSnap.current.delete(eid);
        }
      }
    });

    if (batch.length) edges.update(batch);
    network?.redraw();
  }, []);

  const fitViewToGlowingNodes = useCallback(() => {
    if (!getContextGlowAutofit()) return;
    const { network, nodes } = api.current;
    if (!network || !nodes || snap.current.size === 0) return;
    const glowing = [...snap.current.keys()].filter((id) => nodes.get(id));
    if (!glowing.length) return;
    try {
      network.fit({
        nodes: glowing,
        animation: FIT_ANIM,
      });
      network.unselectAll();
    } catch {
      /* ignore */
    }
  }, []);

  const clearGlow = useCallback(() => {
    const { nodes, network } = api.current;
    if (!nodes) return;
    if (snap.current.size > 0) {
      const batch = [];
      for (const [id, s] of snap.current) {
        if (!nodes.get(id)) continue;
        const { glowMode: _g, ...restore } = s;
        batch.push({ id, ...restore });
      }
      if (batch.length) nodes.update(batch);
      snap.current.clear();
    }
    syncContextEdgeGlow();
    network?.redraw();
    if (getContextGlowAutofit()) {
      try {
        network?.fit({ animation: FIT_ANIM });
      } catch {
        /* ignore */
      }
    }
  }, [syncContextEdgeGlow]);

  const clearGlowForIds = useCallback(
    (ids) => {
      const { nodes, network } = api.current;
      if (!nodes || !ids?.length) return;
      const batch = [];
      for (const id of ids) {
        const s = snap.current.get(id);
        if (!s || !nodes.get(id)) continue;
        const { glowMode: _g, ...restore } = s;
        snap.current.delete(id);
        batch.push({ id, ...restore });
      }
      if (batch.length) nodes.update(batch);
      syncContextEdgeGlow();
      network?.redraw();
    },
    [syncContextEdgeGlow],
  );

  const ensureBranchSatellite = useCallback(
    (projectName, branchName) => {
      const bid = branchNodeId(projectName, branchName);
      const { nodes, edges, network } = api.current;
      if (!nodes || !edges || !projectName || !branchName || !bid) return false;
      if (nodes.get(bid)) return true;
      if (!nodes.get(projectName)) {
        emit(`branch satellite: unknown project "${projectName}"`);
        return false;
      }
      try {
        const { node, edge } = templateBranchSatellite(projectName, branchName);
        nodes.add(node);
        edges.add(edge);
        network?.redraw();
        emit(`+ branch node "${branchName}" · ${projectName}`);
        return true;
      } catch (e) {
        emit(`branch satellite: ${e.message}`);
        return false;
      }
    },
    [emit],
  );

  /** Cumulative context glow: `mode: 'create'` = cool blue (writes / new branch); `read` = warm pink. */
  const applyGlow = useCallback(
    (ids, options = {}) => {
      const mode = options.mode === 'create' ? 'create' : 'read';
      const { nodes, network } = api.current;
      if (!nodes || !ids?.length) return;
      const batch = [];
      for (const id of ids) {
        const n = nodes.get(id);
        if (!n) {
          emit(`glow: missing node "${id}" (compact view or typo)`);
          continue;
        }
        let entry = snap.current.get(id);
        if (entry) {
          if (mode === 'read') continue;
          if (mode === 'create' && entry.glowMode === 'create') continue;
          if (mode === 'create' && entry.glowMode === 'read') {
            entry = { ...entry, glowMode: 'create' };
            snap.current.set(id, entry);
          }
        } else {
          entry = {
            color: n.color ? JSON.parse(JSON.stringify(n.color)) : undefined,
            shadow: n.shadow === false ? false : n.shadow ? JSON.parse(JSON.stringify(n.shadow)) : undefined,
            borderWidth: n.borderWidth,
            glowMode: mode,
          };
          snap.current.set(id, entry);
        }
        const gm = snap.current.get(id)?.glowMode || mode;
        const subtle = options.subtle === true && gm === 'create';
        const shadow =
          gm === 'create'
            ? subtle
              ? GLOW_SHADOW_CREATE_SUBTLE
              : GLOW_SHADOW_CREATE
            : GLOW_SHADOW;
        const borderCol =
          gm === 'create' ? (subtle ? GLOW_BORDER_CREATE_SUBTLE : GLOW_BORDER_CREATE) : GLOW_BORDER;
        const borderW = gm === 'create' && subtle ? 2 : 3;
        const upd = { id, borderWidth: borderW, shadow };
        const baseColor = snap.current.get(id)?.color;
        if (baseColor) {
          const c = JSON.parse(JSON.stringify(baseColor));
          c.border = borderCol;
          if (c.highlight) c.highlight = { ...c.highlight, border: 'rgba(255,255,255,0.95)' };
          if (c.hover) c.hover = { ...c.hover, border: borderCol };
          upd.color = c;
        }
        batch.push(upd);
      }
      if (batch.length) nodes.update(batch);
      try {
        network?.unselectAll();
      } catch {
        /* ignore */
      }
      network?.redraw();
      syncContextEdgeGlow();
      const skipFit = options.skipFit === true;
      if (snap.current.size > 0 && !skipFit) fitViewToGlowingNodes();
    },
    [emit, fitViewToGlowingNodes, syncContextEdgeGlow],
  );

  /** Full create pulse on project / branch, then auto-restore after `MOMENTARY_CREATE_GLOW_MS`. */
  const pulseMomentaryCreateGlow = useCallback(
    (ids, glowOptions = {}) => {
      const list = (ids || []).filter(Boolean);
      if (!list.length) return;
      applyGlow(list, { mode: 'create', ...glowOptions });
      const fadeTid = setTimeout(() => clearGlowForIds(list), MOMENTARY_CREATE_GLOW_MS);
      pathTimers.current.push(fadeTid);
    },
    [applyGlow, clearGlowForIds],
  );

  /**
   * Org depth: hide/show satellite nodes by `_type` without remounting the network
   * (so accumulated glow + live write-nodes survive a depth switch).
   * compact = project hubs only · branches = + branch dots & note triangles · full = + tacit diamonds.
   *
   * A `hidden` node — and any edge touching it — still exerts spring/repulsion
   * force in vis (it's only hidden visually), so it reserves empty space around
   * each hub. We therefore also drop hidden nodes AND their edges out of the
   * simulation (`physics:false`) and re-settle, so the remaining visible nodes
   * collapse into tight clusters like the vanilla knowledge-explorer instead of
   * leaving gaps where tacit/branch nodes would be.
   */
  const applyDepth = useCallback(
    (level, { fit = true } = {}) => {
      const lvl = level === 'compact' || level === 'branches' ? level : 'full';
      depthRef.current = lvl;
      const { nodes, edges, network } = api.current;
      if (!nodes) return;
      const showBranch = lvl === 'branches' || lvl === 'full';
      const showKnowledge = lvl === 'full';

      const hiddenIds = new Set();
      const nodeBatch = [];
      nodes.forEach((n) => {
        let hidden = false;
        if (n._type === 'branch' || n._type === 'branchEntry') hidden = !showBranch;
        else if (n._type === 'knowledge') hidden = !showKnowledge;
        if (hidden) hiddenIds.add(n.id);
        const wantPhysics = !hidden;
        const curPhysics = n.physics !== false;
        if (!!n.hidden !== hidden || curPhysics !== wantPhysics) {
          nodeBatch.push({ id: n.id, hidden, physics: wantPhysics });
        }
      });
      if (nodeBatch.length) nodes.update(nodeBatch);

      if (edges) {
        const edgeBatch = [];
        edges.forEach((e) => {
          const touchHidden = hiddenIds.has(e.from) || hiddenIds.has(e.to);
          const wantPhysics = !touchHidden;
          const wantHidden = touchHidden;
          const curPhysics = e.physics !== false;
          if (curPhysics !== wantPhysics || !!e.hidden !== wantHidden) {
            edgeBatch.push({ id: e.id, physics: wantPhysics, hidden: wantHidden });
          }
        });
        if (edgeBatch.length) edges.update(edgeBatch);
      }

      emit(`depth: ${lvl} (${nodeBatch.length} node(s) toggled)`);

      const doFit = () => {
        if (!fit) return;
        try {
          network?.fit({ animation: FIT_ANIM });
        } catch {
          /* ignore */
        }
      };
      try {
        if (network) {
          network.once('stabilizationIterationsDone', doFit);
          network.stabilize(200);
        }
      } catch {
        doFit();
      }
    },
    [emit],
  );

  const pumpSerialGlowQueue = useCallback(() => {
    if (serialGlowBusy.current) return;
    const job = serialGlowQueue.current.shift();
    if (!job) return;
    serialGlowBusy.current = true;
    serialJobTimers.current.forEach(clearTimeout);
    serialJobTimers.current = [];

    /** Clear runs in-queue so it never races ahead of pending setTimeout glows (fast tool chain). */
    if (job.kind === 'clear') {
      clearGlow();
      emit(`context glow cleared (${job.source || 'queued'})`);
      serialGlowBusy.current = false;
      pumpSerialGlowQueue();
      return;
    }

    const { steps, tool } = job;
    if (!steps?.length) {
      serialGlowBusy.current = false;
      pumpSerialGlowQueue();
      return;
    }
    let maxEnd = 0;
    steps.forEach((step, i) => {
      const at = (step.delayMs ?? 0) + i * 30;
      maxEnd = Math.max(maxEnd, at);
      const tid = setTimeout(() => {
        const mode = step.glowMode === 'create' ? 'create' : 'read';
        applyGlow(step.ids, {
          mode,
          subtle: step.subtle === true,
          skipFit: step.skipFit === true,
        });
        if (mode === 'create') {
          const fadeTid = setTimeout(() => clearGlowForIds(step.ids), MOMENTARY_CREATE_GLOW_MS);
          pathTimers.current.push(fadeTid);
        }
        const tag = tool ? ` · ${tool}` : '';
        emit(` glow: [${step.ids.join(', ')}] (${mode})${tag}`);
      }, at);
      serialJobTimers.current.push(tid);
    });
    const GAP_MS = 300;
    const doneId = setTimeout(() => {
      serialJobTimers.current.forEach(clearTimeout);
      serialJobTimers.current = [];
      serialGlowBusy.current = false;
      pumpSerialGlowQueue();
    }, maxEnd + GAP_MS);
    serialJobTimers.current.push(doneId);
  }, [applyGlow, emit, clearGlow, clearGlowForIds]);

  const enqueueSerialGlow = useCallback(
    (steps, meta = {}) => {
      if (!steps?.length) return;
      const normalized = steps
        .filter((s) => s.ids?.length)
        .map((s) => ({
          ids: [...s.ids],
          delayMs: s.delayMs ?? 0,
          glowMode: s.glowMode === 'create' ? 'create' : 'read',
          subtle: s.subtle === true,
          skipFit: s.skipFit === true,
        }));
      if (!normalized.length) return;
      const ahead = serialGlowQueue.current.length + (serialGlowBusy.current ? 1 : 0);
      serialGlowQueue.current.push({
        kind: 'glow',
        steps: normalized,
        tool: meta.tool || '',
      });
      if (ahead > 0) {
        emit(` glow queue: ${ahead} call(s) before this one`);
      }
      pumpSerialGlowQueue();
    },
    [emit, pumpSerialGlowQueue],
  );

  const enqueueClearContextGlow = useCallback(
    (source = 'bridge') => {
      const ahead = serialGlowQueue.current.length + (serialGlowBusy.current ? 1 : 0);
      serialGlowQueue.current.push({ kind: 'clear', source });
      if (ahead > 0) {
        emit(` clear queued: ${ahead} glow job(s) still running`);
      }
      pumpSerialGlowQueue();
    },
    [emit, pumpSerialGlowQueue],
  );

  const playThinkingPath = useCallback(
    (pathSteps) => {
      pathTimers.current.forEach(clearTimeout);
      pathTimers.current = [];
      if (!pathSteps?.length) return;
      pathSteps.forEach((step, i) => {
        const ids = (step.ids || []).filter(Boolean);
        if (!ids.length) return;
        const tid = setTimeout(() => {
          const mode = step.glowMode === 'create' ? 'create' : 'read';
          applyGlow(ids, {
            mode,
            subtle: step.subtle === true,
            skipFit: step.skipFit === true,
          });
          if (mode === 'create') {
            const fadeTid = setTimeout(() => clearGlowForIds(ids), MOMENTARY_CREATE_GLOW_MS);
            pathTimers.current.push(fadeTid);
          }
          if (i === pathSteps.length - 1) {
            emit(`replay steps: ${pathSteps.length} glow step(s) done`);
          }
        }, (step.delayMs ?? 0) + i * 30);
        pathTimers.current.push(tid);
      });
    },
    [applyGlow, clearGlowForIds, emit],
  );

  const addWritePulse = useCallback(
    (projectName, tool) => {
      const { nodes, edges, network } = api.current;
      if (!nodes || !edges || !projectName || !nodes.get(projectName)) {
        emit(`write node: unknown project "${projectName}"`);
        return;
      }
      const { node, edge } = makeWriteEventNode(projectName, tool);
      try {
        nodes.add(node);
        edges.add(edge);
        setTimeout(() => {
          try {
            network?.focus(node.id, { scale: 1.15, animation: { duration: 420, easingFunction: 'easeInOutQuad' } });
          } catch {
            /* ignore */
          }
        }, 50);
        emit(`+ node "${node.label}" → ${projectName}`);
        network?.redraw();
      } catch (e) {
        emit(`write node error: ${e.message}`);
      }
    },
    [emit],
  );

  const addBranchNotePulse = useCallback(
    (projectName, branchName, messagePreview) => {
      const { nodes, edges, network } = api.current;
      const bid = branchNodeId(projectName, branchName);
      if (!nodes || !edges || !bid || !nodes.get(projectName)) return null;
      if (!ensureBranchSatellite(projectName, branchName)) {
        emit(`branch note: could not ensure branch node ${bid}`);
        return null;
      }
      try {
        const { node, edge } = makeBranchNoteEntryNode(bid, messagePreview, branchName);
        nodes.add(node);
        edges.add(edge);
        pulseMomentaryCreateGlow([node.id], { subtle: true, skipFit: true });
        setTimeout(() => {
          try {
            /** Keep camera on the branch dot — focusing the tiny triangle jerks the view and loses context. */
            network?.focus(bid, { scale: 1.18, animation: { duration: 450, easingFunction: 'easeInOutQuad' } });
          } catch {
            /* ignore */
          }
        }, 60);
        emit(`+ note on branch "${branchName}": ${String(node.label).slice(0, 48)}`);
        network?.redraw();
        return { noteNodeId: node.id };
      } catch (e) {
        emit(`branch note error: ${e.message}`);
        return null;
      }
    },
    [emit, ensureBranchSatellite, pulseMomentaryCreateGlow],
  );

  const addTacitCreatePulse = useCallback(
    (projectName, titlePreview) => {
      const { nodes, edges, network } = api.current;
      if (!nodes || !edges || !projectName || !nodes.get(projectName)) {
        emit(`tacit create: unknown project "${projectName}"`);
        return null;
      }
      try {
        const { node, edge } = makeTacitCreatePulseNode(projectName, titlePreview);
        nodes.add(node);
        edges.add(edge);
        pulseMomentaryCreateGlow([node.id], { subtle: true, skipFit: true });
        setTimeout(() => {
          try {
            network?.focus(projectName, {
              scale: 1.12,
              animation: { duration: 480, easingFunction: 'easeInOutQuad' },
            });
          } catch {
            /* ignore */
          }
        }, 60);
        emit(`+ tacit diamond "${node.label}" → ${projectName}`);
        network?.redraw();
        return { nodeId: node.id };
      } catch (e) {
        emit(`tacit create error: ${e.message}`);
        return null;
      }
    },
    [emit, pulseMomentaryCreateGlow],
  );

  useImperativeHandle(
    ref,
    () => ({
      glowRefs(nodeIds) {
        const ids = (nodeIds || []).filter(Boolean);
        if (!ids.length) return;
        applyGlow(ids);
      },
      playThinkingPath,
      clearContextGlow() {
        enqueueClearContextGlow('ui');
      },
      clearSelection() {
        const { network } = api.current;
        try {
          network?.unselectAll();
        } catch {
          /* ignore */
        }
        onGraphSelectRef.current?.(null);
      },
      setDepth(level) {
        applyDepth(level);
      },
      /** Re-run physics so the current (visible) graph re-collapses into tight clusters, then frame it. */
      resettle() {
        const { network } = api.current;
        if (!network) return;
        try {
          network.once('stabilizationIterationsDone', () => {
            try {
              network.fit({ animation: FIT_ANIM });
            } catch {
              /* ignore */
            }
          });
          network.stabilize(250);
          emit('settle: re-running physics');
        } catch {
          /* ignore */
        }
      },
      /** Search / dropdown jump: reveal (if hidden), center camera, and warm-glow the node. */
      focusNodeId(id) {
        const { nodes, network } = api.current;
        if (!nodes || !id) return;
        const n = nodes.get(id);
        if (!n) {
          emit(`focus: no node "${id}"`);
          return;
        }
        if (n.hidden) nodes.update({ id, hidden: false });
        try {
          network?.focus(id, { scale: 1.25, animation: FIT_ANIM });
          network?.selectNodes([id]);
        } catch {
          /* ignore */
        }
        onGraphSelectRef.current?.(n);
        applyGlow([id], { skipFit: true });
      },
    }),
    [applyGlow, playThinkingPath, enqueueClearContextGlow, applyDepth, emit],
  );

  const handleBridgeMessage = useCallback(
    (raw) => {
      const parsed = parseDemoPayload(raw);
      if (!parsed) return;

      if (parsed.kind === 'legacy') {
        const d = parsed.data;
        if (d.type === 'clearGlow' || d.type === 'clear_glow') {
          enqueueClearContextGlow('bridge');
          return;
        }
        if (d.type === 'fit') api.current.network?.fit({ animation: { duration: 500 } });
        else if (d.type === 'select' && d.ids) {
          cite('bridge.select', d.ids, { pathSteps: [{ ids: d.ids, delayMs: 0 }] });
          enqueueSerialGlow([{ ids: d.ids, delayMs: 0 }], { tool: 'bridge.select' });
        } else if (d.type === 'focus' && d.id) {
          cite('bridge.focus', [d.id], { pathSteps: [{ ids: [d.id], delayMs: 0 }] });
          enqueueSerialGlow([{ ids: [d.id], delayMs: 0 }], { tool: 'bridge.focus' });
        }
        emit(`legacy ${d.type}`);
        return;
      }

      const m = parsed.data;
      const tool = (m.tool || '').toLowerCase().replace(/-/g, '_');
      if (tool === 'clear_context_glow' || tool === 'clear_explorer_glow') {
        enqueueClearContextGlow('mcp');
        return;
      }

      if (isWriteTool(m.tool || '') && m.projectName && tool.includes('update_branch_note') && m.branchName) {
        const pulse = addBranchNotePulse(m.projectName, m.branchName, m.message || '');
        if (pulse?.noteNodeId) {
          const refIds = [...new Set([...collectReferencedNodeIds(m), pulse.noteNodeId])];
          const pathSteps = annotateGlowSteps(m, [
            { ids: [pulse.noteNodeId], delayMs: 0, subtle: true, skipFit: true },
          ]);
          cite(m.tool || 'mcp', refIds, {
            message: typeof m.message === 'string' ? m.message.slice(0, 160) : undefined,
            title: typeof m.title === 'string' ? m.title.slice(0, 120) : undefined,
            topic: typeof m.topic === 'string' ? m.topic.slice(0, 200) : undefined,
            pathSteps,
          });
          emit('mcp update_branch_note (branch-entry triangle · subtle blue · auto-fade)');
          return;
        }
      }

      /** Context file write: blue pulse on the project hub only — no ephemeral star (stars reserved for other write tools). */
      if (isWriteTool(m.tool || '') && m.projectName && tool.includes('update_context_file')) {
        const pn = m.projectName;
        if (!api.current.nodes?.get(pn)) {
          emit(`update_context_file: unknown project "${pn}"`);
          return;
        }
        const refIds = collectReferencedNodeIds(m);
        const pathSteps = annotateGlowSteps(m, [{ ids: [pn], delayMs: 0 }]);
        cite(m.tool || 'mcp', refIds, {
          message: typeof m.message === 'string' ? m.message.slice(0, 160) : undefined,
          title: typeof m.title === 'string' ? m.title.slice(0, 120) : undefined,
          topic: typeof m.topic === 'string' ? m.topic.slice(0, 200) : undefined,
          pathSteps,
        });
        pulseMomentaryCreateGlow([pn]);
        emit('mcp update_context_file (project hub · blue create glow · no star)');
        return;
      }

      /** Tacit create: real diamond satellite (same look as GraphQL tacit nodes), subtle blue on diamond, camera focuses project hub — no gold star. */
      if (isWriteTool(m.tool || '') && m.projectName && tool.includes('create_tacit')) {
        const pn = m.projectName;
        if (!api.current.nodes?.get(pn)) {
          emit(`create_tacit_knowledge: unknown project "${pn}"`);
          return;
        }
        let titlePreview = typeof m.title === 'string' ? m.title.trim() : '';
        if (!titlePreview) {
          let a = m.arguments;
          if (typeof a === 'string') {
            try {
              a = JSON.parse(a);
            } catch {
              a = null;
            }
          }
          if (a && typeof a === 'object' && !Array.isArray(a) && typeof a.title === 'string') {
            titlePreview = a.title.trim();
          }
        }
        const pulse = addTacitCreatePulse(pn, titlePreview || 'New tacit');
        if (pulse?.nodeId) {
          const refIds = [...new Set([pn, pulse.nodeId])];
          const pathSteps = annotateGlowSteps(m, [
            { ids: [pulse.nodeId], delayMs: 0, subtle: true, skipFit: true },
          ]);
          cite(m.tool || 'mcp', refIds, {
            message: typeof m.message === 'string' ? m.message.slice(0, 160) : undefined,
            title: typeof m.title === 'string' ? m.title.slice(0, 120) : undefined,
            topic: typeof m.topic === 'string' ? m.topic.slice(0, 200) : undefined,
            pathSteps,
          });
          emit('mcp create_tacit_knowledge (tacit diamond · subtle blue · focus project)');
          return;
        }
        return;
      }

      /**
       * Branch-note reads: glow branch heads + surfaced triangles (`::e::` + `live::note`).
       * Heads from payload or all heads in graph; expand via `collectBranchReadSurfaceNodeIds`.
       * `read_project_context` stays project-only (no branch glow); see mcpToGlowSteps.
       */
      const isReadBranch =
        tool === 'read_branch_notes'
        || tool === 'read_branch_note'
        || tool === 'read_branch_context';
      let readBranchGlowIds = null;
      let readBranchHeadIds = [];
      let readTacitGlowIds = null;
      if (isReadBranch && m.projectName && api.current.nodes) {
        const explicit = resolveBranchNodeIds(m);
        readBranchHeadIds = explicit.length
          ? explicit
          : collectBranchNodeIdsForProject(api.current.nodes, m.projectName);
        if (readBranchHeadIds.length) {
          readBranchGlowIds = collectBranchReadSurfaceNodeIds(
            api.current.nodes,
            api.current.edges,
            readBranchHeadIds,
          );
          const extra = readBranchGlowIds.length - readBranchHeadIds.length;
          const headSet = new Set(readBranchHeadIds);
          const headsInGlow = readBranchGlowIds.filter((id) => headSet.has(id)).length;
          const surfaces = readBranchGlowIds.length - headsInGlow;
          emit(
            `branch read: ${readBranchGlowIds.length} glowing node(s) — ${headsInGlow} branch head(s), ${surfaces} surface (::e:: or live note)`,
          );
          if (extra <= 0) {
            emit(
              'branch read: no ::e:: triangles in graph — entry nodes off by default; ?branchEntries=5 or all to show. GraphQL must return branch.entries.',
            );
          }
        }
      }

      const isReadTacit = tool === 'read_tacit_knowledge';
      /** Diamonds only (for counts); combined with project in glow steps below. */
      let readTacitDiamondIds = null;
      if (isReadTacit && m.projectName && api.current.nodes) {
        readTacitDiamondIds = collectTacitReadNodeIds(api.current.nodes, m.projectName, m);
        readTacitGlowIds = readTacitDiamondIds.length
          ? tacitReadGlowIdsWithProject(m.projectName, readTacitDiamondIds, api.current.nodes)
          : [];
        if (readTacitDiamondIds.length) {
          emit(
            `tacit read: project hub + ${readTacitDiamondIds.length} diamond(s) — matched documentName/searchTerm (nested arguments JSON string supported)`,
          );
        }
      }

      let refIds = collectReferencedNodeIds(m);
      let pathSteps = pathStepsForCitation(m);
      if (readBranchGlowIds?.length) {
        refIds = [...new Set([...refIds, ...readBranchGlowIds])];
        pathSteps = annotateGlowSteps(m, [{ ids: readBranchGlowIds, delayMs: 0 }]);
      } else if (readTacitGlowIds?.length) {
        refIds = [...new Set([...refIds, ...readTacitGlowIds])];
        pathSteps = annotateGlowSteps(m, [{ ids: readTacitGlowIds, delayMs: 0 }]);
      }

      cite(m.tool || 'mcp', refIds, {
        message: typeof m.message === 'string' ? m.message.slice(0, 160) : undefined,
        title: typeof m.title === 'string' ? m.title.slice(0, 120) : undefined,
        topic: typeof m.topic === 'string' ? m.topic.slice(0, 200) : undefined,
        pathSteps,
      });

      if (isWriteTool(m.tool || '') && m.projectName) {
        if (tool.includes('update_branch_note') && m.branchName) {
          addWritePulse(m.projectName, m.tool || 'write');
          setTimeout(() => pulseMomentaryCreateGlow([m.projectName]), 200);
          emit('mcp update_branch_note fallback (write pulse + momentary project glow)');
          return;
        }
        addWritePulse(m.projectName, m.tool || 'write');
        setTimeout(() => pulseMomentaryCreateGlow([m.projectName]), 200);
        emit(`mcp ${m.tool} (write pulse + momentary project glow)`);
        return;
      }

      if (tool === 'branch_created' || tool === 'create_branch') {
        if (m.projectName && m.branchName) ensureBranchSatellite(m.projectName, m.branchName);
      }

      let steps = annotateGlowSteps(m, mcpToGlowSteps(m));
      if (readBranchGlowIds?.length) {
        steps = annotateGlowSteps(m, [{ ids: readBranchGlowIds, delayMs: 0 }]);
      } else if (readTacitGlowIds?.length) {
        steps = annotateGlowSteps(m, [{ ids: readTacitGlowIds, delayMs: 0 }]);
      }
      if (!steps.length) {
        emit(`mcp ${tool || '?'} — no glow mapping`);
        return;
      }

      emit(
        readBranchGlowIds?.length
          ? `mcp ${tool} → branch read glow · ${readBranchGlowIds.length} surface node(s) (heads + entries)`
          : readTacitGlowIds?.length
            ? `mcp ${tool} → tacit read glow · ${readTacitDiamondIds?.length ?? readTacitGlowIds.length} diamond(s) + project hub`
            : `mcp ${tool} → ${steps.length} step(s)`,
      );
      enqueueSerialGlow(steps, { tool: m.tool || tool });
    },
    [
      addWritePulse,
      addBranchNotePulse,
      addTacitCreatePulse,
      ensureBranchSatellite,
      emit,
      cite,
      enqueueSerialGlow,
      enqueueClearContextGlow,
      pulseMomentaryCreateGlow,
    ],
  );

  const publishGraphMeta = useCallback(() => {
    const { nodes, edges } = api.current;
    if (!nodes) return;
    const all = nodes.get();
    const projects = all.filter((n) => n._type === 'project').length;
    const branches = all.filter((n) => n._type === 'branch').length;
    const knowledge = all.filter((n) => n._type === 'knowledge').length;
    const connections = edges ? edges.get().filter((e) => e._tier === 'project').length : 0;
    onStatsRef.current?.({
      projects,
      branches,
      knowledge,
      connections,
      lastActive: '—',
      activeThisWeek: 0,
    });
    const typeRank = { project: 0, branch: 1, branchEntry: 2, knowledge: 3 };
    const nodeList = all
      .filter((n) => n._type === 'project' || n._type === 'branch' || n._type === 'knowledge')
      .map((n) => ({
        id: n.id,
        label: n._tkTitle || n.label || n.id,
        type: n._type,
        origin: n._origin || 'local',
      }))
      .sort(
        (a, b) =>
          (typeRank[a.type] ?? 9) - (typeRank[b.type] ?? 9) ||
          String(a.label).localeCompare(String(b.label)),
      );
    onNodeListRef.current?.(nodeList);
  }, []);

  const reportLoad = useCallback((partial) => {
    onLoadProgressRef.current?.(partial);
  }, []);

  const detachTeamNodes = useCallback(() => {
    const { nodes, edges, network } = api.current;
    if (!nodes || !edges) return;
    reportLoad({ active: true, progress: 0.4, label: 'Detaching team nodes…' });
    const removeNodeIds = [];
    nodes.forEach((n) => {
      if (n._teamInjected) removeNodeIds.push(n.id);
    });
    const removeEdgeIds = [];
    edges.forEach((e) => {
      if (e._teamInjected) removeEdgeIds.push(e.id);
    });
    if (removeEdgeIds.length) edges.remove(removeEdgeIds);
    if (removeNodeIds.length) nodes.remove(removeNodeIds);

    const revertBatch = [];
    for (const [id, snapStyle] of teamStyleRevertRef.current.entries()) {
      if (!nodes.get(id)) continue;
      revertBatch.push({
        id,
        borderWidth: snapStyle.borderWidth,
        color: snapStyle.color,
        _origin: snapStyle._origin || 'local',
        _teamMarkedBoth: undefined,
      });
    }
    teamStyleRevertRef.current.clear();
    if (revertBatch.length) nodes.update(revertBatch);

    teamAttachedLiveRef.current = false;
    onCompareRef.current?.(null);
    publishGraphMeta();
    emit(
      `team: detached — removed ${removeNodeIds.length} node(s), ${removeEdgeIds.length} edge(s); local graph kept`,
    );
    reportLoad({ active: true, progress: 1, label: 'Local only' });
    setTimeout(() => reportLoad({ active: false }), 200);
    try {
      network?.redraw();
    } catch {
      /* ignore */
    }
  }, [emit, publishGraphMeta, reportLoad]);

  const attachTeamNodes = useCallback(async () => {
    const { nodes, edges, network } = api.current;
    if (!nodes || !edges || !network) {
      emit('team: graph not ready yet');
      return;
    }
    if (teamAttachedLiveRef.current) return;

    const auth = teamAuthRef.current;
    emit(
      auth?.token
        ? `team: fetching mock team API (Authorization: Bearer ${String(auth.token).slice(0, 24)}… · company=${auth.companyId} · team=${auth.teamId})…`
        : 'team: fetching mock team API (unauthenticated)…',
    );
    reportLoad({ active: true, progress: 0.08, label: 'Fetching team memory…' });
    try {
      const fixture = await fetchTeamMockApi({ delayMs: 320, auth });
      /** Use live api refs — do not remount or replace DataSets. */
      const liveNodes = api.current.nodes;
      const liveEdges = api.current.edges;
      const liveNetwork = api.current.network;
      if (!liveNodes || !liveEdges || !liveNetwork) {
        reportLoad({ active: false });
        return;
      }
      if (teamAttachedLiveRef.current) {
        reportLoad({ active: false });
        return;
      }

      reportLoad({ active: true, progress: 0.28, label: 'Merging team graph…' });
      const existingIds = new Set(liveNodes.getIds());
      const { projects, branchEntryCap } = localGraphRef.current;
      const injection = buildTeamInjection(projects, existingIds, fixture, { branchEntryCap });

      for (const upd of injection.nodeUpdates || []) {
        const cur = liveNodes.get(upd.id);
        if (!cur) continue;
        if (!teamStyleRevertRef.current.has(upd.id)) {
          teamStyleRevertRef.current.set(upd.id, {
            borderWidth: cur.borderWidth,
            color: cur.color ? JSON.parse(JSON.stringify(cur.color)) : undefined,
            _origin: cur._origin || 'local',
          });
        }
        const nextColor = cur.color ? JSON.parse(JSON.stringify(cur.color)) : {};
        nextColor.border = upd.color?.border || nextColor.border;
        if (nextColor.highlight) nextColor.highlight = { ...nextColor.highlight, border: nextColor.border };
        if (nextColor.hover) nextColor.hover = { ...nextColor.hover, border: nextColor.border };
        liveNodes.update({
          id: upd.id,
          borderWidth: upd.borderWidth,
          color: nextColor,
          _origin: 'both',
          _teamMarkedBoth: true,
        });
      }

      /** Seed positions next to parents so we never need stabilize/fit (those feel like a page refresh). */
      let positions = {};
      try {
        positions = liveNetwork.getPositions() || {};
      } catch {
        positions = {};
      }
      const parentOf = new Map();
      for (const e of injection.edgesToAdd || []) {
        if (!parentOf.has(e.to)) parentOf.set(e.to, e.from);
      }
      const existingPosList = Object.values(positions);
      const anchor = existingPosList[0] || { x: 0, y: 0 };

      const positioned = (injection.nodesToAdd || []).map((n, i) => {
        const parentId = parentOf.get(n.id);
        const parentPos = parentId ? positions[parentId] : null;
        if (parentPos) {
          return {
            ...n,
            x: parentPos.x + (Math.random() - 0.5) * 140,
            y: parentPos.y + 40 + (Math.random() - 0.5) * 100,
          };
        }
        if (n._type === 'project') {
          return {
            ...n,
            x: anchor.x + 380 + (i % 5) * 90,
            y: anchor.y + Math.floor(i / 5) * 120 + (Math.random() - 0.5) * 40,
          };
        }
        return {
          ...n,
          x: anchor.x + 200 + (Math.random() - 0.5) * 80,
          y: anchor.y + (Math.random() - 0.5) * 80,
        };
      });

      /** Chunk inject so the progress bar tracks nodes loading in. */
      const total = positioned.length;
      const chunkSize = Math.max(4, Math.ceil(total / 12) || 1);
      for (let i = 0; i < positioned.length; i += chunkSize) {
        const chunk = positioned.slice(i, i + chunkSize);
        liveNodes.add(chunk);
        const done = Math.min(i + chunk.length, total);
        const t = total === 0 ? 1 : done / total;
        reportLoad({
          active: true,
          progress: 0.35 + t * 0.55,
          label: total ? `Loading team nodes… ${done}/${total}` : 'Linking team edges…',
        });
        if (i + chunkSize < positioned.length) {
          await new Promise((r) => setTimeout(r, 28));
        }
      }
      if (injection.edgesToAdd?.length) {
        reportLoad({ active: true, progress: 0.94, label: 'Linking team edges…' });
        liveEdges.add(injection.edgesToAdd);
      }

      teamAttachedLiveRef.current = true;
      onCompareRef.current?.(injection.compare);
      publishGraphMeta();

      const added = positioned.length;
      const onlineProjects = (fixture.projects || []).length;
      if (added === 0) {
        emit(
          `team: attach OK but 0 new nodes (fixture projects=${onlineProjects}, team=${auth?.teamId || '—'}) — local already had those branches; try Full depth or Detach→Sign out→Sign in`,
        );
      } else {
        emit(
          `team: injected ${added} node(s) · ${injection.edgesToAdd?.length || 0} edge(s) (mock API · team=${auth?.teamId || '—'} · fixtureProjects=${onlineProjects}) — layout preserved`,
        );
      }

      /** Teammate branches are hidden in Compact — bump to Full so Attach is visible. */
      if (depthRef.current === 'compact' && added > 0) {
        applyDepth('full', { fit: false });
        emit('team: switched depth Compact → Full so new branches are visible');
      } else if (depthRef.current !== 'full') {
        applyDepth(depthRef.current, { fit: false });
      }

      reportLoad({ active: true, progress: 0.96, label: 'Painting team nodes…' });
      try {
        liveNetwork.redraw();
      } catch {
        /* ignore */
      }
      await waitUntilGraphPainted(liveNetwork, {
        mode: 'draw',
        timeoutMs: 4000,
        onProgress: (p) => reportLoad({ active: true, progress: Math.max(0.96, p), label: 'Painting team nodes…' }),
      });

      reportLoad({ active: true, progress: 1, label: added ? 'Team attached' : 'Team attached (no new nodes)' });
      setTimeout(() => reportLoad({ active: false }), 280);

      /** Gentle settle only — no fit(), no full stabilize (avoids camera jump / “refresh”). */
      try {
        liveNetwork.startSimulation();
        setTimeout(() => {
          try {
            liveNetwork.stopSimulation();
          } catch {
            /* ignore */
          }
        }, 900);
        liveNetwork.redraw();
      } catch {
        try {
          liveNetwork.redraw();
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      emit(`team: attach failed — ${e.message}`);
      reportLoad({ active: false });
      onTeamAttachErrorRef.current?.(e);
    }
  }, [emit, publishGraphMeta, applyDepth, reportLoad]);

  const applyDepthRef = useRef(applyDepth);
  applyDepthRef.current = applyDepth;

  const attachTeamNodesRef = useRef(attachTeamNodes);
  attachTeamNodesRef.current = attachTeamNodes;
  const detachTeamNodesRef = useRef(detachTeamNodes);
  detachTeamNodesRef.current = detachTeamNodes;

  /** Cold load once — never re-run on Attach (that destroyed the graph and felt like a page refresh). */
  useEffect(() => {
    let cancelled = false;
    const emitLine = (line) => emitRef.current?.(line);
    const load = (partial) => onLoadProgressRef.current?.(partial);
    (async () => {
      try {
        load({ active: true, progress: 0.06, label: 'Connecting to GraphQL hub…' });
        const branchEntryCap = getBranchEntryCap();
        const filterNames = getProjectNameFilter();
        const { projects: rawProjects, similarityData: rawSim } = await loadExplorerGraphData(
          branchEntryCap,
          filterNames,
        );
        if (cancelled || !containerRef.current) return;
        load({ active: true, progress: 0.42, label: 'Building local graph…' });
        let projects = rawProjects || [];
        let similarityData = rawSim || [];
        if (filterNames?.length) {
          if (projects.length) {
            const allowed = new Set(projects.map((p) => p.name));
            similarityData = similarityData.filter(
              (s) => allowed.has(s.projectA) && allowed.has(s.projectB),
            );
            emitLine(`graph: ?project= ${filterNames.join(', ')} → ${projects.length} project(s)`);
          } else {
            emitLine(`graph: ?project= ${filterNames.join(', ')} — no match from hub`);
          }
        }

        localGraphRef.current = { projects, similarityData, branchEntryCap };
        onCompareRef.current?.(null);
        teamAttachedLiveRef.current = false;
        teamStyleRevertRef.current.clear();

        const { nodes, edges } = buildProjectGraph(projects, similarityData, { branchEntryCap });
        load({
          active: true,
          progress: 0.72,
          label: `Loading ${nodes.length} nodes…`,
        });
        const nodesData = new DataSet(nodes);
        const edgesData = new DataSet(edges);
        api.current.nodes = nodesData;
        api.current.edges = edgesData;
        const simCount = nodes.filter((n) => n.physics !== false).length;
        const leafCount = nodes.length - simCount;
        const network = new Network(
          containerRef.current,
          { nodes: nodesData, edges: edgesData },
          netOptionsForSize(simCount),
        );
        api.current.network = network;
        network.on('select', (p) => {
          const id = p.nodes?.[0] ?? null;
          if (!id) {
            onGraphSelectRef.current?.(null);
            return;
          }
          const raw = nodesData.get(id);
          onGraphSelectRef.current?.(raw || { id, _type: 'unknown' });
        });
        network.on('deselectNode', () => {
          onGraphSelectRef.current?.(null);
        });
        /** Start listening before other setup so we don't miss stabilization events. */
        const painted = waitUntilGraphPainted(network, {
          mode: 'stabilize',
          onProgress: (p) => {
            if (!cancelled) load({ active: true, progress: p, label: 'Painting nodes…' });
          },
        });
        load({ active: true, progress: 0.9, label: 'Painting nodes…' });
        painted.then(() => {
          if (cancelled) return;
          const pinned = pinLeafSatellitesAroundParents(network, nodesData);
          if (pinned) emitLine(`layout: pinned ${pinned} leaf node(s) around parents (physics off)`);
        });
        let bfsDispose = null;
        const wantBfs = getAmbientBfs() && nodes.length < AMBIENT_BFS_AUTO_OFF_NODES;
        if (wantBfs) {
          bfsDispose = attachAmbientBfsWavefront(network, nodesData, edgesData, {
            isPaused: () =>
              snap.current.size > 0
              || serialGlowBusy.current
              || serialGlowQueue.current.length > 0,
          });
          emitLine('ambient BFS wavefront on (?ambientBfs=0 to disable)');
        } else if (getAmbientBfs() && nodes.length >= AMBIENT_BFS_AUTO_OFF_NODES) {
          emitLine(
            `ambient BFS skipped — ${nodes.length} nodes (≥${AMBIENT_BFS_AUTO_OFF_NODES}); use Compact/Branches or ?ambientBfs=0`,
          );
        }
        api.current._bfsDispose = bfsDispose;
        const branchCount = projects.reduce((n, p) => n + (p.branches?.length || 0), 0);
        emitLine(
          `graph: ${nodes.length} vis (${simCount} physics · ${leafCount} pinned leaves) · ${branchCount} Cortex branch file(s) from hub — not every git branch; missing ~/.cursor-cortex/branch_notes/<project>/<name>.md means no dot. branchEntries=${branchEntryCap == null ? 'all' : branchEntryCap || 'off'}`,
        );

        const totalBranches = projects.reduce(
          (n, p) => n + (p.stats?.totalBranches ?? p.branches?.length ?? 0),
          0,
        );
        const totalKnowledge = projects.reduce((n, p) => n + (p.tacitKnowledge?.length || 0), 0);
        const totalConnections = edges.filter((e) => e._tier === 'project').length;
        const parseTs = (str) => {
          if (!str) return 0;
          const s = String(str).trim();
          if (s.includes('Z') || s.includes('+')) return new Date(s).getTime() || 0;
          const d = new Date(`${s.replace(' ', 'T')}Z`);
          return Number.isNaN(d.getTime()) ? 0 : d.getTime();
        };
        const projDates = projects.map((p) => {
          let latest = 0;
          (p.branches || []).forEach((b) =>
            (b.entries || []).forEach((e) => {
              const d = parseTs(e.timestamp);
              if (d > latest) latest = d;
            }),
          );
          (p.tacitKnowledge || []).forEach((tk) => {
            const d = parseTs(tk.dateCreated);
            if (d > latest) latest = d;
          });
          return latest;
        });
        const now = Date.now();
        const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
        const activeThisWeek = projDates.filter((d) => d >= weekAgo).length;
        const mostRecent = projDates.length ? Math.max(...projDates) : 0;
        let lastActive = '—';
        if (mostRecent > 0) {
          const mins = Math.floor(Math.max(0, now - mostRecent) / 60000);
          if (mins < 1) lastActive = 'Just now';
          else if (mins < 60) lastActive = `${mins}m ago`;
          else if (mins < 1440) lastActive = `${Math.floor(mins / 60)}h ago`;
          else lastActive = `${Math.floor(mins / 1440)}d ago`;
        }
        onStatsRef.current?.({
          projects: projects.length,
          branches: totalBranches,
          knowledge: totalKnowledge,
          connections: totalConnections,
          lastActive,
          activeThisWeek,
        });

        const typeRank = { project: 0, branch: 1, branchEntry: 2, knowledge: 3 };
        const nodeList = nodes
          .filter((n) => n._type === 'project' || n._type === 'branch' || n._type === 'knowledge')
          .map((n) => ({
            id: n.id,
            label: n._tkTitle || n.label || n.id,
            type: n._type,
            origin: n._origin || 'local',
          }))
          .sort(
            (a, b) =>
              (typeRank[a.type] ?? 9) - (typeRank[b.type] ?? 9) ||
              String(a.label).localeCompare(String(b.label)),
          );
        onNodeListRef.current?.(nodeList);

        if (depthRef.current !== 'full') {
          applyDepthRef.current?.(depthRef.current, { fit: false });
        }

        await painted;
        if (cancelled) return;

        load({ active: true, progress: 1, label: 'Graph ready' });
        setTimeout(() => {
          if (!cancelled) load({ active: false });
        }, 280);

        if (!cancelled && teamAttachedPropRef.current) {
          await attachTeamNodesRef.current?.();
        }
      } catch (e) {
        emitLine(`load error: ${e.message}`);
        onLoadProgressRef.current?.({ active: false });
      }
    })();
    return () => {
      cancelled = true;
      serialJobTimers.current.forEach(clearTimeout);
      serialJobTimers.current = [];
      serialGlowQueue.current = [];
      serialGlowBusy.current = false;
      pathTimers.current.forEach(clearTimeout);
      pathTimers.current = [];
      snap.current.clear();
      edgeSnap.current.clear();
      teamStyleRevertRef.current.clear();
      teamAttachedLiveRef.current = false;
      try {
        api.current._bfsDispose?.dispose();
      } catch {
        /* ignore */
      }
      api.current._bfsDispose = null;
      api.current.network?.destroy();
      api.current.network = null;
      api.current.nodes = null;
      api.current.edges = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-once; Attach must not remount
  }, []);

  /** Lazy team attach — inject only; never remount. Depend only on teamAttached. */
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      for (let i = 0; i < 40 && !api.current.network; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        if (cancelled) return;
      }
      if (!api.current.network || !api.current.nodes || cancelled) return;
      if (teamAttached) {
        if (!teamAttachedLiveRef.current) await attachTeamNodesRef.current?.();
      } else if (teamAttachedLiveRef.current) {
        detachTeamNodesRef.current?.();
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [teamAttached]);

  /** Compare strip resize must not blank the canvas — redraw only, never fit/remount. */
  useEffect(() => {
    const el = containerRef.current;
    const network = api.current.network;
    if (!el || !network || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      try {
        const { clientWidth: w, clientHeight: h } = el;
        if (w > 0 && h > 0) {
          network.setSize(`${w}px`, `${h}px`);
          network.redraw();
        }
      } catch {
        /* ignore */
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [teamAttached]);

  useEffect(() => {
    const url = getBridgeUrl();
    let es;
    try {
      es = new EventSource(url);
      es.onopen = () => emit(`SSE ${url}`);
      es.onmessage = (ev) => {
        try {
          const raw = JSON.parse(ev.data);
          handleBridgeMessage(raw);
        } catch (e) {
          emit(`SSE parse: ${e.message}`);
        }
      };
      es.onerror = () => emit('SSE reconnecting…');
    } catch (e) {
      emit(`EventSource: ${e.message}`);
    }
    return () => {
      es?.close();
    };
  }, [emit, handleBridgeMessage]);

  return (
    <div
      ref={containerRef}
      className="net-root"
      role="img"
      aria-label="Knowledge graph"
    />
  );
});

export default NetworkView;
