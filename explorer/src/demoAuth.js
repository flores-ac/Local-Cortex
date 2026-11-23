/**
 * Demo-only cloud auth for Attach-to-team.
 * Simulates Context Center login + API key + company/team tenancy.
 * Not real AuthN — localStorage session only.
 */

export const SESSION_KEY = 'cortex-explorer-demo-session';
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8h

/** Demo tenants — passwords/keys are intentional mock credentials. */
export const DEMO_USERS = [
  {
    email: 'ana@acme.dev',
    password: 'demo',
    displayName: 'Ana Rivera',
    role: 'member',
    companyId: 'acme',
    companyName: 'Acme',
    apiKey: 'demo-key-acme',
    teams: [
      {
        id: 'platform',
        label: 'Platform',
        /** Prefer hydrate overlap — few hubs outside local graph */
        projectNames: ['cortex-pitch', 'cursor-cortex', 'Homebridge', 'sea-map'],
      },
      {
        id: 'data',
        label: 'Data eng',
        projectNames: [
          'cortex-pitch',
          'clip-databricks-workflows',
          'clip-databricks-dashboards',
          'clip-oto',
          'schema-registration',
          'unified-transaction-matching',
          'unified-transaction-matching-consolidated-data',
          'unified-transaction-matching-edge-creation',
          'unified-transaction-matching-metrics',
          'consolidated-data',
          'matched-transactions',
          'edge-creation',
          'spark-edge-creation',
          'ZEXP',
          'polaris-identity-api',
          'zillow-web',
          'adhoc-scripts',
        ],
      },
    ],
  },
  {
    email: 'luis@acme.dev',
    password: 'demo',
    displayName: 'Luis Ortega',
    role: 'admin',
    companyId: 'acme',
    companyName: 'Acme',
    apiKey: 'demo-key-acme',
    teams: [
      {
        id: 'platform',
        label: 'Platform',
        projectNames: ['cortex-pitch', 'cursor-cortex'],
      },
      {
        id: 'data',
        label: 'Data eng',
        projectNames: [
          'cortex-pitch',
          'clip-databricks-workflows',
          'clip-databricks-dashboards',
          'unified-transaction-matching',
          'consolidated-data',
          'matched-transactions',
          'edge-creation',
          'spark-edge-creation',
        ],
      },
    ],
  },
  {
    email: 'viewer@incognita.dev',
    password: 'demo',
    displayName: 'Viewer (read-only)',
    role: 'viewer',
    companyId: 'incognita',
    companyName: 'Incógnita ops',
    apiKey: 'demo-key-incognita',
    teams: [
      {
        id: 'ops',
        label: 'Ops',
        /** Tiny fictional set — shows team-only hubs without drowning the demo */
        projectNames: ['incognita-ops', 'cortex-pitch'],
      },
    ],
  },
];

export function findDemoUser(email) {
  const e = String(email || '')
    .trim()
    .toLowerCase();
  return DEMO_USERS.find((u) => u.email === e) || null;
}

export function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.token || !session?.email || !session?.expiresAt) return null;
    if (Date.now() > session.expiresAt) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    /** Refresh allowlists from DEMO_USERS so code updates take effect without re-login. */
    const user = findDemoUser(session.email);
    if (user) {
      session.teams = user.teams.map((t) => ({
        id: t.id,
        label: t.label,
        projectNames: [...t.projectNames],
      }));
      session.apiKey = user.apiKey;
      session.companyId = user.companyId;
      session.companyName = user.companyName;
      session.role = user.role;
      session.displayName = user.displayName;
      if (!session.teams.some((t) => t.id === session.teamId)) {
        session.teamId = session.teams[0]?.id || session.teamId;
      }
      writeSession(session);
    }
    return session;
  } catch {
    return null;
  }
}

export function writeSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

/**
 * Mock login — returns session or throws Error with code.
 * @returns {{ token, email, displayName, role, companyId, companyName, apiKey, teams, teamId, expiresAt }}
 */
export function loginDemo({ email, password, apiKey, teamId }) {
  const user = findDemoUser(email);
  if (!user || user.password !== String(password || '')) {
    const err = new Error('Invalid email or password');
    err.code = 'AUTH_INVALID';
    throw err;
  }
  const key = String(apiKey || '').trim();
  if (!key || key !== user.apiKey) {
    const err = new Error('Invalid API key for this company');
    err.code = 'API_KEY_INVALID';
    throw err;
  }
  const team = user.teams.find((t) => t.id === teamId) || user.teams[0];
  if (!team) {
    const err = new Error('No team membership');
    err.code = 'NOT_A_MEMBER';
    throw err;
  }
  const session = {
    token: `demo.${user.companyId}.${user.email}.${Date.now()}`,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    companyId: user.companyId,
    companyName: user.companyName,
    apiKey: user.apiKey,
    teams: user.teams.map((t) => ({ id: t.id, label: t.label, projectNames: t.projectNames })),
    teamId: team.id,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  writeSession(session);
  return session;
}

export function updateSessionTeam(session, teamId) {
  if (!session) return null;
  const team = (session.teams || []).find((t) => t.id === teamId);
  if (!team) {
    const err = new Error('Not a member of that team');
    err.code = 'NOT_A_MEMBER';
    throw err;
  }
  const next = { ...session, teamId: team.id };
  writeSession(next);
  return next;
}

/** Re-hydrate team allowlists from DEMO_USERS (stale localStorage may lack projectNames). */
export function resolveTeamForAttach(session) {
  const team = assertCanAttach(session);
  if (Array.isArray(team.projectNames) && team.projectNames.length) {
    return team;
  }
  const user = findDemoUser(session.email);
  const fresh = user?.teams?.find((t) => t.id === session.teamId) || user?.teams?.[0];
  if (fresh?.projectNames?.length) {
    return {
      id: fresh.id,
      label: fresh.label,
      projectNames: [...fresh.projectNames],
    };
  }
  /** Last resort — never return empty allowlist (that injects nothing). */
  return {
    id: team.id || 'platform',
    label: team.label || 'Platform',
    projectNames: ['cortex-pitch'],
  };
}

/** Validate session + key + membership before Attach. */
export function assertCanAttach(session) {
  if (!session?.token) {
    const err = new Error('Sign in to attach team memory');
    err.code = 'UNAUTHENTICATED';
    throw err;
  }
  if (Date.now() > session.expiresAt) {
    clearSession();
    const err = new Error('Session expired — sign in again');
    err.code = 'SESSION_EXPIRED';
    throw err;
  }
  if (!session.apiKey) {
    const err = new Error('API key missing');
    err.code = 'API_KEY_INVALID';
    throw err;
  }
  const team = (session.teams || []).find((t) => t.id === session.teamId);
  if (!team) {
    const err = new Error('Not a member of the selected team');
    err.code = 'NOT_A_MEMBER';
    throw err;
  }
  return team;
}

export function filterFixtureForTeam(fixture, team) {
  const allow = new Set(team?.projectNames || []);
  let projects = (fixture.projects || []).filter((p) => allow.has(p.name));
  /** Empty allowlist used to return zero projects → Attach looked like a no-op. */
  if (!projects.length) {
    projects = (fixture.projects || []).filter((p) => p.name === 'cortex-pitch');
  }
  const names = new Set(projects.map((p) => p.name));
  const similarityData = (fixture.similarityData || []).filter(
    (s) => names.has(s.projectA) && names.has(s.projectB),
  );
  return { ...fixture, projects, similarityData };
}
