import { getGraphqlUrl } from './config.js';

export async function gql(query) {
  const res = await fetch(getGraphqlUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message || 'GraphQL error');
  return json.data;
}

/** @deprecated use loadExplorerGraphData for 1:1 graph parity */
export async function loadProjects() {
  const { projects } = await loadExplorerGraphData();
  return projects;
}

/**
 * Same dual query as vanilla explorer + similarities.
 * @param {number|null} [branchEntryCap]
 *   null/undefined = all entries with content;
 *   0 = one timestamp-only entry per branch (activity dates, no triangles);
 *   >0 = newest N with content
 * @param {string[]|null} [projectNames] when set, fetch only those projects (server-side)
 */
export async function loadExplorerGraphData(branchEntryCap = null, projectNames = null) {
  let entrySelection;
  if (branchEntryCap === 0) {
    entrySelection = 'entries(last: 1) { timestamp }';
  } else if (branchEntryCap == null) {
    entrySelection = 'entries { timestamp content }';
  } else {
    const n = Math.max(1, Math.floor(Number(branchEntryCap)) || 1);
    entrySelection = `entries(last: ${n}) { timestamp content }`;
  }

  const projectFields = `
    name
    description
    stats { totalBranches totalBranchEntries }
    branches { name ${entrySelection} }
    tacitKnowledge { title project tags dateCreated author content }
    relatedProjects
  `;

  const names = Array.isArray(projectNames) ? projectNames.filter(Boolean) : [];
  const [projResult, simResult] = await Promise.all([
    names.length === 1
      ? gql(`{ project(name: ${JSON.stringify(names[0])}) { ${projectFields} } }`).then((d) => ({
          projects: d.project ? [d.project] : [],
        }))
      : names.length > 1
        ? Promise.all(
            names.map((name) =>
              gql(`{ project(name: ${JSON.stringify(name)}) { ${projectFields} } }`).then((d) => d.project),
            ),
          ).then((list) => ({ projects: list.filter(Boolean) }))
        : gql(`{
            projects {
              ${projectFields}
            }
          }`),
    gql(`{ projectSimilarities(threshold: 0.3) { projectA projectB similarity basis } }`),
  ]);
  return {
    projects: projResult.projects || [],
    similarityData: simResult.projectSimilarities || [],
  };
}
