import React, { useState, useEffect } from 'react';
import { DEMO_USERS, findDemoUser, loginDemo } from './demoAuth.js';

/**
 * Mock Context Center cloud login — local demo only.
 */
export default function CloudLogin({ open, onClose, onSuccess, initialEmail = '' }) {
  const [email, setEmail] = useState(initialEmail || DEMO_USERS[0].email);
  const [password, setPassword] = useState('demo');
  const [apiKey, setApiKey] = useState(DEMO_USERS[0].apiKey);
  const [teamId, setTeamId] = useState(DEMO_USERS[0].teams[0].id);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const userPreview = findDemoUser(email);
  const teams = userPreview?.teams || [];

  useEffect(() => {
    if (!open) return;
    setError('');
    const u = findDemoUser(email) || DEMO_USERS[0];
    setApiKey(u.apiKey);
    setTeamId(u.teams[0]?.id || '');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- reset once on open

  useEffect(() => {
    const u = findDemoUser(email);
    if (!u) return;
    setApiKey(u.apiKey);
    if (!u.teams.some((t) => t.id === teamId)) {
      setTeamId(u.teams[0]?.id || '');
    }
  }, [email]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const onSubmit = (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const session = loginDemo({ email, password, apiKey, teamId });
      onSuccess?.(session);
      onClose?.();
    } catch (err) {
      setError(err.message || 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cloud-login-backdrop" role="presentation" onClick={onClose}>
      <div
        className="cloud-login"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-login-title"
        onClick={(ev) => ev.stopPropagation()}
      >
        <header className="cloud-login-head">
          <p className="cloud-login-eyebrow">Context Center · mock cloud</p>
          <h2 id="cloud-login-title">Sign in to attach team</h2>
          <p className="cloud-login-lead">
            Demo only — session stays in this browser. Real AuthN / hosted store come later.
          </p>
        </header>
        <form className="cloud-login-form" onSubmit={onSubmit}>
          <label className="cloud-login-field">
            <span>Email</span>
            <select value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Demo user">
              {DEMO_USERS.map((u) => (
                <option key={u.email} value={u.email}>
                  {u.displayName} · {u.role} · {u.companyName}
                </option>
              ))}
            </select>
          </label>
          <label className="cloud-login-field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </label>
          <label className="cloud-login-field">
            <span>API key</span>
            <input
              type="text"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="cloud-login-field">
            <span>Team</span>
            <select value={teamId} onChange={(e) => setTeamId(e.target.value)} disabled={!teams.length}>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} ({t.id})
                </option>
              ))}
            </select>
          </label>
          {userPreview && (
            <p className="cloud-login-meta">
              company <code>{userPreview.companyId}</code> · role <code>{userPreview.role}</code>
            </p>
          )}
          {error ? <p className="cloud-login-error">{error}</p> : null}
          <div className="cloud-login-actions">
            <button type="button" className="cloud-login-cancel" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="cloud-login-submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
        <p className="cloud-login-hint">
          Hint: password <code>demo</code> · keys <code>demo-key-acme</code> /{' '}
          <code>demo-key-incognita</code>
        </p>
      </div>
    </div>
  );
}
