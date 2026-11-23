/**
 * Configuration constants for Local Cortex.
 * Writes go to ~/.local-cortex. Reads also see ~/.cursor-cortex when present.
 */

import path from 'path';
import {
  WRITE_ROOT,
  LEGACY_ROOT,
  getStorageRoot,
  getReadRoots,
} from '../lib/storage-roots.js';

export const STORAGE_ROOT = WRITE_ROOT;
export const LEGACY_STORAGE_ROOT = LEGACY_ROOT;

export { getStorageRoot, getReadRoots };

export const STORAGE_PATHS = {
  knowledge: path.join(STORAGE_ROOT, 'knowledge'),
  context: path.join(STORAGE_ROOT, 'context'),
  branchNotes: path.join(STORAGE_ROOT, 'branch_notes'),
  checklists: path.join(STORAGE_ROOT, 'checklists'),
  tacitKnowledge: path.join(STORAGE_ROOT, 'knowledge'),
  embeddings: path.join(STORAGE_ROOT, 'embeddings'),
  criticalThinking: path.join(STORAGE_ROOT, 'critical_thinking'),
};

export const SERVER_CONFIG = {
  name: 'local-cortex',
  version: '2.0.0-local.0',
  capabilities: {
    tools: {},
  },
};

export const VECTOR_CONFIG = {
  defaultSimilarityThreshold: 0.4,
  maxResults: 10,
  embeddingModel: 'universal-sentence-encoder',
};

export const DEFAULTS = {
  branchName: 'main',
  projectName: 'default-project',
  similarityThreshold: 0.4,
};
