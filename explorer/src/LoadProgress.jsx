import React from 'react';

/**
 * Graph-pane load / inject progress.
 * @param {{ active: boolean, progress: number, label?: string }} props
 *   progress 0–1
 */
export default function LoadProgress({ active, progress = 0, label = 'Loading…' }) {
  if (!active) return null;
  const pct = Math.max(0, Math.min(100, Math.round((progress || 0) * 100)));
  return (
    <div className="load-progress" role="status" aria-live="polite" aria-busy="true">
      <div className="load-progress-card">
        <p className="load-progress-label">{label}</p>
        <div className="load-progress-track" aria-hidden="true">
          <div className="load-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <p className="load-progress-pct">{pct}%</p>
      </div>
    </div>
  );
}
