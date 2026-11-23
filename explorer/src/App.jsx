import React, { useState, useCallback, useRef, useEffect } from 'react';
import NetworkView from './NetworkView.jsx';
import ComingSoon from './ComingSoon.jsx';
import LoadProgress from './LoadProgress.jsx';
import CloudLogin from './CloudLogin.jsx';
import NodeDetailPanel from './NodeDetailPanel.jsx';
import { readSession, clearSession, updateSessionTeam } from './demoAuth.js';

/** Readable sidebar / kbd labels; full id in `title` for hover. */
function shortGraphId(id) {
  if (id == null || typeof id !== 'string') return '';
  if (id.length <= 38) return id;
  if (id.startsWith('live::')) {
    const parts = id.split('::');
    const tail = parts[parts.length - 1] || '';
    return `${parts[0]}::…${tail.length > 6 ? tail.slice(-6) : tail}`;
  }
  return `${id.slice(0, 14)}…${id.slice(-10)}`;
}

function truncateLogLine(line, max = 160) {
  const s = String(line);
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

/**
 * Cloud login + Attach-to-team are hidden from the UI for now (pre-funding).
 * All logic is intentionally kept — demoAuth.js, CloudLogin.jsx, the handlers, and
 * NetworkView's team wiring stay in place. Flip this to `true` to restore the UI.
 */
const CLOUD_FEATURES_ENABLED = false;

const DEPTH_LEVELS = [
  { id: 'compact', label: 'Compact', title: 'Project hubs only' },
  { id: 'branches', label: 'Branches', title: 'Projects + branch notes' },
  { id: 'full', label: 'Full', title: 'Projects + branches + tacit knowledge' },
];

const LEGEND_ITEMS = [
  { color: '#f298a8', label: 'Most recent project', shape: 'circle' },
  { color: '#5f2d38', label: 'Oldest project', shape: 'circle' },
  { color: 'rgba(255,255,255,0.22)', label: 'Related project link', shape: 'circle' },
  { color: 'rgba(160,154,150,0.7)', label: 'Local branch', shape: 'circle' },
  { color: 'rgba(110,168,175,0.85)', label: 'Team / online branch', shape: 'circle', cloudOnly: true },
  { color: 'rgba(200,114,127,0.7)', label: 'Tacit knowledge', shape: 'diamond' },
];

export default function App() {
  const [lines, setLines] = useState([]);
  const [citations, setCitations] = useState([]);
  const [graphSelection, setGraphSelection] = useState(null);
  const [selectedNode, setSelectedNode] = useState(null);
  const [stats, setStats] = useState(null);
  const [compare, setCompare] = useState(null);
  const [nodeList, setNodeList] = useState([]);
  // Branches: projects + branch dots (no entry triangles by default).
  const [depth, setDepth] = useState('branches');
  const [teamAttached, setTeamAttached] = useState(false);
  const [soonTopic, setSoonTopic] = useState(null);
  const [loadState, setLoadState] = useState({ active: true, progress: 0.05, label: 'Loading knowledge graph…' });
  const [session, setSession] = useState(() => readSession());
  const [loginOpen, setLoginOpen] = useState(false);
  const [authBanner, setAuthBanner] = useState('');
  const citeSeq = useRef(0);
  const netRef = useRef(null);
  /** If user hit Attach while signed out, attach right after login. */
  const pendingAttachRef = useRef(false);

  useEffect(() => {
    const s = readSession();
    if (s) setSession(s);
  }, []);

  const onLoadProgress = useCallback((next) => {
    if (!next || next.active === false) {
      setLoadState({ active: false, progress: 1, label: '' });
      return;
    }
    setLoadState({
      active: true,
      progress: typeof next.progress === 'number' ? next.progress : 0,
      label: next.label || 'Loading…',
    });
  }, []);

  const onActivity = useCallback((row) => {
    setLines((prev) => [...prev.slice(-200), row]);
  }, []);

  const onLogout = useCallback(() => {
    clearSession();
    setSession(null);
    setTeamAttached(false);
    setCompare(null);
    setAuthBanner('');
    onActivity({ t: Date.now(), line: 'cloud: signed out — team detached' });
  }, [onActivity]);

  const onLoginSuccess = useCallback(
    (s) => {
      setSession(s);
      setAuthBanner('');
      onActivity({
        t: Date.now(),
        line: `cloud: signed in as ${s.displayName} · ${s.companyId}/${s.teamId} · role=${s.role}`,
      });
      if (pendingAttachRef.current) {
        pendingAttachRef.current = false;
        setTeamAttached(true);
      }
    },
    [onActivity],
  );

  const onTeamChange = useCallback(
    (teamId) => {
      if (!session) return;
      if (teamAttached) {
        setTeamAttached(false);
        setCompare(null);
      }
      try {
        const next = updateSessionTeam(session, teamId);
        setSession(next);
        setAuthBanner('');
        onActivity({ t: Date.now(), line: `cloud: switched team → ${teamId}` });
      } catch (e) {
        setAuthBanner(e.message);
      }
    },
    [session, teamAttached, onActivity],
  );

  const onToggleTeam = useCallback(() => {
    if (teamAttached) {
      setTeamAttached(false);
      setAuthBanner('');
      return;
    }
    if (!session) {
      setAuthBanner('Sign in to attach team memory');
      pendingAttachRef.current = true;
      setLoginOpen(true);
      return;
    }
    setAuthBanner('');
    setTeamAttached(true);
  }, [teamAttached, session]);

  const onTeamAttachError = useCallback((err) => {
    setTeamAttached(false);
    setCompare(null);
    const msg = err?.message || 'Attach failed';
    setAuthBanner(msg);
    if (err?.code === 'UNAUTHENTICATED' || err?.code === 'SESSION_EXPIRED') {
      clearSession();
      setSession(null);
      setLoginOpen(true);
    }
  }, []);

  const teamLabel = session?.teams?.find((t) => t.id === session.teamId)?.label || session?.teamId;

  const onPickDepth = useCallback((d) => {
    setDepth(d);
    netRef.current?.setDepth(d);
  }, []);

  const onMcpReference = useCallback((payload) => {
    const n = ++citeSeq.current;
    const pathSteps = Array.isArray(payload.pathSteps)
      ? payload.pathSteps.map((s) => ({
          delayMs: s.delayMs ?? 0,
          ids: [...(s.ids || [])],
          glowMode: s.glowMode === 'create' ? 'create' : 'read',
          subtle: s.subtle === true,
          skipFit: s.skipFit === true,
        }))
      : [];
    setCitations((prev) => [
      ...prev.slice(-39),
      {
        key: `${payload.t}-${n}`,
        n,
        tool: payload.tool,
        nodeIds: payload.nodeIds,
        message: payload.message,
        title: payload.title,
        topic: payload.topic,
        pathSteps,
        t: payload.t,
      },
    ]);
  }, []);

  const onGraphSelect = useCallback((nodeOrNull) => {
    if (!nodeOrNull) {
      setGraphSelection(null);
      setSelectedNode(null);
      return;
    }
    if (typeof nodeOrNull === 'string') {
      setGraphSelection(nodeOrNull);
      setSelectedNode({ id: nodeOrNull, _type: 'unknown' });
      return;
    }
    setGraphSelection(nodeOrNull.id || null);
    setSelectedNode(nodeOrNull);
  }, []);

  const clearToolPath = useCallback(() => {
    citeSeq.current = 0;
    setCitations([]);
  }, []);

  return (
    <div className="app">
      <header className="top">
        <div className="top-row">
          <div className="top-title-block">
            <span className="logo-mark" aria-hidden="true">
              <img src="/cortex-logo.png" alt="" width="30" height="30" />
            </span>
            <div className="top-title-text">
              <h1>
                Local Cortex Explorer <span className="top-title-sub">/ graph</span>
              </h1>
              <p className="top-tagline">
                Local + team memory · Cursor MCP would query both · glows stack until <strong>Clear glow</strong>
              </p>
            </div>
          </div>
          <details className="top-help">
            <summary className="top-help-summary">Setup &amp; tips</summary>
            <div className="top-help-body">
              {CLOUD_FEATURES_ENABLED && (
                <>
                  <p>
                    <strong>Cloud login</strong> (mock) unlocks <strong>Attach to team</strong> — session + API key +
                    company/team id filter the fixture. Fail-closed if unsigned.
                  </p>
                  <p>
                    <strong>Attach to team</strong> fetches a mock team API and <em>injects</em> only new
                    online nodes into the live graph (no remount) — branches teammates worked on that you
                    never touched. Same idea as Cursor querying <code>local+online</code>.
                  </p>
                </>
              )}
              <p>
                Run <code>node demo/knowledge-explorer/scripts/demo-bridge.mjs</code>, then POST e.g.{' '}
                <code className="top-code-block">
                  {`{"type":"mcp","tool":"read_branch_notes","projectName":"cortex-pitch","branchName":"main"}`}
                </code>
              </p>
              <p className="top-help-future">
                Future (funded): real dual-store MCP <code>scope=all</code> — demo narrative only today.
              </p>
            </div>
          </details>
        </div>
        {CLOUD_FEATURES_ENABLED && (
        <div className="auth-row" aria-label="Cloud session">
          {session ? (
            <>
              <span className="auth-pill auth-pill--in">
                <b>{session.displayName}</b>
                <span className="auth-muted">
                  {session.companyId}/{session.teamId} · {session.role}
                </span>
              </span>
              <select
                className="auth-team-select"
                aria-label="Active team"
                value={session.teamId}
                disabled={loadState.active}
                onChange={(e) => onTeamChange(e.target.value)}
                title="Team id scopes Attach fixture"
              >
                {(session.teams || []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} ({t.id})
                  </option>
                ))}
              </select>
              <button type="button" className="auth-btn" onClick={onLogout}>
                Sign out
              </button>
            </>
          ) : (
            <>
              <span className="auth-pill auth-pill--out">Local only · not signed in</span>
              <button type="button" className="auth-btn auth-btn--primary" onClick={() => setLoginOpen(true)}>
                Cloud login
              </button>
            </>
          )}
          {authBanner ? <span className="auth-banner">{authBanner}</span> : null}
        </div>
        )}
        <div className="control-row">
          <div className="depth-toggle" role="group" aria-label="Graph depth">
            {DEPTH_LEVELS.map((d) => (
              <button
                key={d.id}
                type="button"
                title={d.title}
                className={depth === d.id ? 'depth-btn depth-btn--active' : 'depth-btn'}
                onClick={() => onPickDepth(d.id)}
              >
                {d.label}
              </button>
            ))}
          </div>
          {CLOUD_FEATURES_ENABLED && (
            <button
              type="button"
              className={teamAttached ? 'team-btn team-btn--active' : 'team-btn'}
              title={
                session
                  ? `Merge team/online memory for ${session.companyId}/${teamLabel} (demo)`
                  : 'Sign in required to attach team memory'
              }
              onClick={onToggleTeam}
              disabled={loadState.active}
            >
              {teamAttached ? 'Detach team' : 'Attach to team'}
            </button>
          )}
          <button
            type="button"
            className="settle-btn"
            title="Re-run physics so the graph re-collapses into tight clusters"
            onClick={() => netRef.current?.resettle()}
          >
            Settle
          </button>
          <select
            className="jump-select"
            aria-label="Jump to a node"
            value=""
            onChange={(e) => {
              if (e.target.value) netRef.current?.focusNodeId(e.target.value);
            }}
          >
            <option value="">Jump to…</option>
            {nodeList.map((n) => (
              <option key={n.id} value={n.id}>
                {n.origin && n.origin !== 'local' ? `[${n.origin}] ` : ''}
                {n.label}
              </option>
            ))}
          </select>
          {stats && (
            <div className="stats-strip" aria-label="Knowledge base stats">
              <span className="stat"><b>{stats.projects}</b> Projects</span>
              <span className="stat"><b>{stats.branches}</b> Branches</span>
              <span className="stat"><b>{stats.knowledge}</b> Knowledge</span>
              <span className="stat"><b>{stats.connections}</b> Links</span>
              <span className="stat"><b>{stats.activeThisWeek}</b> This week</span>
              <span className="stat stat--muted">{stats.lastActive}</span>
            </div>
          )}
        </div>
        {compare && (
          <div className="compare-row" aria-label="Local vs online compare">
            <span className="compare-label">Local vs online</span>
            <span className="compare-pill compare-pill--local">
              Local <b>{compare.local.projects}</b> proj · <b>{compare.local.branches}</b> br ·{' '}
              <b>{compare.local.knowledge}</b> tk
            </span>
            <span className="compare-pill compare-pill--online">
              Online <b>{compare.online.projects}</b> proj · <b>{compare.online.branches}</b> br ·{' '}
              <b>{compare.online.knowledge}</b> tk
            </span>
            <span className="compare-pill compare-pill--overlap">
              Overlap <b>{compare.overlap.projects}</b> proj · <b>{compare.overlap.overlapPct}%</b>
            </span>
            <div className="compare-actions">
              <button type="button" className="compare-link" onClick={() => setSoonTopic('team')}>
                Live sync
              </button>
              <button type="button" className="compare-link" onClick={() => setSoonTopic('github')}>
                GitHub
              </button>
              <button type="button" className="compare-link" onClick={() => setSoonTopic('gitlab')}>
                GitLab
              </button>
              <button type="button" className="compare-link" onClick={() => setSoonTopic('import')}>
                Import docs
              </button>
            </div>
          </div>
        )}
      </header>
      <div className="main">
        <div className="graph-pane">
          <NetworkView
            ref={netRef}
            teamAttached={teamAttached}
            teamAuth={session}
            onTeamAttachError={onTeamAttachError}
            onActivity={onActivity}
            onMcpReference={onMcpReference}
            onGraphSelect={onGraphSelect}
            onStats={setStats}
            onCompare={setCompare}
            onNodeList={setNodeList}
            onLoadProgress={onLoadProgress}
          />
          <LoadProgress active={loadState.active} progress={loadState.progress} label={loadState.label} />
          <NodeDetailPanel
            node={selectedNode}
            onClose={() => {
              setSelectedNode(null);
              setGraphSelection(null);
              netRef.current?.clearSelection?.();
            }}
          />
          <div className="legend" aria-label="Legend">
            <h4 className="legend-title">Legend</h4>
            {LEGEND_ITEMS.filter((it) => CLOUD_FEATURES_ENABLED || !it.cloudOnly).map((it) => (
              <div className="legend-item" key={it.label}>
                <span
                  className={it.shape === 'diamond' ? 'legend-dot legend-dot--diamond' : 'legend-dot'}
                  style={{ background: it.color }}
                />
                {it.label}
              </div>
            ))}
          </div>
        </div>
        <aside className="feed">
          <div className="feed-toolbar">
            <h2 className="feed-h2-inline">Tool path</h2>
            <div className="feed-toolbar-actions">
              <button
                type="button"
                className="btn-clear-path"
                disabled={citations.length === 0}
                onClick={clearToolPath}
                title="Remove citation list and reset [n] numbering (graph glows unchanged)"
              >
                Clear path
              </button>
              <button
                type="button"
                className="btn-clear-glow"
                onClick={() => netRef.current?.clearContextGlow?.()}
                title="Clear all context highlight on the graph"
              >
                Clear glow
              </button>
            </div>
          </div>
          <details className="feed-details">
            <summary className="feed-details-summary">How citations work</summary>
            <p className="feed-hint">
              Each MCP call is <code>[n] tool</code> in order; glows <strong>accumulate</strong>.{' '}
              <strong>All refs</strong> re-highlights that row&rsquo;s nodes. <strong>Replay</strong> when one call has
              multiple internal glow steps. Click a graph node to emphasize citations that reference it.
            </p>
            <p className="feed-hint">
              With team attached, teal nodes are online-only (teammate branches / imports). In a funded build, Cursor
              would query <code>local+online</code> the same way.
            </p>
          </details>
          {citations.length > 0 && (
            <div className="series-strip" title="Tools invoked in order">
              {citations.map((c) => c.tool).join(' → ')}
            </div>
          )}
          <ul className="citations">
            {citations.map((c) => {
              const touches = graphSelection && c.nodeIds.includes(graphSelection);
              return (
                <li key={c.key} className={touches ? 'citation citation--touches' : 'citation'}>
                  <button
                    type="button"
                    className="citation-hit"
                    onClick={() => netRef.current?.glowRefs(c.nodeIds)}
                    title="Glow all referenced nodes"
                  >
                    <span className="cite-num">[{c.n}]</span>{' '}
                    <code className="cite-tool">{c.tool}</code>
                    <span className="cite-action-hint"> · refs</span>
                  </button>
                  {c.pathSteps?.length > 1 && (
                    <div className="cite-path">
                      <div className="cite-path-head">
                        <span className="cite-path-label">Glow steps</span>
                        <button
                          type="button"
                          className="cite-path-play"
                          onClick={() => netRef.current?.playThinkingPath(c.pathSteps)}
                          title="Replay glow steps for this call only"
                        >
                          Replay
                        </button>
                      </div>
                      <div className="cite-path-steps" aria-label="Ordered path steps">
                        {c.pathSteps.map((step, si) => (
                          <span key={`${c.key}-s${si}`} className="cite-path-step">
                            <span className="cite-path-n">{si + 1}</span>
                            <span className="cite-path-ids">
                              {step.ids.map((id) => (
                                <kbd
                                  key={id}
                                  title={id}
                                  className={id === graphSelection ? 'cite-id cite-id--sel' : 'cite-id'}
                                >
                                  {shortGraphId(id)}
                                </kbd>
                              ))}
                            </span>
                            {si < c.pathSteps.length - 1 ? (
                              <span className="cite-path-arrow" aria-hidden>
                                →
                              </span>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="cite-refs">
                    {c.nodeIds.map((id) => (
                      <kbd key={id} title={id} className={id === graphSelection ? 'cite-id cite-id--sel' : 'cite-id'}>
                        {shortGraphId(id)}
                      </kbd>
                    ))}
                  </div>
                  {(c.title || c.message || c.topic) && (
                    <div className="cite-meta">
                      {c.title && <span className="cite-title">{c.title}</span>}
                      {c.topic && <span className="cite-topic">{c.topic}</span>}
                      {c.message && <span className="cite-msg">{c.message}</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <details className="feed-log-details">
            <summary className="feed-log-summary">
              <span className="feed-log-summary-label">
                Bridge log
                {lines.length > 0 ? <span className="feed-log-badge">{lines.length}</span> : null}
              </span>
              <button
                type="button"
                className="btn-clear-log"
                disabled={lines.length === 0}
                title="Clear bridge activity lines (graph glows unchanged)"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setLines([]);
                }}
              >
                Clear log
              </button>
            </summary>
            <ul className="feed-log-list">
              {lines.map((row, i) => (
                <li key={`${row.t}-${i}-${row.line.slice(0, 24)}`} title={row.line}>
                  <time>{new Date(row.t).toLocaleTimeString()}</time>
                  <span className="feed-log-line">{truncateLogLine(row.line)}</span>
                </li>
              ))}
            </ul>
          </details>
        </aside>
      </div>
      <ComingSoon open={!!soonTopic} topic={soonTopic || 'team'} onClose={() => setSoonTopic(null)} />
      {CLOUD_FEATURES_ENABLED && (
        <CloudLogin open={loginOpen} onClose={() => setLoginOpen(false)} onSuccess={onLoginSuccess} />
      )}
    </div>
  );
}
