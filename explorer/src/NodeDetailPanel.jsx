import React from 'react';

const KIND_LABEL = {
  project: 'Project',
  branch: 'Branch',
  entry: 'Branch entry',
  knowledge: 'Tacit knowledge',
  liveWrite: 'Live write',
  liveTk: 'Live tacit',
};

function originBadge(origin) {
  if (!origin || origin === 'local') return { text: 'Local', className: 'node-detail-badge node-detail-badge--local' };
  if (origin === 'online') return { text: 'Team / online', className: 'node-detail-badge node-detail-badge--online' };
  if (origin === 'both') return { text: 'Local + online', className: 'node-detail-badge node-detail-badge--both' };
  return { text: String(origin), className: 'node-detail-badge' };
}

/**
 * Left-side detail panel for a selected graph node.
 * @param {{ node: object | null, onClose: () => void }} props
 */
export default function NodeDetailPanel({ node, onClose }) {
  if (!node) return null;

  const kind = node._detail?.kind || node._type || 'unknown';
  const detail = node._detail || {};
  const origin = detail.origin || node._origin || 'local';
  const badge = originBadge(origin);
  const title =
    detail.title ||
    detail.name ||
    detail.content ||
    node._tkTitle ||
    node.label ||
    node.id;

  return (
    <aside className="node-detail" role="dialog" aria-label="Node details">
      <header className="node-detail-head">
        <div className="node-detail-head-text">
          <p className="node-detail-kind">{KIND_LABEL[kind] || kind}</p>
          <h2 className="node-detail-title" title={typeof title === 'string' ? title : ''}>
            {typeof title === 'string' && title.length > 120 ? `${title.slice(0, 117)}…` : title}
          </h2>
        </div>
        <button type="button" className="node-detail-close" onClick={onClose} aria-label="Close details">
          ×
        </button>
      </header>

      <div className="node-detail-meta">
        <span className={badge.className}>{badge.text}</span>
        {node._teamInjected ? <span className="node-detail-badge node-detail-badge--injected">Attached</span> : null}
      </div>

      <div className="node-detail-body">
        {kind === 'project' && (
          <>
            {detail.description ? <p className="node-detail-desc">{detail.description}</p> : null}
            <dl className="node-detail-dl">
              <dt>Branches</dt>
              <dd>{detail.stats?.branches ?? '—'}</dd>
              <dt>Entries</dt>
              <dd>{detail.stats?.entries ?? '—'}</dd>
              <dt>Tacit</dt>
              <dd>{detail.stats?.knowledge ?? '—'}</dd>
            </dl>
            {detail.relatedProjects?.length > 0 && (
              <section className="node-detail-section">
                <h3>Related projects</h3>
                <ul className="node-detail-list">
                  {detail.relatedProjects.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </section>
            )}
            {detail.branchNames?.length > 0 && (
              <section className="node-detail-section">
                <h3>Branches ({detail.branchNames.length})</h3>
                <ul className="node-detail-list node-detail-list--compact">
                  {detail.branchNames.slice(0, 40).map((b) => (
                    <li key={b}>
                      <code>{b}</code>
                    </li>
                  ))}
                  {detail.branchNames.length > 40 ? (
                    <li className="node-detail-more">+{detail.branchNames.length - 40} more</li>
                  ) : null}
                </ul>
              </section>
            )}
          </>
        )}

        {kind === 'branch' && (
          <>
            <dl className="node-detail-dl">
              <dt>Project</dt>
              <dd>
                <code>{detail.project}</code>
              </dd>
              <dt>Branch</dt>
              <dd>
                <code>{detail.name}</code>
              </dd>
              <dt>Entries</dt>
              <dd>{detail.entryCount ?? detail.entries?.length ?? 0}</dd>
            </dl>
            {detail.entries?.length > 0 && (
              <section className="node-detail-section">
                <h3>Note entries</h3>
                <ul className="node-detail-entries">
                  {detail.entries.map((e, i) => (
                    <li key={`${e.timestamp}-${i}`}>
                      {e.timestamp ? <time>{e.timestamp}</time> : null}
                      <p>{e.content || '—'}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {kind === 'entry' && (
          <>
            <dl className="node-detail-dl">
              <dt>Project</dt>
              <dd>
                <code>{detail.project}</code>
              </dd>
              <dt>Branch</dt>
              <dd>
                <code>{detail.branch}</code>
              </dd>
              {detail.timestamp ? (
                <>
                  <dt>When</dt>
                  <dd>
                    <time>{detail.timestamp}</time>
                  </dd>
                </>
              ) : null}
            </dl>
            <section className="node-detail-section">
              <h3>Content</h3>
              <p className="node-detail-content">{detail.content || '—'}</p>
            </section>
          </>
        )}

        {kind === 'knowledge' && (
          <>
            <dl className="node-detail-dl">
              <dt>Project</dt>
              <dd>
                <code>{detail.project}</code>
              </dd>
              {detail.author ? (
                <>
                  <dt>Author</dt>
                  <dd>{detail.author}</dd>
                </>
              ) : null}
              {detail.dateCreated ? (
                <>
                  <dt>Created</dt>
                  <dd>{detail.dateCreated}</dd>
                </>
              ) : null}
            </dl>
            {detail.tags?.length > 0 && (
              <div className="node-detail-tags">
                {detail.tags.map((t) => (
                  <span key={t} className="node-detail-tag">
                    {t}
                  </span>
                ))}
              </div>
            )}
            <section className="node-detail-section">
              <h3>Title</h3>
              <p className="node-detail-content">{detail.title || node._tkTitle || '—'}</p>
            </section>
            <section className="node-detail-section">
              <h3>Contents</h3>
              {detail.content ? (
                <pre className="node-detail-markdown">{detail.content}</pre>
              ) : (
                <p className="node-detail-content node-detail-muted">No body loaded for this tacit doc.</p>
              )}
            </section>
          </>
        )}

        {(kind === 'liveWrite' || kind === 'liveTk' || (!detail.kind && kind !== 'project' && kind !== 'branch' && kind !== 'entry' && kind !== 'knowledge')) && (
          <section className="node-detail-section">
            <h3>Label</h3>
            <p className="node-detail-content">{node.label || '—'}</p>
          </section>
        )}
      </div>

      <footer className="node-detail-foot">
        <code className="node-detail-id" title={node.id}>
          {node.id}
        </code>
      </footer>
    </aside>
  );
}
