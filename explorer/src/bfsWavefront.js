/**
 * Ambient BFS “wavefront” pulses — parity with `demo/knowledge-explorer/index.html` (`drawNetwork`).
 * Pauses while `isPaused()` is true (e.g. MCP context glow or serial glow queue).
 * Respects depth: never radiates toward / paints pulses on `node.hidden` satellites.
 */

function isSatelliteTier(tier) {
  return tier === 'branch' || tier === 'knowledge' || tier === 'branch-entry';
}

function nodeIsVisible(nodes, id) {
  const n = nodes.get(id);
  return !!(n && n.hidden !== true);
}

/**
 * @param {import('vis-network').Network} network
 * @param {import('vis-data').DataSet} nodes
 * @param {import('vis-data').DataSet} edges
 * @param {{ isPaused: () => boolean }} opts
 * @returns {{ dispose: () => void }}
 */
export function attachAmbientBfsWavefront(network, nodes, edges, opts) {
  const { isPaused } = opts;
  const pulses = [];
  let pulseTimer = null;
  let pulseAnimFrame = null;
  const fadeQueue = [];
  let fadeTimer = null;
  let waveVisited = new Set();

  const MAX_WAVE_DEPTH = 4;
  const MAX_ACTIVE_PULSES = 120;

  let nodeTypeMap = new Map();
  let adjMap = new Map();
  const origShadowCache = new Map();
  const origColorCache = new Map();
  const edgeLengthMap = new Map();
  let projectNodeIds = [];

  function rebuildGraphState() {
    nodeTypeMap = new Map();
    adjMap = new Map();
    origShadowCache.clear();
    origColorCache.clear();
    edgeLengthMap.clear();
    projectNodeIds = [];

    nodes.get().forEach((n) => {
      if (n.hidden === true) return;
      nodeTypeMap.set(n.id, n._type);
      if (n._type === 'project') {
        projectNodeIds.push(n.id);
        if (n.shadow && n.shadow !== false) {
          origShadowCache.set(n.id, JSON.parse(JSON.stringify(n.shadow)));
        } else {
          origShadowCache.set(n.id, { enabled: false });
        }
      } else if (n._type === 'branch' || n._type === 'knowledge' || n._type === 'branchEntry') {
        origColorCache.set(n.id, JSON.parse(JSON.stringify(n.color)));
      }
    });

    edges.get().forEach((e) => {
      if (!e._tier || e._tier === 'similarity-chain') return;
      if (e.hidden === true) return;
      if (!nodeIsVisible(nodes, e.from) || !nodeIsVisible(nodes, e.to)) return;
      if (!adjMap.has(e.from)) adjMap.set(e.from, []);
      if (!adjMap.has(e.to)) adjMap.set(e.to, []);
      adjMap.get(e.from).push({ target: e.to, tier: e._tier });
      adjMap.get(e.to).push({ target: e.from, tier: e._tier });
      const k1 = `${e.from}>${e.to}`;
      const k2 = `${e.to}>${e.from}`;
      if (e.length != null) {
        edgeLengthMap.set(k1, e.length);
        edgeLengthMap.set(k2, e.length);
      }
    });
  }

  function scheduleFade(nodeId, delay) {
    fadeQueue.push({ id: nodeId, at: performance.now() + delay });
    if (!fadeTimer) {
      fadeTimer = setInterval(processFades, 200);
    }
  }

  function processFades() {
    const now = performance.now();
    const batch = [];
    for (let i = fadeQueue.length - 1; i >= 0; i--) {
      if (now >= fadeQueue[i].at) {
        const nid = fadeQueue[i].id;
        if (!nodeIsVisible(nodes, nid)) {
          fadeQueue.splice(i, 1);
          continue;
        }
        const type = nodeTypeMap.get(nid);
        if (type === 'project') {
          const orig = origShadowCache.get(nid);
          if (orig) batch.push({ id: nid, shadow: orig });
        } else {
          const orig = origColorCache.get(nid);
          if (orig) batch.push({ id: nid, color: orig });
        }
        fadeQueue.splice(i, 1);
      }
    }
    if (batch.length) nodes.update(batch);
    if (!fadeQueue.length) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
  }

  function radiateFrom(nodeId, depth) {
    if (!nodeIsVisible(nodes, nodeId)) return;
    const neighbors = adjMap.get(nodeId) || [];
    for (const nb of neighbors) {
      if (waveVisited.has(nb.target)) continue;
      if (!nodeIsVisible(nodes, nb.target)) continue;
      waveVisited.add(nb.target);

      const sat = isSatelliteTier(nb.tier);
      const edgeLen = edgeLengthMap.get(`${nodeId}>${nb.target}`) || 200;
      const lenFactor = Math.max(0.5, Math.min(2.0, 200 / edgeLen));
      const jitter = 0.7 + Math.random() * 0.6;
      const baseSpeed = sat ? 0.012 : 0.006;
      const speed = baseSpeed * lenFactor * jitter;

      pulses.push({
        sourceId: nodeId,
        targetId: nb.target,
        progress: 0,
        speed,
        size: sat ? 0.5 : 1.0,
        alive: true,
        depth,
      });
    }
  }

  function spawnWave() {
    if (isPaused()) return;
    rebuildGraphState();
    /** Drop in-flight pulses aimed at nodes that just became hidden (depth switch). */
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      if (!nodeIsVisible(nodes, p.sourceId) || !nodeIsVisible(nodes, p.targetId)) {
        p.alive = false;
      }
    }
    waveVisited = new Set();
    if (!projectNodeIds.length) return;
    const originId = projectNodeIds[Math.floor(Math.random() * projectNodeIds.length)];
    waveVisited.add(originId);

    nodes.update({
      id: originId,
      shadow: { enabled: true, color: 'rgba(210,145,155,0.55)', size: 24, x: 0, y: 0 },
    });
    setTimeout(() => {
      const orig = origShadowCache.get(originId);
      if (orig && nodeIsVisible(nodes, originId)) nodes.update({ id: originId, shadow: orig });
    }, 800);

    radiateFrom(originId, 0);
  }

  function animatePulses() {
    if (isPaused()) {
      if (pulseTimer) {
        clearTimeout(pulseTimer);
        pulseTimer = null;
      }
    }

    const glowBatch = [];

    for (const p of pulses) {
      if (!p.alive) continue;
      if (!nodeIsVisible(nodes, p.sourceId) || !nodeIsVisible(nodes, p.targetId)) {
        p.alive = false;
        continue;
      }
      p.progress += p.speed;

      if (p.progress >= 1 && !p.arrived) {
        p.arrived = true;
        const targetType = nodeTypeMap.get(p.targetId);

        if (targetType === 'project') {
          glowBatch.push({
            id: p.targetId,
            shadow: { enabled: true, color: 'rgba(210,145,155,0.55)', size: 24, x: 0, y: 0 },
          });
          scheduleFade(p.targetId, 600);
        } else if (targetType === 'branch' || targetType === 'branchEntry') {
          glowBatch.push({
            id: p.targetId,
            color: {
              background: 'rgba(190,180,175,0.7)',
              border: 'rgba(255,255,255,0.2)',
              highlight: { background: 'rgba(190,180,175,0.7)', border: 'rgba(255,255,255,0.2)' },
              hover: { background: 'rgba(190,180,175,0.7)', border: 'rgba(255,255,255,0.15)' },
            },
          });
          scheduleFade(p.targetId, 500);
        } else if (targetType === 'knowledge') {
          glowBatch.push({
            id: p.targetId,
            color: {
              background: 'rgba(215,140,150,0.65)',
              border: 'rgba(255,255,255,0.2)',
              highlight: { background: 'rgba(215,140,150,0.65)', border: 'rgba(255,255,255,0.2)' },
              hover: { background: 'rgba(215,140,150,0.65)', border: 'rgba(255,255,255,0.15)' },
            },
          });
          scheduleFade(p.targetId, 500);
        }

        if (!isPaused() && p.depth < MAX_WAVE_DEPTH && pulses.length < MAX_ACTIVE_PULSES) {
          radiateFrom(p.targetId, p.depth + 1);
        }
      }

      if (p.progress > 1.4) p.alive = false;
    }

    if (glowBatch.length) nodes.update(glowBatch);

    let write = 0;
    for (let read = 0; read < pulses.length; read++) {
      if (pulses[read].alive) pulses[write++] = pulses[read];
    }
    pulses.length = write;

    if (pulses.length === 0 && !pulseTimer && !isPaused()) {
      pulseTimer = setTimeout(() => {
        pulseTimer = null;
        spawnWave();
      }, 800);
    }

    if (pulses.length > 0) network.redraw();
    pulseAnimFrame = requestAnimationFrame(animatePulses);
  }

  function onAfterDrawing(ctx) {
    const len = pulses.length;
    if (!len) return;

    const idSet = new Set();
    for (let i = 0; i < len; i++) {
      const p = pulses[i];
      if (p.progress > 1.15) continue;
      if (!nodeIsVisible(nodes, p.sourceId) || !nodeIsVisible(nodes, p.targetId)) continue;
      idSet.add(p.sourceId);
      idSet.add(p.targetId);
    }
    if (!idSet.size) return;
    const positions = network.getPositions([...idSet]);

    for (let i = 0; i < len; i++) {
      const p = pulses[i];
      if (p.progress > 1.15) continue;
      if (!nodeIsVisible(nodes, p.sourceId) || !nodeIsVisible(nodes, p.targetId)) continue;

      const fromPos = positions[p.sourceId];
      const toPos = positions[p.targetId];
      if (!fromPos || !toPos) continue;

      const t = Math.min(p.progress, 1);
      const x = fromPos.x + (toPos.x - fromPos.x) * t;
      const y = fromPos.y + (toPos.y - fromPos.y) * t;
      const s = p.size;
      const alpha = t < 0.08 ? t / 0.08 : t > 0.88 ? (1 - t) / 0.12 : 1;

      if (s < 0.7) {
        const a = (0.5 * alpha * s).toFixed(2);
        ctx.fillStyle = `rgba(220,155,165,${a})`;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(245,210,215,${(0.8 * alpha).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const glowR = 12;
        const grad = ctx.createRadialGradient(x, y, 0, x, y, glowR);
        grad.addColorStop(0, `rgba(220,155,165,${(0.5 * alpha).toFixed(2)})`);
        grad.addColorStop(0.5, `rgba(200,130,140,${(0.18 * alpha).toFixed(2)})`);
        grad.addColorStop(1, 'rgba(180,90,104,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, glowR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(245,210,215,${(0.9 * alpha).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();

        const trailT = Math.max(0, t - 0.15);
        const tx = fromPos.x + (toPos.x - fromPos.x) * trailT;
        const ty = fromPos.y + (toPos.y - fromPos.y) * trailT;
        const trailGrad = ctx.createLinearGradient(tx, ty, x, y);
        trailGrad.addColorStop(0, 'rgba(210,145,155,0)');
        trailGrad.addColorStop(1, `rgba(210,145,155,${(0.28 * alpha).toFixed(2)})`);
        ctx.strokeStyle = trailGrad;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
  }

  network.on('afterDrawing', onAfterDrawing);

  function startFiring() {
    if (pulseAnimFrame) return;
    spawnWave();
    pulseAnimFrame = requestAnimationFrame(animatePulses);
  }

  startFiring();

  function dispose() {
    if (pulseAnimFrame) {
      cancelAnimationFrame(pulseAnimFrame);
      pulseAnimFrame = null;
    }
    if (pulseTimer) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    if (fadeTimer) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
    pulses.length = 0;
    fadeQueue.length = 0;
    network.off('afterDrawing', onAfterDrawing);
  }

  return { dispose };
}
