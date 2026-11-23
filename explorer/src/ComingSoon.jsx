import React, { useEffect } from 'react';

/**
 * Demo gate for funded Context Center features (team sync, GitHub/GitLab import).
 */
export default function ComingSoon({ open, onClose, topic = 'team' }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const copy =
    topic === 'github' || topic === 'gitlab'
      ? {
          title: `Connect ${topic === 'github' ? 'GitHub' : 'GitLab'}`,
          body: 'Coming soon if funded. Context Center connectors would pull repo docs, ADRs, and PR context — then the importer runs on your LLM and writes branch notes / tacit into team Cortex. Cursor MCP queries (local + online) would then see branches and docs you never authored.',
        }
      : topic === 'import'
        ? {
            title: 'Import docs → Cortex',
            body: 'Coming soon if funded. Automated download of documentation into notes and branch context via the Context Center importer (customer-scoped LLM — imports stay yours).',
          }
        : {
            title: 'Team cloud memory',
            body: 'Coming soon if funded. Live sync so Cursor (and any MCP client) can query local + online together — your branches plus teammates’ branches you never touched — under org governance.',
          };

  return (
    <div className="soon-backdrop" role="presentation" onClick={onClose}>
      <div
        className="soon-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="soon-title"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="soon-eyebrow">Coming soon if funded</p>
        <h2 id="soon-title" className="soon-title">
          {copy.title}
        </h2>
        <p className="soon-body">{copy.body}</p>
        <p className="soon-note">
          This demo uses a <strong>mock team fixture</strong> so you can preview the merged graph. Real dual-store
          MCP routing is not wired yet.
        </p>
        <button type="button" className="soon-close" onClick={onClose}>
          Got it
        </button>
      </div>
    </div>
  );
}
