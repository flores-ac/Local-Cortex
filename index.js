#!/usr/bin/env node

// MUST be first: keep stdout clean for MCP JSON-RPC (see mcp-stdio-guard.mjs).
import './mcp-stdio-guard.mjs';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import AdmZip from 'adm-zip';
import { notifyCortexDemoBridge } from './demo-bridge-notify.mjs';
import {
  getStorageRoot,
  getLegacyStorageRoot,
  getReadRoots,
  ensureWriteLayout,
  legacyStoreExists,
} from './lib/storage-roots.js';

/** Map a write-root path to the same relative path under legacy, or null. */
function legacyTwinPath(filePath) {
  const writeRoot = getStorageRoot();
  const prefix = writeRoot.endsWith(path.sep) ? writeRoot : writeRoot + path.sep;
  if (filePath !== writeRoot && !filePath.startsWith(prefix)) return null;
  return getLegacyStorageRoot() + filePath.slice(writeRoot.length);
}

/** Read local path; if missing, fall back to the same relative path under ~/.cursor-cortex. */
async function storageReadFile(filePath, encoding = 'utf8') {
  try {
    return await fs.readFile(filePath, encoding);
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
    const legacy = legacyTwinPath(filePath);
    if (!legacy) throw e;
    return await fs.readFile(legacy, encoding);
  }
}

async function storageAccess(filePath) {
  try {
    await fs.access(filePath);
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
    const legacy = legacyTwinPath(filePath);
    if (!legacy) throw e;
    await fs.access(legacy);
  }
}

/** Stat local path; if missing, fall back to legacy twin. */
async function storageStat(filePath) {
  try {
    return await fs.stat(filePath);
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
    const legacy = legacyTwinPath(filePath);
    if (!legacy) throw e;
    return await fs.stat(legacy);
  }
}

/** Merge directory listings across local + legacy (local names win). */
async function storageReaddir(dirPath, options) {
  const writeRoot = getStorageRoot();
  const prefix = writeRoot.endsWith(path.sep) ? writeRoot : writeRoot + path.sep;
  const underWrite = dirPath === writeRoot || dirPath.startsWith(prefix);
  if (!underWrite) {
    return fs.readdir(dirPath, options);
  }
  const seen = new Map();
  for (const root of getReadRoots()) {
    const mapped = root + dirPath.slice(writeRoot.length);
    try {
      const entries = await fs.readdir(mapped, options);
      for (const ent of entries) {
        const name = typeof ent === 'string' ? ent : ent.name;
        if (!seen.has(name)) seen.set(name, ent);
      }
    } catch {
      /* missing in this root */
    }
  }
  return [...seen.values()];
}

// Lazy-load embeddings so MCP can handshake even if TensorFlow is slow/unavailable.
let embeddingsModulePromise = null;
function loadEmbeddingsModule() {
  if (!embeddingsModulePromise) {
    embeddingsModulePromise = import('./embeddings-cpu.js').catch((err) => {
      embeddingsModulePromise = null;
      console.error('Embeddings module unavailable:', err.message);
      throw err;
    });
  }
  return embeddingsModulePromise;
}
async function generateEmbedding(...args) {
  const mod = await loadEmbeddingsModule();
  return mod.generateEmbedding(...args);
}
async function storeEmbedding(...args) {
  const mod = await loadEmbeddingsModule();
  return mod.storeEmbedding(...args);
}
async function findSimilarDocuments(...args) {
  const mod = await loadEmbeddingsModule();
  return mod.findSimilarDocuments(...args);
}
async function isModelAvailable() {
  try {
    const mod = await loadEmbeddingsModule();
    return mod.isModelAvailable();
  } catch {
    return false;
  }
}

// Initialize the server
const server = new Server(
  {
    name: 'local-cortex',
    version: '2.0.0-local.0',
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

// Define available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'update_branch_note',
        description: 'Update the running note for the current branch with a new change entry',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            message: { type: 'string', description: 'Description of the changes made' },
          },
          required: ['branchName', 'projectName', 'message'],
        },
        directStringInput: {
          paramName: 'message',
          defaultParams: {
            branchName: 'main',
            projectName: 'default-project'
          }
        }
      },
      {
        name: 'add_commit_separator',
        description: 'Add a commit separator to the branch note with commit metadata',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            commitHash: { type: 'string', description: 'Git commit hash' },
            commitMessage: { type: 'string', description: 'Git commit message' },
          },
          required: ['branchName', 'projectName', 'commitHash', 'commitMessage'],
        }
      },
      {
        name: 'read_branch_notes',
        description: 'Read branch notes. Default is the full file unchanged, including COMMIT separators. Pass mode=uncommitted or uncommittedOnly=true for work since the last commit. Pass beforeDate, afterDate, or commitHash to filter a date range or commit.',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            mode: { type: 'string', enum: ['raw', 'uncommitted'], description: 'raw (default): entire file unchanged. uncommitted: entries after the last COMMIT separator.' },
            commitHash: { type: 'string', description: 'Filter to show notes for a specific commit (by hash).' },
            beforeDate: { type: 'string', description: 'Filter to show notes before this date (YYYY-MM-DD).' },
            afterDate: { type: 'string', description: 'Filter to show notes after this date (YYYY-MM-DD).' },
            uncommittedOnly: { type: 'boolean', description: 'Show only uncommitted work (notes after the last commit separator). Defaults to false.' },
          },
          required: ['branchName', 'projectName'],
        }
      },
      {
        name: 'update_context_file',
        description: 'Update the context file with information about the feature, pipeline, or project',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            pipelineName: { type: 'string', description: 'Name of the pipeline (required when scope is pipeline)' },
            title: { type: 'string', description: 'Title of the feature, pipeline, or project' },
            description: { type: 'string', description: 'Description of what the feature, pipeline, or project does' },
            schedule: { type: 'string', description: 'Pipeline schedule (for pipeline scope)' },
            dependencies: { type: 'string', description: 'Pipeline dependencies (for pipeline scope)' },
            relatedBranches: { type: 'array', description: 'Related branches (for pipeline scope)' },
            additionalInfo: { type: 'string', description: 'Any additional information to include' },
            relatedProjects: { type: 'array', description: 'List of related projects' },
            deploymentInstructions: { type: 'string', description: 'Deployment instructions and references (avoid secrets - use references to files/commands)' },
            scope: { type: 'string', description: 'Context scope: "project" for shared project context, "branch" for branch-specific context, "pipeline" for pipeline-specific context', enum: ['project', 'branch', 'pipeline'] },
          },
          required: ['branchName', 'projectName', 'title', 'description'],
        },
      },
      {
        name: 'read_project_context',
        description: 'Read project context file (branch-agnostic, shared across all branches)',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            currentProject: { type: 'string', description: 'Name of the current project (for cross-project warning)' },
          },
          required: ['projectName'],
        },
      },
      {
        name: 'read_branch_context',
        description: 'Read branch-specific context file (current branch context only)',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            currentProject: { type: 'string', description: 'Name of the current project (for cross-project warning)' },
          },
          required: ['branchName', 'projectName'],
        },
      },
      {
        name: 'read_pipeline_context',
        description: 'Read pipeline-specific context file',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            pipelineName: { type: 'string', description: 'Name of the pipeline' },
            currentProject: { type: 'string', description: 'Name of the current project (for cross-project warning)' },
          },
          required: ['projectName', 'pipelineName'],
        },
      },
      {
        name: 'list_context_files',
        description: 'List all context files for a project or across all projects',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            listAll: { type: 'boolean', description: 'List all context files across all projects' },
            currentProject: { type: 'string', description: 'Name of the current project (for cross-project indicators)' },
          },
          required: ['projectName'],
        },
      },
      {
        name: 'generate_commit_message',
        description: 'Generate a commit message based on the branch note without making the commit',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            jiraTicket: { type: 'string', description: 'Optional Jira ticket ID to include' },
          },
          required: ['branchName', 'projectName'],
        },
      },
      {
        name: 'generate_embeddings',
        description: 'Generate or regenerate vector embeddings for all Cursor-Cortex knowledge files (tacit knowledge, branch notes, context files). Enables semantic search across entire knowledge base.',
        inputSchema: {
          type: 'object',
          properties: {
            forceRegenerate: { type: 'boolean', description: 'Regenerate embeddings even if they already exist (default: false)' },
            verbose: { type: 'boolean', description: 'Show detailed processing information (default: true)' },
            projectName: { type: 'string', description: 'Optional: generate embeddings for specific project only (not yet implemented)' },
          },
          required: [],
        },
      },
      {
        name: 'create_tacit_knowledge',
        description: 'Create a tacit knowledge document based on the Cursor-Cortex template',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Concise descriptive title of the knowledge' },
            author: { type: 'string', description: 'Name of knowledge contributor' },
            projectName: { type: 'string', description: 'Project name' },
            branchName: { type: 'string', description: 'Branch name if relevant' },
            tags: { type: 'string', description: 'Comma-separated keywords' },
            problemStatement: { type: 'string', description: 'Describe the problem or situation that required expertise' },
            environment: { type: 'string', description: 'Describe relevant environmental factors: system state, configurations, versions, etc.' },
            constraints: { type: 'string', description: 'List any limitations or constraints that influenced the approach' },
            approach: { type: 'string', description: 'Explain the approach taken to solve the problem' },
            outcome: { type: 'string', description: 'Describe the result of applying this knowledge' },
            relatedDocumentation: { type: 'string', description: 'Links to related documentation, tickets, or resources' },
          },
          required: ['title', 'author', 'projectName', 'problemStatement', 'approach', 'outcome'],
        },
        directStringInput: {
          paramName: 'title',
          defaultParams: {
            author: 'User',
            projectName: 'default-project',
            problemStatement: 'No problem statement provided',
            approach: 'No approach provided',
            outcome: 'No outcome provided'
          }
        }
      },
      {
        name: 'create_completion_checklist',
        description: 'Create a project completion checklist using the Cursor-Cortex template',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Project name' },
            featureName: { type: 'string', description: 'Name of the feature or module' },
            owner: { type: 'string', description: 'Person responsible for completing this checklist' },
            requirements: { type: 'string', description: 'Key requirements that need to be met' },
            objectives: { type: 'string', description: 'Main objectives of this feature' },
            testCriteria: { type: 'string', description: 'Criteria for successful testing' },
            knowledgeItems: { type: 'string', description: 'List of knowledge items that should be documented' },
            jiraTicket: { type: 'string', description: 'Associated Jira ticket ID' },
          },
          required: ['projectName', 'featureName', 'owner', 'requirements', 'objectives'],
        },
        directStringInput: {
          paramName: 'featureName',
          defaultParams: {
            projectName: 'default-project',
            owner: 'User',
            requirements: 'No requirements provided',
            objectives: 'No objectives provided'
          }
        }
      },
      {
        name: 'read_checklist',
        description: 'Read a completion checklist for the project',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            checklistName: { type: 'string', description: 'Name of the checklist (or \'list\' to see all available checklists)' },
          },
          required: ['projectName']
        }
      },
      {
        name: 'update_checklist',
        description: 'Update checklist items based on branch context and progress',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            checklistName: { type: 'string', description: 'Name of the checklist to update' },
            itemPath: { type: 'string', description: 'Path to the item to update (e.g., \'Requirements.1\' for the first requirement)' },
            status: { type: 'boolean', description: 'New status of the item (true = completed, false = not completed)' },
            autoUpdate: { type: 'boolean', description: 'Automatically update based on branch context and notes' },
            branchName: { type: 'string', description: 'Name of the branch to use for auto-update (defaults to \'main\')' }
          },
          required: ['projectName', 'checklistName']
        }
      },
      {
        name: 'sign_off_checklist',
        description: 'Sign off on a completed checklist item',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            checklistName: { type: 'string', description: 'Name of the checklist to sign off' },
            signOffItem: { type: 'string', description: 'Which item to sign off (Implementation, Testing, Knowledge, Approval)' },
            signatureName: { type: 'string', description: 'Name of the person signing off' }
          },
          required: ['projectName', 'checklistName', 'signOffItem', 'signatureName']
        }
      },
      {
        name: 'read_tacit_knowledge',
        description: 'Read tacit knowledge documents with optional semantic search - supports exact filename access, text search, or vector-based semantic search for concept retrieval',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project' },
            documentName: { type: 'string', description: 'EXACT filename from list (use "list" first to see available filenames, e.g., "2025-06-23-My_Document.md")' },
            searchTerm: { type: 'string', description: 'Search query - works with both text search and semantic search' },
            searchTags: { type: 'string', description: 'Tags to filter documents by (comma-separated)' },
            crossProject: { type: 'boolean', description: 'Whether to search across all projects' },
            semanticSearch: { type: 'boolean', description: 'Enable vector-based semantic search for concept-based retrieval (default: true)' },
            similarityThreshold: { type: 'number', description: 'Minimum similarity threshold for semantic search results 0.0-1.0 (default: 0.4)' }
          },
          required: ['projectName']
        }
      },
      {
        name: 'search_branch_notes',
        description: 'Search branch notes across projects with semantic search - find development insights, problem-solving journeys, and decision contexts',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project (or "all" to search across all projects)' },
            searchTerm: { type: 'string', description: 'Search query - finds relevant development notes, debugging sessions, and decisions' },
            branchName: { type: 'string', description: 'Optional: specific branch to search' },
            semanticSearch: { type: 'boolean', description: 'Enable vector-based semantic search for concept-based retrieval (default: true)' },
            similarityThreshold: { type: 'number', description: 'Minimum similarity threshold for semantic search results 0.0-1.0 (default: 0.4)' },
            dateRange: { type: 'string', description: 'Optional date range filter (YYYY-MM-DD,YYYY-MM-DD)' },
            maxResults: { type: 'number', description: 'Maximum number of results to return (default: 30)' },
            sortBy: { type: 'string', description: 'Order results: "relevance" (default, by similarity/matches) or "recent" (by branch note file modification time, newest first)' }
          },
          required: ['searchTerm']
        }
      },
      {
        name: 'archive_branch_note',
        description: 'Archive branch notes for a project',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            archiveDate: { type: 'string', description: 'Date for the archive in YYYY-MM-DD format' },
          },
          required: ['branchName', 'projectName'],
        },
      },
      {
        name: 'clear_branch_note',
        description: 'Clear branch notes for a project, optionally creating an archive first',
        inputSchema: {
          type: 'object',
          properties: {
            branchName: { type: 'string', description: 'Name of the branch' },
            projectName: { type: 'string', description: 'Name of the project' },
            createArchive: { type: 'boolean', description: 'Whether to create an archive before clearing (default: true)' },
            keepHeader: { type: 'boolean', description: 'Whether to keep the branch note header (default: true)' },
          },
          required: ['branchName', 'projectName'],
        },
      },
      {
        name: 'list_all_branch_notes',
        description: 'List all branch notes across all projects, grouped by branch with priority order (main, stage, then alphabetically). Use maxItems to only include the most recently modified note files (reduces noise).',
        inputSchema: {
          type: 'object',
          properties: {
            currentProject: { type: 'string', description: 'Name of the current project (for highlighting)' },
            includeEmpty: { type: 'boolean', description: 'Whether to include branches with no content (default: false)' },
            maxItems: { type: 'number', description: 'Optional: keep only this many branch note files, newest-by-mtime first (omit = list all)' },
          },
          required: [],
        },
      },
      {
        name: 'comprehensive_knowledge_search',
        description: 'Unified search across Local Cortex knowledge (branch notes, tacit knowledge, context, optional archives). Semantic-first when embeddings are available; otherwise multi-token text match. Prefer projectName to avoid cross-project noise.',
        inputSchema: {
          type: 'object',
          properties: {
            searchTerm: { type: 'string', description: 'Search query - finds relevant content across all knowledge types' },
            semanticSearch: { type: 'boolean', description: 'Use semantic search for concept-based retrieval (default: true)' },
            similarityThreshold: { type: 'number', description: 'Minimum similarity threshold for semantic search results (0.0-1.0, default: 0.55)' },
            includeArchives: { type: 'boolean', description: 'Include archived content in search (default: false)' },
            maxResults: { type: 'number', description: 'Maximum number of results to return (default: 10)' },
            fileTypes: { type: 'string', description: 'Filter by file types: "branch_notes", "tacit_knowledge", "context", "archives", or "all" (default: "all")' },
            projectName: { type: 'string', description: 'Optional: limit search to specific project (strongly recommended)' },
          },
          required: ['searchTerm'],
        },
      },
      {
        name: 'timeline_reconstruction',
        description: 'Phase 2.2: Timeline Reconstruction Tool - Extracts chronological timeline data from branch notes and commit separators for reality sync analysis. OPTIMIZED: Now shows titles only for better performance and readability. Smart date filtering with shortcuts available. Returns scalable timeline with titles instead of full content.',
        inputSchema: {
          type: 'object',
          properties: {
            projectName: { type: 'string', description: 'Name of the project to analyze (optional - if not provided, analyzes all projects across entire knowledge base)' },
            branchName: { type: 'string', description: 'Specific branch to analyze (optional - if not provided, analyzes all branches within specified or all projects)' },
            dateRange: { type: 'string', description: 'Date range filter in format "YYYY-MM-DD,YYYY-MM-DD" or shortcuts: "7d", "30d", "90d" for recent periods. Default: last 90 days if no filter specified.' },
            includeCommits: { type: 'boolean', description: 'Include commit separators in timeline (default: true)' },
            includeEntries: { type: 'boolean', description: 'Include branch note entries in timeline (default: true)' },
            showFullTimeline: { type: 'boolean', description: 'Show full timeline without date limits (default: false for performance)' },
          },
          required: [],
        },
      },
      {
        name: 'request_critical_thinking_space',
        description: 'Create a new critical thinking analysis workspace using Six Thinking Hats methodology. This starts a multi-step systematic analysis process that enforces completion of all six perspectives before allowing final decisions. Returns an analysis ID for tracking progress.',
        inputSchema: {
          type: 'object',
          properties: {
            topic: { type: 'string', description: 'The topic, decision, or problem to analyze from multiple perspectives' },
            projectName: { type: 'string', description: 'Name of the project for context' },
            context: { type: 'string', description: 'Additional context or background information (optional)' },
            analysisId: { type: 'string', description: 'Optional custom analysis ID (auto-generated if not provided)' },
          },
          required: ['topic', 'projectName'],
        },
      },
      {
        name: 'check_critical_thinking_status',
        description: 'Check the completion status of a critical thinking analysis. Shows which Six Thinking Hats perspectives are complete and which are missing. Prevents rushed decisions by clearly showing incomplete analysis.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to check status for' },
            projectName: { type: 'string', description: 'Name of the project' },
          },
          required: ['analysisId', 'projectName'],
        },
      },
      {
        name: 'request_thinking_guidance',
        description: 'Request Six Thinking Hats guidance for a specific perspective before analysis. Shows thinking prompts and questions to guide proper analysis approach. Must be called BEFORE add_perspective for that hat color.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to request guidance for' },
            projectName: { type: 'string', description: 'Name of the project' },
            perspective: { type: 'string', description: 'The thinking hat perspective to get guidance for', enum: ['white', 'red', 'black', 'yellow', 'green', 'blue'] },
          },
          required: ['analysisId', 'projectName', 'perspective'],
        },
      },
      {
        name: 'add_perspective',
        description: 'Add a specific Six Thinking Hats perspective analysis to critical thinking workspace. REQUIRES calling request_thinking_guidance first for this perspective - will fail if guidance not requested.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to add perspective to' },
            projectName: { type: 'string', description: 'Name of the project' },
            perspective: { type: 'string', description: 'The thinking hat perspective', enum: ['white', 'red', 'black', 'yellow', 'green', 'blue'] },
            analysis: { type: 'string', description: 'The detailed analysis for this perspective' },
          },
          required: ['analysisId', 'projectName', 'perspective', 'analysis'],
        },
      },
      {
        name: 'request_synthesis_space',
        description: 'Load all Six Thinking Hats perspectives into synthesis workspace and start stepped synthesis process. REQUIRES all 6 perspectives to be completed first. Sets up synthesis semaphore for systematic integration.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to start synthesis for' },
            projectName: { type: 'string', description: 'Name of the project' },
          },
          required: ['analysisId', 'projectName'],
        },
      },
      {
        name: 'request_synthesis_step_guidance',
        description: 'Request detailed guidance for a specific synthesis step. Shows prompts and questions to guide proper synthesis step completion. Must be called BEFORE complete_synthesis_step for that step.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to request synthesis guidance for' },
            projectName: { type: 'string', description: 'Name of the project' },
            step: { type: 'string', description: 'The synthesis step to get guidance for', enum: ['conflict_identification', 'priority_weighting', 'integration', 'recommendation_generation', 'implementation_planning'] },
          },
          required: ['analysisId', 'projectName', 'step'],
        },
      },
      {
        name: 'complete_synthesis_step',
        description: 'Complete a specific synthesis step and update the synthesis process. REQUIRES calling request_synthesis_step_guidance first for this step - will fail if guidance not requested.',
        inputSchema: {
          type: 'object',
          properties: {
            analysisId: { type: 'string', description: 'The analysis ID to complete synthesis step for' },
            projectName: { type: 'string', description: 'Name of the project' },
            step: { type: 'string', description: 'The synthesis step to complete', enum: ['conflict_identification', 'priority_weighting', 'integration', 'recommendation_generation', 'implementation_planning'] },
            analysis: { type: 'string', description: 'The completed analysis for this synthesis step' },
          },
          required: ['analysisId', 'projectName', 'step', 'analysis'],
        },
      },
      {
        name: 'generate_context_zip',
        description: 'Package Cursor-Cortex knowledge into a portable ZIP archive for sharing between users and environments',
        inputSchema: {
          type: 'object',
          properties: {
            outputPath: { type: 'string', description: 'Path where the ZIP file should be created (e.g., ./shared-context.zip)' },
            projectNames: { type: 'array', items: { type: 'string' }, description: 'Array of project names to include (optional - if not provided, includes all projects)' },
            includeTypes: { type: 'array', items: { type: 'string' }, description: 'Data types to include: branch-notes, context, tacit-knowledge, checklists, embeddings (default: all except embeddings)' },
            includeBranches: { type: 'array', items: { type: 'string' }, description: 'Specific branch names to include (optional - if not provided, includes all branches)' },
            description: { type: 'string', description: 'Description of what this context package contains' },
          },
          required: ['outputPath'],
        },
      },
      {
        name: 'unpack_context',
        description:
          'Import shared context package into Cursor-Cortex storage. Identical files (same content) are always skipped. For real conflicts: merge (default), replace, or skip.',
        inputSchema: {
          type: 'object',
          properties: {
            zipPath: { type: 'string', description: 'Path to the context ZIP file to import' },
            previewOnly: { type: 'boolean', description: 'If true, only show what would be imported without making changes (default: false)' },
            conflictStrategy: {
              type: 'string',
              description:
                'How to handle conflicts when content differs: merge (default), replace, skip. Identical files are always skipped.',
              enum: ['merge', 'replace', 'skip'],
            },
            createBackup: { type: 'boolean', description: 'Create backup before import (default: true)' },
          },
          required: ['zipPath'],
        },
      },
      {
        name: 'graphql_knowledge_query',
        description: 'Query the GraphQL Knowledge Hub API for structured knowledge discovery, project graph traversal, pipeline exploration, and cross-project relationship analysis. Requires the GraphQL server to be running (node graphql/server.cjs).',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'GraphQL query string (e.g., "{ projects { name relatedProjects } }" or "{ projectGraph(name: \\"cursor-cortex\\", maxDepth: 2) { project { name description } depth via } }")',
            },
            variables: {
              type: 'object',
              description: 'Optional GraphQL variables as JSON object',
            },
            endpoint: {
              type: 'string',
              description: 'GraphQL endpoint URL (defaults to http://localhost:4000/graphql)',
            },
          },
          required: ['query'],
        },
      },
    ],
  };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    console.log('----------------------------------------');
    console.log(`CallToolRequestSchema handler called at ${new Date().toISOString()}`);
    
    if (!request.params) {
      console.error('ERROR: request.params is undefined or null');
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Error: Request parameters are missing or invalid',
          },
        ],
      };
    }
    
    // Extract tool name
    const name = request.params.name;
    console.log('Tool name:', name);
    
    if (!name) {
      console.error('ERROR: Tool name is missing');
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Error: Tool name is missing',
          },
        ],
      };
    }
    
    // Define direct string handling for each tool type
    const directStringHandlers = {
      'create_tacit_knowledge': {
        paramName: 'title',
        defaultParams: {
          author: 'User',
          projectName: 'default-project',
          problemStatement: 'No problem statement provided',
          approach: 'No approach provided',
          outcome: 'No outcome provided'
        }
      },
      'create_completion_checklist': {
        paramName: 'featureName',
        defaultParams: {
          projectName: 'default-project',
          owner: 'User',
          requirements: 'No requirements provided',
          objectives: 'No objectives provided'
        }
      },
      'update_branch_note': {
        paramName: 'message',
        defaultParams: {
          branchName: 'main',
          projectName: 'default-project'
        }
      }
    };
    
    // Get and log the raw arguments
    const rawArgs = request.params.arguments;
    console.log('Raw arguments type:', typeof rawArgs);
    console.log('Raw arguments value:', JSON.stringify(rawArgs));
    
    // Improved approach to handle arguments
    let toolArgs = {};
    
    if (typeof rawArgs === 'object' && rawArgs !== null) {
      // Already an object, use directly
      toolArgs = rawArgs;
      console.log('Using arguments as object directly');
    } else if (typeof rawArgs === 'string') {
      console.log('Arguments received as string:', rawArgs);
      
      // First, try to parse as JSON if it looks like JSON
      if ((rawArgs.startsWith('{') && rawArgs.endsWith('}')) || 
          (rawArgs.startsWith('[') && rawArgs.endsWith(']')) ||
          (rawArgs.startsWith('"') && rawArgs.endsWith('"'))) {
        try {
          const parsed = JSON.parse(rawArgs);
          console.log('Successfully parsed string as JSON, result type:', typeof parsed);
          
          // If we parsed a string from a JSON string, check if it's actually JSON again
          if (typeof parsed === 'string' && 
             (parsed.startsWith('{') && parsed.endsWith('}') || 
              parsed.startsWith('[') && parsed.endsWith(']'))) {
            try {
              const doubleUnwrapped = JSON.parse(parsed);
              console.log('Successfully parsed double-wrapped JSON');
              toolArgs = doubleUnwrapped;
            } catch (error) {
              console.error('Failed to parse double-wrapped JSON:', error.message);
              toolArgs = parsed;
            }
          } else {
            toolArgs = parsed;
          }
        } catch (error) {
          console.error('Failed to parse string as JSON:', error.message);
          
          // If parsing fails and tool has a direct string handler, use that
          if (directStringHandlers[name]) {
            const { paramName, defaultParams } = directStringHandlers[name];
            toolArgs = { ...defaultParams, [paramName]: rawArgs };
            console.log(`Using direct string input for parameter "${paramName}" with value:`, rawArgs);
          } else {
            console.log(`Tool "${name}" doesn't support direct string input but received string:`, rawArgs);
            toolArgs = {};
          }
        }
      } else {
        // Plain string not in JSON format - use direct string handler if available
        if (directStringHandlers[name]) {
          const { paramName, defaultParams } = directStringHandlers[name];
          toolArgs = { ...defaultParams, [paramName]: rawArgs };
          console.log(`Using direct string input for parameter "${paramName}" with value:`, rawArgs);
        } else {
          console.log(`Tool "${name}" doesn't support direct string input but received string:`, rawArgs);
          toolArgs = {};
        }
      }
    } else {
      // Neither object nor string, create an empty object
      toolArgs = {};
      console.log('Arguments are neither object nor string, using empty object');
    }
    
    console.log('Final arguments:', JSON.stringify(toolArgs));

    notifyCortexDemoBridge(name, { ...toolArgs });

    // Use the processed arguments for the rest of the function
    // getStorageRoot / storageReadFile / storageAccess / storageReaddir:
    // writes → ~/.local-cortex; reads fall back to ~/.cursor-cortex.

    // Get path to branch note file (always under the write root)
    function getBranchNotePath(projectName, branchName) {
      const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
      const safeBranchName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_');
      return path.join(getStorageRoot(), 'branch_notes', safeProjectName, `${safeBranchName}.md`);
    }
    
    // Get path to branch note archive file
    function getBranchNoteArchivePath(projectName, branchName, archiveDate) {
      const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
      const safeBranchName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_');
      const archiveFileName = `${safeBranchName}_${archiveDate.replace(/-/g, '')}.md`;
      return path.join(getStorageRoot(), 'branch_notes', safeProjectName, 'archives', archiveFileName);
    }
    
    // Get list of archives for a branch (currently unused but kept for future use)
    // async function getBranchNoteArchives(projectName, branchName) {
    //   const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
    //   const safeBranchName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_');
    //   const archiveDir = path.join(getStorageRoot(), 'branch_notes', safeProjectName, 'archives');
    //   
    //   try {
    //     await storageAccess(archiveDir);
    //   } catch (error) {
    //     // Archives directory doesn't exist yet
    //     return [];
    //   }
    //   
    //   const files = await storageReaddir(archiveDir);
    //   return files.filter(file => file.startsWith(`${safeBranchName}_`) && file.endsWith('.md'))
    //     .map(file => {
    //       const dateStr = file.slice(safeBranchName.length + 1, -3);
    //       const year = dateStr.slice(0, 4);
    //       const month = dateStr.slice(4, 6);
    //       const day = dateStr.slice(6, 8);
    //       return {
    //         fileName: file,
    //         date: `${year}-${month}-${day}`,
    //         path: path.join(archiveDir, file)
    //       };
    //     })
    //     .sort((a, b) => b.date.localeCompare(a.date)); // Newest first
    // }
    
    // Get path to context file
    function getContextFilePath(projectName, branchName, scope = 'branch', pipelineName = null) {
      const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
      const safeBranchName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_');
      
      if (scope === 'project') {
        // Smart hybrid: default to shared project context
        return path.join(getStorageRoot(), 'context', safeProjectName, 'project_context.md');
      } else if (scope === 'pipeline') {
        // Pipeline-specific context
        const safePipelineName = pipelineName ? pipelineName.replace(/[^a-zA-Z0-9-_]/g, '_') : 'default';
        return path.join(getStorageRoot(), 'context', safeProjectName, `pipeline_${safePipelineName}_context.md`);
      } else {
        // Branch-specific context (legacy format maintained for backward compatibility)
        return path.join(getStorageRoot(), 'context', safeProjectName, `${safeBranchName}_context.md`);
      }
    }

    // Get all context files for a project
    async function listContextFiles(projectName) {
      const contextDir = path.join(getStorageRoot(), 'context', projectName.replace(/[^a-zA-Z0-9-_]/g, '_'));
      try {
        const files = await storageReaddir(contextDir);
        return files.filter(file => file.endsWith('_context.md'));
      } catch (error) {
        if (error.code === 'ENOENT') {
          return [];
        }
        throw error;
      }
    }

    // Get all context projects
    async function getAllContextProjects() {
      const contextRoot = path.join(getStorageRoot(), 'context');
      try {
        const dirs = await storageReaddir(contextRoot);
        return dirs;
      } catch (error) {
        if (error.code === 'ENOENT') {
          return [];
        }
        throw error;
      }
    }

    // Check if context file is from a different project than current
    function isExternalContextFile(currentProject, fileProject) {
      return currentProject !== fileProject && currentProject !== 'all';
    }

    // Ensure write-root directory exists.
    // Do NOT use storageAccess here: that succeeds when the dir only exists under
    // legacy ~/.cursor-cortex, then fs.writeFile fails on the missing local path.
    async function ensureDirectoryExists(filePath) {
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });
    }

    // Format current date and time
    function getFormattedDateTime() {
      return new Date().toISOString().replace('T', ' ').substring(0, 19);
    }

    // Extract latest entry from branch note (currently unused but kept for future use)
    // async function getLatestBranchNoteEntry(filePath) {
    //   try {
    //     const content = await storageReadFile(filePath, 'utf-8');
    //     const entries = content.split('## ').filter(Boolean);
    //     if (entries.length > 0) {
    //       const latestEntry = entries[entries.length - 1];
    //       const lines = latestEntry.split('\n').slice(1).filter(line => line.trim() !== '');
    //       return lines.join(' ');
    //     }
    //     return null;
    //   } catch (error) {
    //     if (error.code === 'ENOENT') {
    //       return null;
    //     }
    //     throw error;
    //   }
    // }

    // Generate final analysis when all perspectives are complete
    async function generateFinalAnalysis(semaphore, analysisDir) {
      try {
        const perspectives = ['white', 'red', 'black', 'yellow', 'green', 'blue'];
        let finalAnalysis = `# Critical Thinking Analysis: ${semaphore.topic}

**Project:** ${semaphore.projectName}  
**Analysis ID:** ${semaphore.analysisId}  
**Created:** ${new Date(semaphore.createdAt).toLocaleString()}  
**Completed:** ${new Date(semaphore.completedAt).toLocaleString()}

## Topic
${semaphore.topic}

## Context
${semaphore.context || 'No additional context provided.'}

---

# Six Thinking Hats Analysis

`;

        // Read and include each perspective
        for (const perspective of perspectives) {
          try {
            const perspectiveFile = path.join(analysisDir, `${perspective}_hat.md`);
            const content = await storageReadFile(perspectiveFile, 'utf8');
            // Extract just the analysis section
            const analysisSection = content.split('## Analysis')[1];
            if (analysisSection) {
              const hatEmojis = {
                white: '🤍',
                red: '❤️', 
                black: '🖤',
                yellow: '💛',
                green: '💚',
                blue: '💙'
              };
              const hatNames = {
                white: 'White Hat - Facts & Data',
                red: 'Red Hat - Emotions & Intuition',
                black: 'Black Hat - Caution & Problems',
                yellow: 'Yellow Hat - Benefits & Optimism', 
                green: 'Green Hat - Creativity & Alternatives',
                blue: 'Blue Hat - Process & Next Steps'
              };
              finalAnalysis += `## ${hatEmojis[perspective]} ${hatNames[perspective]}

${analysisSection.split('---')[0].trim()}

`;
            }
          } catch (error) {
            console.error(`Error reading ${perspective} hat analysis:`, error.message);
          }
        }
        
        finalAnalysis += `---

## Summary

This comprehensive Six Thinking Hats analysis provides multiple perspectives on: "${semaphore.topic}"

All required perspectives have been systematically documented:
- 🤍 **Facts & Data** (White Hat)
- ❤️ **Emotions & Intuition** (Red Hat)  
- 🖤 **Caution & Problems** (Black Hat)
- 💛 **Benefits & Optimism** (Yellow Hat)
- 💚 **Creativity & Alternatives** (Green Hat)
- 💙 **Process & Next Steps** (Blue Hat)

**Decision makers can now proceed with confidence having considered all angles.**

---
*Generated by Cursor-Cortex Critical Thinking Analysis System*
*Completed: ${new Date(semaphore.completedAt).toLocaleString()}*
`;

        return finalAnalysis;
      } catch (error) {
        console.error('Error generating final analysis:', error.message);
        return `# Critical Thinking Analysis: ${semaphore.topic}

**Error generating comprehensive analysis:** ${error.message}

Please check individual perspective files in the analysis directory.
`;
      }
    }

    /**
     * Generate comprehensive synthesis integrating all Six Thinking Hats perspectives
     */
    async function generateComprehensiveSynthesis(semaphore, perspectives) {
      const synthesis = `# Critical Thinking Synthesis: ${semaphore.topic}

**Project:** ${semaphore.projectName}  
**Analysis ID:** ${semaphore.analysisId}  
**Synthesis Completed:** ${new Date().toISOString()}

## Executive Summary

This synthesis integrates all Six Thinking Hats perspectives into a unified, comprehensive analysis and recommendation for: "${semaphore.topic}"

---

## Integrated Perspective Analysis

### 🤍 **Facts & Data Foundation** (White Hat Insights)
${extractKeyInsights(perspectives.white_hat, 'factual information, data points, and objective evidence')}

### ❤️ **Emotional & Intuitive Factors** (Red Hat Insights)  
${extractKeyInsights(perspectives.red_hat, 'emotional considerations, gut feelings, and intuitive concerns')}

### 🖤 **Risk Assessment & Critical Evaluation** (Black Hat Insights)
${extractKeyInsights(perspectives.black_hat, 'potential problems, risks, and critical concerns')}

### 💛 **Benefits & Value Proposition** (Yellow Hat Insights)
${extractKeyInsights(perspectives.yellow_hat, 'positive outcomes, benefits, and value creation opportunities')}

### 💚 **Creative Solutions & Alternatives** (Green Hat Insights)
${extractKeyInsights(perspectives.green_hat, 'innovative approaches, creative alternatives, and novel solutions')}

### 💙 **Process & Implementation Strategy** (Blue Hat Insights)
${extractKeyInsights(perspectives.blue_hat, 'systematic approaches, process considerations, and next steps')}

---

## Synthesis Framework

### Conflict Resolution
The analysis reveals several key tensions that require resolution:

**Primary Conflicts Identified:**
- Risk concerns (Black Hat) vs. Benefit opportunities (Yellow Hat)
- Emotional factors (Red Hat) vs. Factual evidence (White Hat)  
- Creative alternatives (Green Hat) vs. Process constraints (Blue Hat)

**Resolution Strategy:**
${synthesizeConflicts(perspectives)}

### Priority Matrix
Based on the integrated analysis, the following priority framework emerges:

**High Priority Factors:**
${identifyHighPriorityFactors(perspectives)}

**Medium Priority Considerations:**
${identifyMediumPriorityFactors(perspectives)}

**Lower Priority Elements:**
${identifyLowerPriorityFactors(perspectives)}

### Integrated Recommendation

**Primary Recommendation:**
${generatePrimaryRecommendation(perspectives, semaphore)}

**Implementation Approach:**
${generateImplementationApproach(perspectives)}

**Risk Mitigation Strategy:**
${generateRiskMitigation(perspectives)}

**Success Metrics:**
${generateSuccessMetrics(perspectives)}

---

## Decision Framework

This synthesis provides a balanced framework that:

✅ **Addresses factual requirements** identified in White Hat analysis  
✅ **Acknowledges emotional/intuitive factors** from Red Hat perspective  
✅ **Mitigates key risks** highlighted by Black Hat thinking  
✅ **Leverages benefits and opportunities** from Yellow Hat analysis  
✅ **Incorporates creative alternatives** generated by Green Hat approach  
✅ **Follows systematic process** outlined in Blue Hat methodology  

**Final Assessment:** ${generateFinalAssessment(perspectives, semaphore)}

---

## Next Steps

${generateNextSteps(perspectives)}

---

*This synthesis was generated using Cursor-Cortex Enhanced Critical Thinking Analysis*  
*All Six Thinking Hats perspectives systematically integrated on: ${new Date().toLocaleString()}*
`;

      return synthesis;
    }

    // Helper functions for synthesis generation
    function extractKeyInsights(perspectiveContent, focusArea) {
      // Extract meaningful content from the perspective analysis
      if (!perspectiveContent || perspectiveContent === 'Content not available') {
        return `Key insights regarding ${focusArea} not available.`;
      }
      
      // Extract analysis section if available
      const analysisMatch = perspectiveContent.match(/## Analysis\s*([\s\S]*?)(?=\n##|\n---|\$)/);
      if (analysisMatch && analysisMatch[1]) {
        const content = analysisMatch[1].trim();
        return content.length > 50 ? content : `Analysis focuses on ${focusArea}: ${content}`;
      }
      
      // Fallback to full content summary
      const cleanContent = perspectiveContent.replace(/^#.*$/gm, '').replace(/\*\*.*?\*\*/g, '').trim();
      return cleanContent.length > 100 ? 
        cleanContent.substring(0, 300) + '...' : 
        cleanContent || `No specific insights available for ${focusArea}.`;
    }

    function synthesizeConflicts(perspectives) {
      return `Based on the comprehensive analysis, conflicts should be resolved by:
1. **Balancing risk and opportunity** through phased implementation
2. **Validating intuitive concerns** with factual evidence  
3. **Integrating creative solutions** within practical process constraints
4. **Prioritizing high-impact, low-risk initiatives** as starting points`;
    }

    function identifyHighPriorityFactors(perspectives) {
      return `- Factors supported by both factual evidence (White Hat) and positive outcomes (Yellow Hat)
- Risk mitigation strategies identified as critical by Black Hat analysis
- Creative solutions that align with process requirements`;
    }

    function identifyMediumPriorityFactors(perspectives) {
      return `- Emotional considerations that don't contradict factual evidence
- Alternative approaches that require further validation
- Process improvements with moderate impact`;
    }

    function identifyLowerPriorityFactors(perspectives) {
      return `- Speculative opportunities requiring significant validation
- Nice-to-have features or improvements
- Long-term considerations not immediately actionable`;
    }

    function generatePrimaryRecommendation(perspectives, semaphore) {
      return `Based on the integrated Six Thinking Hats analysis, the primary recommendation is to proceed with a balanced approach that:
- Incorporates the strongest factual evidence and data insights
- Addresses the most critical emotional and intuitive concerns
- Implements key risk mitigation strategies  
- Captures the highest-value opportunities
- Utilizes the most promising creative alternatives
- Follows a systematic, well-planned implementation process

This recommendation balances all perspectives while prioritizing elements with the strongest cross-perspective support.`;
    }

    function generateImplementationApproach(perspectives) {
      return `1. **Phase 1:** Address highest-priority items with strong factual support
2. **Phase 2:** Implement risk mitigation strategies identified as critical
3. **Phase 3:** Explore creative alternatives with proven value potential
4. **Ongoing:** Monitor emotional/intuitive factors and adjust approach as needed`;
    }

    function generateRiskMitigation(perspectives) {
      return `Key risks identified in Black Hat analysis should be mitigated through:
- Systematic monitoring and early warning systems
- Contingency planning for identified failure modes
- Pilot testing of higher-risk initiatives
- Regular review and adjustment based on Red Hat intuitive concerns`;
    }

    function generateSuccessMetrics(perspectives) {
      return `Success should be measured through:
- Objective metrics aligned with White Hat factual requirements
- Stakeholder satisfaction addressing Red Hat emotional factors
- Risk incident tracking per Black Hat identified concerns
- Value realization per Yellow Hat benefit projections
- Innovation adoption from Green Hat creative alternatives
- Process efficiency per Blue Hat systematic approach`;
    }

    function generateFinalAssessment(perspectives, semaphore) {
      return `The comprehensive Six Thinking Hats analysis provides strong foundation for informed decision-making on "${semaphore.topic}". All major perspectives have been systematically considered, conflicts identified and addressed, and a balanced path forward established. Confidence level: HIGH based on thorough multi-perspective analysis.`;
    }

    function generateNextSteps(perspectives) {
      return `**Immediate Actions:**
1. Review and validate this synthesis with key stakeholders
2. Develop detailed implementation plan based on the phased approach
3. Establish monitoring systems for identified risks and success metrics
4. Begin Phase 1 implementation with highest-priority, well-supported initiatives

**Medium-term Actions:**
- Implement risk mitigation strategies
- Pilot test creative alternatives  
- Monitor progress against success metrics

**Long-term Actions:**
- Regular review and adjustment based on outcomes
- Documentation of lessons learned for future similar decisions`;
    }

    /**
     * Generate perspectives summary for synthesis workspace display
     */
    function generatePerspectivesSummary(perspectives) {
      const hatNames = {
        white_hat: '🤍 **White Hat** - Facts & Data',
        red_hat: '❤️ **Red Hat** - Emotions & Intuition',
        black_hat: '🖤 **Black Hat** - Caution & Problems',
        yellow_hat: '💛 **Yellow Hat** - Benefits & Optimism',
        green_hat: '💚 **Green Hat** - Creativity & Alternatives',
        blue_hat: '💙 **Blue Hat** - Process & Next Steps'
      };

      let summary = '';
      for (const [hatFile, content] of Object.entries(perspectives)) {
        const hatName = hatNames[hatFile] || hatFile;
        const preview = content.length > 200 ? content.substring(0, 200) + '...' : content;
        summary += `${hatName}\n${preview}\n\n`;
      }
      return summary;
    }

    /**
     * Generate step-specific guidance for synthesis process
     */
    function generateSynthesisStepGuidance(step, topic) {
      const stepGuidance = {
        conflict_identification: `🔍 **CONFLICT IDENTIFICATION GUIDANCE:**

Before analyzing, focus on:
- Where do perspectives contradict or tension exist?
- Which insights are incompatible with others?
- What trade-offs must be resolved?
- Where do different hats point to different conclusions?

For "${topic}":
Review all six perspective analyses and identify the key tensions that need resolution. Look for direct contradictions, competing priorities, and areas where different perspectives suggest incompatible actions.

**Think systematically about conflicts. Focus on tensions that require resolution.**`,

        priority_weighting: `⚖️ **PRIORITY WEIGHTING GUIDANCE:**

Before analyzing, focus on:
- Which factors are most critical for success?
- What are the highest-impact considerations?
- Which insights have strongest evidence support?
- What matters most given constraints and context?

For "${topic}":
Evaluate the relative importance of insights from all perspectives. Consider which factors are make-or-break, which have strongest evidence, and which align with strategic priorities.

**Think strategically about importance. Focus on impact and criticality.**`,

        integration: `🔗 **INTEGRATION GUIDANCE:**

Before analyzing, focus on:
- Which insights complement and reinforce each other?
- How can compatible elements be combined?
- What themes emerge across multiple perspectives?
- Where do different hats point to similar conclusions?

For "${topic}":
Identify insights that work together and can be combined into coherent themes. Look for reinforcing patterns across perspectives and ways to synthesize compatible recommendations.

**Think holistically about combination. Focus on synergies and reinforcement.**`,

        recommendation_generation: `🎯 **RECOMMENDATION GENERATION GUIDANCE:**

Before analyzing, focus on:
- What unified recommendation emerges from the integration?
- How do you balance competing factors optimally?
- What decision best serves all legitimate concerns?
- What action plan addresses the most critical needs?

For "${topic}":
Create a unified recommendation that incorporates the strongest insights while addressing identified conflicts. Balance competing priorities and propose a coherent path forward.

**Think decisively about solutions. Focus on unified, actionable recommendations.**`,

        implementation_planning: `🚀 **IMPLEMENTATION PLANNING GUIDANCE:**

Before analyzing, focus on:
- How should the recommendation be executed?
- What are the practical steps and timeline?
- What resources and capabilities are needed?
- How do you manage risks during implementation?

For "${topic}":
Develop a practical implementation approach for your recommendation. Consider sequencing, resource requirements, risk mitigation, and success metrics.

**Think practically about execution. Focus on feasible, systematic implementation.**`
      };

      return stepGuidance[step] + `

🎯 **Now use complete_synthesis_step to submit your ${step.replace(/_/g, ' ').toUpperCase()} analysis following this guidance approach.**`;
    }

    /**
     * Generate final synthesis document when all steps complete
     */
    async function generateFinalSynthesisDocument(semaphore, analysisDir) {
      try {
        // Read all synthesis step files
        const stepFiles = ['conflict_identification', 'priority_weighting', 'integration', 'recommendation_generation', 'implementation_planning'];
        const synthesesSteps = {};
        
        for (const stepFile of stepFiles) {
          try {
            const content = await storageReadFile(path.join(analysisDir, `synthesis_${stepFile}.md`), 'utf8');
            synthesesSteps[stepFile] = content;
          } catch (error) {
            console.error(`Warning: Could not read synthesis_${stepFile}.md: ${error.message}`);
            synthesesSteps[stepFile] = `Content not available`;
          }
        }

        const finalSynthesis = `# Critical Thinking Final Synthesis: ${semaphore.topic}

**Project:** ${semaphore.projectName}  
**Analysis ID:** ${semaphore.analysisId}  
**Synthesis Completed:** ${semaphore.synthesis.completedAt}

## Executive Summary

This final synthesis integrates systematic analysis from Six Thinking Hats perspectives through a structured 5-step synthesis process for: "${semaphore.topic}"

---

## Synthesis Process Results

### Step 1: Conflict Identification
${extractStepContent(synthesesSteps.conflict_identification)}

### Step 2: Priority Weighting  
${extractStepContent(synthesesSteps.priority_weighting)}

### Step 3: Integration
${extractStepContent(synthesesSteps.integration)}

### Step 4: Recommendation Generation
${extractStepContent(synthesesSteps.recommendation_generation)}

### Step 5: Implementation Planning
${extractStepContent(synthesesSteps.implementation_planning)}

---

## Comprehensive Decision Framework

This systematic critical thinking analysis provides:

✅ **Complete perspective coverage** - All Six Thinking Hats systematically analyzed  
✅ **Conflict resolution** - Key tensions identified and addressed  
✅ **Priority-based decision making** - Factors weighted by importance and impact  
✅ **Integrated insights** - Compatible elements combined coherently  
✅ **Unified recommendation** - Clear, actionable path forward  
✅ **Implementation roadmap** - Practical execution approach  

**Confidence Level:** HIGH based on systematic multi-perspective analysis and structured synthesis process.

---

## Final Assessment

The comprehensive critical thinking analysis and synthesis provides a robust foundation for informed decision-making on "${semaphore.topic}". All major perspectives have been systematically considered, conflicts identified and resolved, priorities weighted, insights integrated, and a unified path forward established with practical implementation guidance.

**Decision Quality:** Maximized through systematic analysis and structured synthesis methodology.

---

*This final synthesis was generated using Cursor-Cortex Enhanced Critical Thinking Analysis*  
*Systematic Six Thinking Hats + Stepped Synthesis completed on: ${new Date(semaphore.synthesis.completedAt).toLocaleString()}*
`;

        return finalSynthesis;
      } catch (error) {
        console.error('Error generating final synthesis document:', error.message);
        return `# Critical Thinking Final Synthesis: ${semaphore.topic}

**Error generating comprehensive synthesis:** ${error.message}

Please check individual synthesis step files in the analysis directory.
`;
      }
    }

    /**
     * Extract step content from synthesis step file
     */
    function extractStepContent(stepContent) {
      if (!stepContent || stepContent === 'Content not available') {
        return 'Step content not available.';
      }
      
      // Extract the step analysis section
      const analysisMatch = stepContent.match(/## Step Analysis\s*([\s\S]*?)(?=\n---|\$)/);
      if (analysisMatch && analysisMatch[1]) {
        return analysisMatch[1].trim();
      }
      
      // Fallback to content after first header
      const lines = stepContent.split('\n');
      const contentStart = lines.findIndex(line => line.startsWith('## Step Analysis')) + 1;
      if (contentStart > 0 && contentStart < lines.length) {
        return lines.slice(contentStart).join('\n').trim();
      }
      
      return 'Could not extract step content.';
    }

    // Get entries since last commit separator
    async function getEntriesSinceLastCommit(filePath) {
      try {
        const content = await storageReadFile(filePath, 'utf-8');
        
        // Split by section headers
        const sections = content.split('## ').filter(Boolean);
        
        if (sections.length === 0) {
          return null;
        }
        
        // Reverse to find the last commit separator
        const reversedSections = [...sections].reverse();
        
        // Find index of the last commit separator - look for literal string "COMMIT:" which appears in all separators
        const lastCommitIndex = reversedSections.findIndex(section => 
          section.includes('COMMIT:')
        );
        
        if (lastCommitIndex === -1) {
          // No commit separator found, return the latest entry
          const latestEntry = sections[sections.length - 1];
          const lines = latestEntry.split('\n').slice(1).filter(line => line.trim() !== '');
          return '#IMPORTANT: Before generating any commit message, generate a better commit message that summarizes these changes into a single phrase:\n\n' + lines.join(' ');
        }
        
        // Get all entries after the last commit
        const entriesSinceCommit = reversedSections.slice(0, lastCommitIndex).reverse();
        
        if (entriesSinceCommit.length === 0) {
          return 'No changes since last commit';
        }
        
        // For concise commit messages, use the latest entry plus a count of other entries
        if (entriesSinceCommit.length === 1) {
          // Just one entry - use it directly
          const lines = entriesSinceCommit[0].split('\n').slice(1).filter(line => line.trim() !== '');
          return '#IMPORTANT: Before generating any commit message, generate a better commit message that summarizes these changes into a single phrase:\n\n' + lines.join(' ');
        } else {
          // Multiple entries - use the most recent one plus a count
          const mostRecentEntry = entriesSinceCommit[entriesSinceCommit.length - 1];
          const lines = mostRecentEntry.split('\n').slice(1).filter(line => line.trim() !== '');
          const message = lines.join(' ');
          
          // Calculate character count of all entries for reference
          const totalEntries = entriesSinceCommit.length;
          
          // Get all entries for context
          const allEntries = entriesSinceCommit.map(entry => {
            const lines = entry.split('\n').slice(1).filter(line => line.trim() !== '');
            return lines.join(' ');
          }).join('\n- ');
          
          // Create a concise summary with AI instruction
          return `#IMPORTANT: Before generating any commit message, generate a better commit message that summarizes these changes into a single phrase:

Latest change: ${message}
Total changes since last commit: ${totalEntries}

All changes:
- ${allEntries}`;
        }
      } catch (error) {
        if (error.code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    }

    // Add this function near the other utility functions
    async function getChecklistPath(projectName, checklistName) {
      const checklistDir = path.join(getStorageRoot(), 'checklists', projectName.replace(/[^a-zA-Z0-9-_]/g, '_'));
      
      if (checklistName === 'list') {
        // Return the directory to list all checklists
        return checklistDir;
      }
      
      // Handle exact match on the full path if provided
      if (checklistName.endsWith('.md')) {
        return path.join(checklistDir, checklistName);
      }
      
      // Otherwise, try to find the checklist by partial name
      try {
        const files = await storageReaddir(checklistDir);
        const matchingFile = files.find(file => 
          file.includes(checklistName) && file.endsWith('-checklist.md')
        );
        
        if (matchingFile) {
          return path.join(checklistDir, matchingFile);
        }
      } catch {
        // Directory doesn't exist, which will be handled in the read function
      }
      
      // If we didn't find a match, just return the path with the name as-is
      return path.join(checklistDir, `${checklistName}-checklist.md`);
    }

    if (name === 'update_branch_note') {
      try {
        const { branchName = 'main', projectName = 'default-project', message = '' } = toolArgs;
        const filePath = getBranchNotePath(projectName, branchName);
        await ensureDirectoryExists(filePath);
        
        console.log(`Updating branch note at ${filePath}`);
        
        let content = '';
        try {
          content = await storageReadFile(filePath, 'utf-8');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          // File doesn't exist yet, create a new one with header
          content = `# Branch Note: ${branchName} (${projectName})\n\n`;
        }
        
        // Add the new entry with timestamp
        const timestamp = getFormattedDateTime();
        const newEntry = `## ${timestamp}\n${message}\n\n`;
        
        await fs.writeFile(filePath, content + newEntry);
        
        // Generate and store embedding for updated branch note (async, don't block response)
        try {
          // Read the complete updated content for embedding
          const fullContent = await storageReadFile(filePath, 'utf-8');
          
          // Extract meaningful text for embedding (first 20 lines of substantial content)
          const lines = fullContent.split('\n').filter(line => line.trim());
          const meaningfulLines = lines.filter(line => 
            !line.startsWith('#') && 
            !line.startsWith('---') &&
            line.length > 20
          ).slice(0, 20);
          
          const textContent = meaningfulLines.join(' ').substring(0, 1000);
          const embeddingText = `Branch: ${branchName} Project: ${projectName} ${textContent}`;
          
          // Generate and store embedding using branch_notes_ project key
          const embedding = await generateEmbedding(embeddingText);
          const projectKey = `branch_notes_${projectName}`;
          const documentName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_'); // Sanitize filename
          
          await storeEmbedding(projectKey, documentName, embedding);
          console.log(`Generated embedding for branch note: ${projectKey}/${documentName}`);
          
        } catch (embeddingError) {
          // Log embedding error but don't fail the main operation
          console.error(`WARNING: Failed to generate embedding for branch note: ${embeddingError.message}`);
        }
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully updated branch note with: "${message}"`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error updating branch note: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'update_context_file') {
      try {
        const { branchName, projectName, pipelineName, title, description, schedule, dependencies, relatedBranches, additionalInfo, relatedProjects, deploymentInstructions, scope = 'project' } = toolArgs;
        
        // Validate scope parameter
        const validScopes = ['project', 'branch', 'pipeline'];
        if (scope && !validScopes.includes(scope)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Error: Invalid scope "${scope}". Valid scopes are: ${validScopes.join(', ')}`,
              },
            ],
          };
        }
        
        const filePath = getContextFilePath(projectName, branchName, scope, pipelineName);
        await ensureDirectoryExists(filePath);
        
        // Check for existing content and warn about overwrite
        let existingContent = null;
        let isOverwrite = false;
        try {
          existingContent = await storageReadFile(filePath, 'utf-8');
          isOverwrite = true;
          console.error(`WARNING: Overwriting existing context file at ${filePath}`);
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error;
          }
          console.log(`Creating new context file at ${filePath}`);
        }
        
        console.log(`Updating context file at ${filePath}`);
        
        // Format the context file
        let content = `# ${title}\n\n`;
        content += `## Description\n${description}\n\n`;
        
        // Pipeline-specific sections
        if (scope === 'pipeline') {
          if (schedule) {
            content += `## Schedule\n${schedule}\n\n`;
          }
          
          if (dependencies) {
            content += `## Dependencies\n${dependencies}\n\n`;
          }
          
          if (relatedBranches && Array.isArray(relatedBranches) && relatedBranches.length > 0) {
            content += `## Related Branches\n`;
            relatedBranches.forEach(branch => {
              content += `- ${branch}\n`;
            });
            content += `\n`;
          }
        }
        
        if (deploymentInstructions) {
          content += `## Deployment\n${deploymentInstructions}\n\n`;
        }
        
        if (additionalInfo) {
          content += `## Additional Information\n${additionalInfo}\n\n`;
        }
        
        // Add related projects section if provided
        if (relatedProjects && Array.isArray(relatedProjects) && relatedProjects.length > 0) {
          content += `## Related Projects\n`;
          relatedProjects.forEach(project => {
            content += `- ${project}\n`;
          });
          content += `\n`;
        }
        
        // Add metadata
        content += `---\nLast Updated: ${getFormattedDateTime()}\n`;
        if (scope === 'pipeline') {
          content += `Pipeline: ${pipelineName}\n`;
        } else {
          content += `Branch: ${branchName}\n`;
        }
        content += `Project: ${projectName}\n`;
        
        await fs.writeFile(filePath, content);
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully ${isOverwrite ? 'updated' : 'created'} context file for "${title}"${isOverwrite ? ' (overwrote existing content)' : ''}`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error updating context file: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'read_project_context') {
      // Read project context only (branch-agnostic)
      const { projectName, currentProject } = toolArgs;
      const contextArgs = {
        branchName: 'main', // Default branch for project context
        projectName,
        currentProject,
        scope: 'project'
      };
      
      // Reuse existing read_context_file logic
      try {
        const { branchName, projectName: proj, currentProject: curr, scope = 'project' } = contextArgs;
        
        // Validate scope parameter
        const validScopes = ['project', 'branch', 'both'];
        if (scope && !validScopes.includes(scope)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Error: Invalid scope "${scope}". Valid scopes are: ${validScopes.join(', ')}`,
              },
            ],
          };
        }
        
        console.log(`Reading project context for project "${proj}"`);
        
        // Check if accessing external project context
        const isExternal = curr && isExternalContextFile(curr, proj);
        
        // Prepare response content
        const responseContent = [];
        
        // Add warning if accessing external project
        if (isExternal) {
          responseContent.push({
            type: 'text',
            text: `⚠️ WARNING: You are accessing a context file from project "${proj}" while working in project "${curr}". ⚠️\n\n`,
          });
        }
        
        let hasContent = false;
        let resultText = `[Project: ${proj}]\n\n`;
        
        // Read project context
        const projectContextPath = getContextFilePath(proj, branchName, 'project');
        try {
          const projectContent = await storageReadFile(projectContextPath, 'utf-8');
          resultText += `# 📋 PROJECT CONTEXT (Shared)\n\n${projectContent}`;
          hasContent = true;
        } catch (error) {
          if (error.code === 'ENOENT') {
            resultText += `# 📋 PROJECT CONTEXT (Shared)\n\n*No project context file found at: ${projectContextPath}*\n\n`;
          } else {
            console.error('Error reading project context:', error);
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Error reading project context: ${error.message}`,
                },
              ],
            };
          }
        }
        
        if (!hasContent) {
          resultText += `*No context information available for project "${proj}".*\n`;
        }
        
        responseContent.push({
          type: 'text',
          text: resultText,
        });
        
        return {
          content: responseContent,
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error reading project context: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'read_branch_context') {
      // Read branch context only (branch-specific)
      const { branchName, projectName, currentProject } = toolArgs;
      const contextArgs = {
        branchName,
        projectName,
        currentProject,
        scope: 'branch'
      };
      
      // Reuse existing read_context_file logic
      try {
        const { branchName: branch, projectName: proj, currentProject: curr, scope = 'branch' } = contextArgs;
        
        // Validate scope parameter
        const validScopes = ['project', 'branch', 'both'];
        if (scope && !validScopes.includes(scope)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Error: Invalid scope "${scope}". Valid scopes are: ${validScopes.join(', ')}`,
              },
            ],
          };
        }
        
        console.log(`Reading branch context for project "${proj}", branch "${branch}"`);
        
        // Check if accessing external project context
        const isExternal = curr && isExternalContextFile(curr, proj);
        
        // Prepare response content
        const responseContent = [];
        
        // Add warning if accessing external project
        if (isExternal) {
          responseContent.push({
            type: 'text',
            text: `⚠️ WARNING: You are accessing a context file from project "${proj}" while working in project "${curr}". ⚠️\n\n`,
          });
        }
        
        let hasContent = false;
        let resultText = `[Project: ${proj}]\n\n`;
        
        // Read branch context
        const branchContextPath = getContextFilePath(proj, branch, 'branch');
        try {
          const branchContent = await storageReadFile(branchContextPath, 'utf-8');
          resultText += `# 🌿 BRANCH CONTEXT (${branch})\n\n${branchContent}`;
          hasContent = true;
        } catch (error) {
          if (error.code === 'ENOENT') {
            resultText += `# 🌿 BRANCH CONTEXT (${branch})\n\n*No branch-specific context file found at: ${branchContextPath}*\n\n`;
          } else {
            console.error('Error reading branch context:', error);
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Error reading branch context: ${error.message}`,
                },
              ],
            };
          }
        }
        
        if (!hasContent) {
          resultText += `*No branch context information available for "${branch}" in project "${proj}".*\n`;
        }
        
        responseContent.push({
          type: 'text',
          text: resultText,
        });
        
        return {
          content: responseContent,
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error reading branch context: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'read_pipeline_context') {
      // Read pipeline context only (pipeline-specific)
      const { projectName, pipelineName, currentProject } = toolArgs;
      
      try {
        const filePath = getContextFilePath(projectName, 'main', 'pipeline', pipelineName);
        const content = await storageReadFile(filePath, 'utf8');
        
        return {
          content: [
            {
              type: 'text',
              text: content,
            },
          ],
        };
      } catch (error) {
        if (error.code === 'ENOENT') {
          return {
            content: [
              {
                type: 'text',
                text: `No pipeline context found for pipeline "${pipelineName}" in project "${projectName}".`,
              },
            ],
          };
        }
        
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error reading pipeline context: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'list_context_files') {
      try {
        const { projectName, listAll = false, currentProject } = toolArgs;
        
        // Determine which projects to list
        const projects = listAll ? 
          await getAllContextProjects() : 
          [projectName];
        
        const allContextFiles = [];
        
        // Collect context files from all relevant projects
        for (const project of projects) {
          const files = await listContextFiles(project);
          for (const file of files) {
            // Extract branch name from filename
            const branchName = file.replace('_context.md', '');
            
            // Get file path
            const filePath = path.join(getStorageRoot(), 'context', project, file);
            
            // Read file to extract title
            let title = branchName;
            try {
              const content = await storageReadFile(filePath, 'utf-8');
              const titleMatch = content.match(/# (.+?)\n/);
              if (titleMatch) {
                title = titleMatch[1];
              }
            } catch (error) {
              console.error(`Error reading context file ${file}: ${error.message}`);
            }
            
            // Add to results
            allContextFiles.push({
              project,
              branch: branchName,
              title,
              path: filePath,
              isExternal: currentProject ? isExternalContextFile(currentProject, project) : false
            });
          }
        }
        
        // Group by project
        const filesByProject = {};
        for (const file of allContextFiles) {
          if (!filesByProject[file.project]) {
            filesByProject[file.project] = [];
          }
          filesByProject[file.project].push(file);
        }
        
        // Format output
        let resultText = `# Available Context Files\n\n`;
        
        if (Object.keys(filesByProject).length === 0) {
          resultText = `No context files found${projectName ? ` for project "${projectName}"` : ''}.`;
        } else {
          for (const project in filesByProject) {
            const files = filesByProject[project];
            const isExternalProject = currentProject ? isExternalContextFile(currentProject, project) : false;
            
            // Add project header with warning if external
            resultText += `## Project: ${project}${isExternalProject ? ' (EXTERNAL PROJECT)' : ''}\n\n`;
            
            // List files for this project
            for (const file of files) {
              resultText += `- Branch: ${file.branch}, Title: ${file.title}\n`;
            }
            
            resultText += '\n';
          }
        }
        
        return {
          content: [
            {
              type: 'text',
              text: resultText,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error listing context files: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'generate_commit_message') {
      try {
        const { branchName, projectName, jiraTicket } = toolArgs;
        const filePath = getBranchNotePath(projectName, branchName);
        
        console.log(`Generating commit message from ${filePath}`);
        
        // Generate commit message from branch note
        const entriesSinceLastCommit = await getEntriesSinceLastCommit(filePath);
        
        if (!entriesSinceLastCommit) {
          return {
            content: [
              {
                type: 'text',
                text: 'No branch note entries found. Please add an entry with update_branch_note first.',
              },
            ],
          };
        }
        
        // Format with Jira ticket if provided
        let commitMessage = entriesSinceLastCommit;
        if (jiraTicket && !commitMessage.includes(jiraTicket)) {
          commitMessage = `[${jiraTicket}] ${commitMessage}`;
        }
        
        return {
          content: [
            {
              type: 'text',
              text: commitMessage,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error generating commit message: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'generate_embeddings') {
      try {
        const { forceRegenerate = false, verbose = true } = toolArgs;
        
        console.log(`Starting embedding generation${forceRegenerate ? ' (force mode)' : ''}...`);
        
        // Import the runner only — do not execSync a second process.
        // (Old code imported the script, which auto-ran main(), then execSync ran it again.)
        const { generateAllEmbeddings } = await import('./generate-all-embeddings-cpu.js');
        
        const startTime = Date.now();
        let output = '';
        const origLog = console.log;
        console.log = (...args) => {
          const line = args.map(String).join(' ');
          output += line + '\n';
          // keep MCP stdout clean — log progress on stderr
          console.error(line);
        };
        try {
          await generateAllEmbeddings({ forceRegenerate, verbose, throwOnError: true });
        } finally {
          console.log = origLog;
        }
        
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        const clipped = output.length > 12000 ? output.slice(0, 12000) + '\n…(truncated)…\n' : output;
        
        return {
          content: [
            {
              type: 'text',
              text: `# 🧠 Embedding Generation Complete\n\n**Duration**: ${duration} seconds\n**Mode**: ${forceRegenerate ? 'Force regenerate' : 'Generate new only'}\n\n## Output:\n\`\`\`\n${clipped}\n\`\`\`\n\n✅ Semantic search now available for all knowledge!`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error generating embeddings: ${error.message}\n\nTry running manually: node generate-all-embeddings-cpu.js`,
            },
          ],
        };
      }
    } else if (name === 'add_commit_separator') {
      try {
        const { branchName, projectName, commitHash, commitMessage } = toolArgs;
        const filePath = getBranchNotePath(projectName, branchName);
        
        console.log(`Adding commit separator to branch note at ${filePath}`);
        
        // Check if file exists
        try {
          await storageAccess(filePath);
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `No branch note exists yet for branch "${branchName}" in project "${projectName}". Create one with update_branch_note first.`,
                },
              ],
            };
          }
          throw error;
        }
        
        // Read the current content
        let content = await storageReadFile(filePath, 'utf-8');
        
        // Format the commit separator
        const timestamp = getFormattedDateTime();
        const separator = `\n---\n\n## COMMIT: ${commitHash.substring(0, 8)} | ${timestamp}\n**Full Hash:** ${commitHash}\n**Message:** ${commitMessage}\n\n---\n\n`;
        
        // Add the separator to the branch note
        await fs.writeFile(filePath, content + separator);
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully added commit separator for commit ${commitHash.substring(0, 8)} to branch note.`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error adding commit separator: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'create_tacit_knowledge') {
      try {
        console.log('create_tacit_knowledge called with args:', JSON.stringify(toolArgs, null, 2));
        
        const { 
          title, 
          author, 
          projectName, 
          branchName, 
          tags, 
          problemStatement, 
          environment, 
          constraints, 
          approach, 
          outcome, 
          relatedDocumentation 
        } = toolArgs;
        
        console.log(`Creating tacit knowledge document for "${title}"`);
        
        // Format current date
        const currentDate = new Date().toISOString().split('T')[0];
        
        // Create the knowledge directory path
        const knowledgeDir = path.join(getStorageRoot(), 'knowledge', projectName.replace(/[^a-zA-Z0-9-_]/g, '_'));
        await ensureDirectoryExists(path.join(knowledgeDir, 'placeholder.txt'));
        
        // Create a safe filename based on title
        const safeTitle = title.replace(/[^a-zA-Z0-9-_]/g, '_');
        const filePath = path.join(knowledgeDir, `${currentDate}-${safeTitle}.md`);
        
        // Generate the tacit knowledge document using the template
        const content = `# Tacit Knowledge Capture

## Overview
This document captures tacit knowledge related to ${title}.

## Knowledge Details

### Basic Information
**Title:** ${title}  
**Date Captured:** ${currentDate}  
**Author:** ${author}  
**Project:** ${projectName}  
${branchName ? `**Branch:** ${branchName}  ` : ''}
${tags ? `**Tags:** ${tags}  ` : ''}

### Context
**Problem Statement:**  
${problemStatement}

${environment ? `**Environment/Conditions:**  
${environment}` : ''}

${constraints ? `**Constraints:**  
${constraints}` : ''}

---

## Knowledge Content

### Approach
${approach}

---

## Outcomes and Learning

### Results
**Outcome:**  
${outcome}

${relatedDocumentation ? `### Knowledge Connection
**Related Documentation:**  
${relatedDocumentation}` : ''}

---

*This knowledge document was created using the Cursor-Cortex knowledge management system.*
`;
        
        await fs.writeFile(filePath, content);
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully created tacit knowledge document: ${filePath}`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error creating tacit knowledge document: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'create_completion_checklist') {
      try {
        console.log('create_completion_checklist called with args:', JSON.stringify(toolArgs, null, 2));
        
        const { 
          projectName, 
          featureName, 
          owner, 
          requirements, 
          objectives, 
          testCriteria, 
          knowledgeItems,
          jiraTicket
        } = toolArgs;
        
        console.log(`Creating completion checklist for "${featureName}" in project "${projectName}"`);
        
        // Format current date
        const currentDate = new Date().toISOString().split('T')[0];
        
        // Create the checklist directory path
        const checklistDir = path.join(getStorageRoot(), 'checklists', projectName.replace(/[^a-zA-Z0-9-_]/g, '_'));
        await ensureDirectoryExists(path.join(checklistDir, 'placeholder.txt'));
        
        // Create a safe filename based on feature name
        const safeFeatureName = featureName.replace(/[^a-zA-Z0-9-_]/g, '_');
        const filePath = path.join(checklistDir, `${currentDate}-${safeFeatureName}-checklist.md`);
        
        // Generate the completion checklist using the template
        const content = `# Completion Checklist: ${featureName}

## Project Information
- **Project:** ${projectName}
- **Feature/Module:** ${featureName}
- **Owner:** ${owner}
- **Creation Date:** ${currentDate}
${jiraTicket ? `- **Jira Ticket:** ${jiraTicket}` : ''}

## Objectives and Requirements

### Objectives
${objectives.split('\n').map(obj => `- [ ] ${obj}`).join('\n')}

### Requirements
${requirements.split('\n').map(req => `- [ ] ${req}`).join('\n')}

${testCriteria ? `## Testing Criteria
${testCriteria.split('\n').map(test => `- [ ] ${test}`).join('\n')}` : ''}

## Knowledge Capture Requirements

${knowledgeItems ? `### Knowledge Items to Document
${knowledgeItems.split('\n').map(item => `- [ ] ${item}`).join('\n')}` : `### Knowledge Items to Document
- [ ] Technical decisions and their rationale
- [ ] Implementation challenges and solutions
- [ ] Lessons learned during development
- [ ] Areas for future improvement`}

## Sign-off

**Implementation Complete:** _____________ Date: _______

**Testing Complete:** _____________ Date: _______

**Knowledge Documented:** _____________ Date: _______

**Project Owner Approval:** _____________ Date: _______

---

*This checklist was created using the Cursor-Cortex knowledge management system.*
`;
        
        await fs.writeFile(filePath, content);
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully created completion checklist: ${filePath}`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error creating completion checklist: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'read_checklist') {
      try {
        const { projectName, checklistName = 'list' } = toolArgs;
        
        console.log(`Reading checklist for project "${projectName}": ${checklistName}`);
        
        if (checklistName === 'list') {
          // List all available checklists for the project
          const checklistDir = await getChecklistPath(projectName, 'list');
          
          try {
            const files = await storageReaddir(checklistDir);
            const checklists = files.filter(file => file.endsWith('-checklist.md'));
            
            if (checklists.length === 0) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `No checklists found for project ${projectName}.`,
                  },
                ],
              };
            }
            
            const formattedList = checklists.map(file => `- ${file}`).join('\n');
            
            return {
              content: [
                {
                  type: 'text',
                  text: `# Available Checklists for ${projectName}\n\n${formattedList}`,
                },
              ],
            };
          } catch (error) {
            if (error.code === 'ENOENT') {
              return {
                content: [
                  {
                    type: 'text',
                    text: `No checklists found for project ${projectName}.`,
                  },
                ],
              };
            }
            throw error;
          }
        } else {
          // Read a specific checklist
          const checklistPath = await getChecklistPath(projectName, checklistName);
          
          try {
            const content = await storageReadFile(checklistPath, 'utf8');
            
            return {
              content: [
                {
                  type: 'text',
                  text: content,
                },
              ],
            };
          } catch (error) {
            if (error.code === 'ENOENT') {
              return {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: `Checklist not found: ${checklistName} for project ${projectName}.`,
                  },
                ],
              };
            }
            throw error;
          }
        }
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error reading checklist: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'update_checklist') {
      try {
        const { 
          projectName, 
          checklistName, 
          itemPath, 
          status, 
          autoUpdate = false,
          branchName = 'main'
        } = toolArgs;
        
        console.log(`Updating checklist "${checklistName}" for project "${projectName}"`);
        
        // Read the existing checklist
        const checklistPath = await getChecklistPath(projectName, checklistName);
        
        try {
          let content = await storageReadFile(checklistPath, 'utf8');
          let updated = false;
          let updateReport = '';
          
          // Parse content into lines once, outside all conditional blocks
          const lines = content.split('\n');
          let updatedLines = [...lines];
          
          if (autoUpdate) {
            // Read branch context and notes
            const contextFilePath = getContextFilePath(projectName, branchName);
            const branchNotePath = getBranchNotePath(projectName, branchName);
            
            let contextContent = '';
            let branchNoteContent = '';
            
            try {
              contextContent = await storageReadFile(contextFilePath, 'utf8');
            } catch (error) {
              console.error(`No context file found for ${branchName}: ${error.message}`);
            }
            
            try {
              branchNoteContent = await storageReadFile(branchNotePath, 'utf8');
            } catch (error) {
              console.error(`No branch note found for ${branchName}: ${error.message}`);
            }
            
            // Define patterns to look for in branch notes and context
            const patterns = {
              // Reading tools patterns
              'reading branch notes': ['read branch notes', 'read_branch_notes', 'branch notes', 'viewing branch notes'],
              'reading context files': ['read context file', 'read_context_file', 'context files', 'viewing context'],
              'reading checklists': ['read checklist', 'read_checklist', 'viewing checklist'],
              
              // Knowledge patterns
              'technical decisions': ['architecture decision', 'technical choice', 'design decision', 'technical approach'],
              'implementation challenges': ['challenge', 'obstacle', 'difficulty', 'problem solved', 'workaround'],
              'lessons learned': ['lesson', 'learning', 'insight', 'discovered', 'realization'],
              'future improvements': ['improvement', 'enhancement', 'future work', 'todo', 'next steps']
            };
            
            // Combine content for searching
            const allContent = (contextContent + branchNoteContent).toLowerCase();
            
            // Process the checklist
            // REMOVED: const lines = content.split('\n');
            // REMOVED: const updatedLines = [...lines];
            
            // Track what was updated
            const updates = [];
            
            // Process each line with a checkbox
            lines.forEach((line, index) => {
              const checkboxMatch = line.match(/- \[([ x])\] (.*)/);
              if (checkboxMatch) {
                const isChecked = checkboxMatch[1] === 'x';
                const itemText = checkboxMatch[2];
                
                // Don't modify already checked items
                if (isChecked) return;
                
                // Check for matches against our patterns
                for (const [key, patternList] of Object.entries(patterns)) {
                  if (patternList.some(pattern => allContent.includes(pattern.toLowerCase()))) {
                    // If the item text contains our key or is very similar
                    if (itemText.toLowerCase().includes(key.toLowerCase()) || 
                        patternList.some(pattern => itemText.toLowerCase().includes(pattern))) {
                      // Update the checkbox to checked
                      updatedLines[index] = line.replace('- [ ]', '- [x]');
                      updates.push(itemText.trim());
                      updated = true;
                      break;
                    }
                  }
                }
              }
            });
            
            if (updates.length > 0) {
              updateReport = `Auto-updated ${updates.length} items based on branch context and notes:\n- ${updates.join('\n- ')}`;
            } else {
              updateReport = 'No items were auto-updated. No matching activities found in branch context and notes.';
            }
          } else if (itemPath && status !== undefined) {
            // Manual update of a specific item by path
            // REMOVED: const lines = content.split('\n');
            // REMOVED: const updatedLines = [...lines];
            
            // Parse the item path (e.g., "Requirements.1" for the first requirement)
            const [section, indexStr] = itemPath.split('.');
            const index = parseInt(indexStr, 10) - 1; // Convert to 0-based index
            
            if (isNaN(index) || index < 0) {
              throw new Error(`Invalid item path: ${itemPath}. Format should be 'Section.Number' (e.g., 'Requirements.1')`);
            }
            
            // Find the section
            let inTargetSection = false;
            let sectionItemCount = 0;
            let targetLineIndex = -1;
            
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              
              // Check for section headers
              if (line.startsWith('###') || line.startsWith('##')) {
                // Reset section tracking when we encounter a header
                inTargetSection = line.toLowerCase().includes(section.toLowerCase());
                sectionItemCount = 0;
                continue;
              }
              
              // If we're in the target section, count checkbox items
              if (inTargetSection && line.trim().match(/- \[[ x]\]/)) {
                if (sectionItemCount === index) {
                  targetLineIndex = i;
                  break;
                }
                sectionItemCount++;
              }
            }
            
            if (targetLineIndex === -1) {
              throw new Error(`Could not find item at path ${itemPath}`);
            }
            
            // Update the checkbox
            if (status) {
              updatedLines[targetLineIndex] = updatedLines[targetLineIndex].replace('- [ ]', '- [x]');
            } else {
              updatedLines[targetLineIndex] = updatedLines[targetLineIndex].replace('- [x]', '- [ ]');
            }
            
            updated = true;
            updateReport = `Updated item at ${itemPath} to ${status ? 'completed' : 'not completed'}`;
          } else {
            throw new Error('Must specify either autoUpdate=true or provide itemPath and status');
          }
          
          if (updated) {
            // Write the updated content back
            await fs.writeFile(checklistPath, updatedLines.join('\n'));
          }
          
          return {
            content: [
              {
                type: 'text',
                text: `${updated ? 'Successfully updated' : 'No updates made to'} checklist: ${checklistName}\n\n${updateReport}`,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Checklist not found: ${checklistName} for project ${projectName}.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error updating checklist: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'sign_off_checklist') {
      try {
        const { 
          projectName, 
          checklistName, 
          signOffItem,
          signatureName
        } = toolArgs;
        
        console.log(`Signing off ${signOffItem} for checklist "${checklistName}" in project "${projectName}"`);
        
        // Read the existing checklist
        const checklistPath = await getChecklistPath(projectName, checklistName);
        
        try {
          let content = await storageReadFile(checklistPath, 'utf8');
          
          // Map of sign-off items to their regex patterns
          const signOffMap = {
            'Implementation': /\*\*Implementation Complete:\*\* _+ Date: _+/,
            'Testing': /\*\*Testing Complete:\*\* _+ Date: _+/,
            'Knowledge': /\*\*Knowledge Documented:\*\* _+ Date: _+/,
            'Approval': /\*\*Project Owner Approval:\*\* _+ Date: _+/
          };
          
          // Check if the sign-off item is valid
          if (!signOffMap[signOffItem]) {
            throw new Error(`Invalid sign-off item: ${signOffItem}. Valid options are: Implementation, Testing, Knowledge, Approval`);
          }
          
          // Get current date
          const currentDate = new Date().toISOString().split('T')[0];
          
          // Replace the sign-off line with the signature and date
          const updatedContent = content.replace(
            signOffMap[signOffItem], 
            `**${signOffItem} Complete:** ${signatureName} Date: ${currentDate}`
          );
          
          // Write the updated content back
          await fs.writeFile(checklistPath, updatedContent);
          
          return {
            content: [
              {
                type: 'text',
                text: `Successfully signed off ${signOffItem} for checklist: ${checklistName} by ${signatureName} on ${currentDate}`,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Checklist not found: ${checklistName} for project ${projectName}.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error signing off checklist: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'read_tacit_knowledge') {
      try {
        const { 
          projectName, 
          documentName = 'list', 
          searchTerm, 
          searchTags, 
          crossProject = true,
          semanticSearch = true,
          similarityThreshold = 0.4 
        } = toolArgs;
        
        console.log(`Reading tacit knowledge documents for project "${projectName}"`);
        
        // Get knowledge directory path for a project
        function getKnowledgeDir(projectName) {
          const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
          return path.join(getStorageRoot(), 'knowledge', safeProjectName);
        }
        
        // Get all project directories in the knowledge root
        async function getAllProjectDirs() {
          const knowledgeRoot = path.join(getStorageRoot(), 'knowledge');
          try {
            const dirs = await storageReaddir(knowledgeRoot);
            return dirs;
          } catch (error) {
            if (error.code === 'ENOENT') {
              return [];
            }
            throw error;
          }
        }
        
        // Get knowledge document path
        async function getKnowledgeDocPath(projectName, docName) {
          const knowledgeDir = getKnowledgeDir(projectName);
          
          // Handle exact match on the full path if provided
          if (docName.endsWith('.md')) {
            return path.join(knowledgeDir, docName);
          }
          
          // Otherwise, try to find the document by partial name
          try {
            const files = await storageReaddir(knowledgeDir);
            const matchingFile = files.find(file => 
              file.includes(docName) && file.endsWith('.md')
            );
            
            if (matchingFile) {
              return path.join(knowledgeDir, matchingFile);
            }
          } catch {
            // Directory doesn't exist, which will be handled in the read function
          }
          
          // If we didn't find a match, just return the path with the name as-is
          return path.join(knowledgeDir, `${docName}.md`);
        }
        
        // List all knowledge documents for a project
        async function listKnowledgeDocs(projectName) {
          const knowledgeDir = getKnowledgeDir(projectName);
          try {
            const files = await storageReaddir(knowledgeDir);
            return files.filter(file => file.endsWith('.md'));
          } catch {
            // Directory doesn't exist, which will be handled in the read function
          }
        }
        
        // Extract tags from knowledge document content
        function extractTags(content) {
          const tagsMatch = content.match(/\*\*Tags:\*\*\s*(.*?)\s*\n/);
          if (tagsMatch && tagsMatch[1]) {
            return tagsMatch[1].split(',').map(tag => tag.trim().toLowerCase());
          }
          return [];
        }
        
        // Enhanced search function with semantic search capability
        async function searchKnowledgeDocs(projects, searchTerm, searchTags, useSemanticSearch = false, threshold = 0.4) {
          const results = [];
          
          // If semantic search is requested and we have a search term
          if (useSemanticSearch && searchTerm && await isModelAvailable()) {
            try {
              console.log(`Using semantic search for: "${searchTerm}" (threshold: ${threshold})`);
              
              // Use vector search for semantic matching
              const vectorResults = await findSimilarDocuments(
                searchTerm,
                projectName, 
                threshold, 
                10  // limit
              );
              
              // Convert vector results to our expected format
              for (const vectorResult of vectorResults) {
                try {
                  const docPath = path.join(getKnowledgeDir(projectName), `${vectorResult.document}.md`);
                  const content = await storageReadFile(docPath, 'utf8');
                  
                  // Extract title and tags from content
                  const titleMatch = content.match(/\*\*Title:\*\*\s*(.*?)\s*\n/);
                  const title = titleMatch ? titleMatch[1] : vectorResult.document;
                  const docTags = extractTags(content);
                  
                  // Apply tag filtering if specified
                  const tags = searchTags ? searchTags.split(',').map(tag => tag.trim().toLowerCase()) : [];
                  const matchesTags = !searchTags || tags.some(tag => docTags.includes(tag));
                  
                  if (matchesTags) {
                    results.push({
                      project: projectName,
                      document: `${vectorResult.document}.md`,
                      title,
                      tags: docTags,
                      path: docPath,
                      similarity: vectorResult.similarity,
                      vectorMatch: true
                    });
                  }
                } catch (error) {
                  console.error(`Error processing vector result: ${error.message}`);
                }
              }
              
              console.log(`Semantic search found ${results.length} matches`);
              return results;
              
            } catch (error) {
              console.error(`Semantic search failed: ${error.message}, falling back to text search`);
              // Fall through to text search
            }
          }
          
          // Text-based search (original implementation + fallback)
          console.log(`Using text search for: "${searchTerm || 'all documents'}"`);
          
          // Parse search tags if provided
          const tags = searchTags ? searchTags.split(',').map(tag => tag.trim().toLowerCase()) : [];
          
          for (const project of projects) {
            const docs = await listKnowledgeDocs(project);
            
            for (const doc of docs) {
              try {
                const docPath = path.join(getKnowledgeDir(project), doc);
                const content = await storageReadFile(docPath, 'utf8');
                
                // Check for search term in content if provided
                const matchesSearchTerm = !searchTerm || content.toLowerCase().includes(searchTerm.toLowerCase());
                
                // Check for tags if provided
                const docTags = extractTags(content);
                const matchesTags = !searchTags || tags.some(tag => docTags.includes(tag));
                
                // Extract title from content
                const titleMatch = content.match(/\*\*Title:\*\*\s*(.*?)\s*\n/);
                const title = titleMatch ? titleMatch[1] : doc.replace('.md', '');
                
                // If matches search criteria, add to results
                if (matchesSearchTerm && matchesTags) {
                  results.push({
                    project,
                    document: doc,
                    title,
                    tags: docTags,
                    path: docPath,
                    textMatch: true
                  });
                }
              } catch {
                // Skip files that can't be read
              }
            }
          }
          
          console.log(`Text search found ${results.length} matches`);
          return results;
        }
        
        // If we're listing all documents or searching
        if (documentName === 'list' || searchTerm || searchTags) {
          // Determine which projects to search
          const projects = crossProject ? 
            await getAllProjectDirs() : 
            [projectName];
          
          if (searchTerm || searchTags) {
            // Perform search across specified projects
            const searchResults = await searchKnowledgeDocs(projects, searchTerm || '', searchTags || '', semanticSearch, similarityThreshold);
            
            if (searchResults.length === 0) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `No knowledge documents found matching the search criteria.`,
                  },
                ],
              };
            }
            
            // Format search results with semantic scoring
            const searchType = semanticSearch ? '🧠 Semantic' : '📝 Text';
            let resultContent = `# ${searchType} Search Results\n\n`;
            resultContent += `Found ${searchResults.length} document(s) matching your criteria:\n\n`;
            
            resultContent += searchResults.map(result => {
              const relativePath = result.document;
              const tagsStr = result.tags.length > 0 ? ` [Tags: ${result.tags.join(', ')}]` : '';
              const similarityStr = result.similarity ? ` (${result.similarity}% similarity)` : '';
              const matchTypeStr = result.vectorMatch ? ' 🧠' : result.textMatch ? ' 📝' : '';
              return `- **${result.title}** (${result.project}/${relativePath})${tagsStr}${similarityStr}${matchTypeStr}`;
            }).join('\n');
            
            return {
              content: [
                {
                  type: 'text',
                  text: resultContent,
                },
              ],
            };
          } else {
            // List all documents for the project(s)
            if (crossProject) {
              // List documents from all projects
              const allDocs = [];
              for (const project of projects) {
                const docs = await listKnowledgeDocs(project);
                for (const doc of docs) {
                  allDocs.push({
                    project,
                    document: doc,
                    title: doc.replace('.md', '')
                  });
                }
              }
              
              if (allDocs.length === 0) {
                return {
                  content: [
                    {
                      type: 'text',
                      text: `No knowledge documents found across all projects.`,
                    },
                  ],
                };
              }
            
              // Group by project
              const docsByProject = {};
              for (const doc of allDocs) {
                if (!docsByProject[doc.project]) {
                  docsByProject[doc.project] = [];
                }
                docsByProject[doc.project].push(doc);
              }
              
              let resultContent = `# Available Knowledge Documents (All Projects)\n\n`;
              resultContent += `Found ${allDocs.length} document(s) across ${Object.keys(docsByProject).length} project(s):\n\n`;
              
              for (const project in docsByProject) {
                resultContent += `## Project: ${project}\n\n`;
                const docs = docsByProject[project];
                for (const doc of docs) {
                  resultContent += `- ${doc.document}\n`;
                }
                resultContent += '\n';
              }
            
              return {
                content: [
                  {
                    type: 'text',
                    text: resultContent,
                  },
                ],
              };
            } else {
              // List documents for single project
              const docs = await listKnowledgeDocs(projectName);
          
              if (docs.length === 0) {
                return {
                  content: [
                    {
                      type: 'text',
                      text: `No knowledge documents found for project ${projectName}.`,
                    },
                  ],
                };
              }
              
              const formattedList = docs.map(doc => `- ${doc}`).join('\n');
              
              return {
                content: [
                  {
                    type: 'text',
                    text: `# Available Knowledge Documents for ${projectName}\n\n${formattedList}`,
                  },
                ],
              };
            }
          }
        } else {
          // Read a specific knowledge document
          const docPath = await getKnowledgeDocPath(projectName, documentName);
          
          try {
            const content = await storageReadFile(docPath, 'utf8');
            
            return {
              content: [
                {
                  type: 'text',
                  text: content,
                },
              ],
            };
          } catch {
            // Directory doesn't exist, which will be handled in the read function
          }
        }
      } catch {
        // Directory doesn't exist, which will be handled in the read function
      }
    } else if (name === 'read_branch_notes') {
      try {
        const { branchName, projectName, commitHash, beforeDate, afterDate, uncommittedOnly, mode } = toolArgs;

        if (mode !== undefined && mode !== 'uncommitted' && mode !== 'raw') {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Error: Invalid mode "${mode}". Valid modes are: raw, uncommitted`,
              },
            ],
          };
        }

        const wantsUncommitted = mode === 'uncommitted' || uncommittedOnly === true || uncommittedOnly === 'true';
        const wantsFilters = Boolean(commitHash || beforeDate || afterDate);
        
        console.log(`Reading branch notes for project "${projectName}", mode: ${mode || 'raw'}, uncommittedOnly: ${Boolean(wantsUncommitted)}, filters: ${wantsFilters}`);
        
        // Get branch note path
        const branchNotePath = getBranchNotePath(projectName, branchName);
        
        // Read branch note content
        let branchNoteContent;
        try {
          branchNoteContent = await storageReadFile(branchNotePath, 'utf-8');
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              content: [
                {
                  type: 'text',
                  text: `No branch note exists yet for branch "${branchName}" in project "${projectName}".`,
                },
              ],
            };
          }
          throw error;
        }

        if (!wantsUncommitted && !wantsFilters) {
          console.log('Returning raw branch note file');
          return {
            content: [
              {
                type: 'text',
                text: branchNoteContent,
              },
            ],
          };
        }
        
        // For uncommitted work, we need to process this differently
        if (wantsUncommitted) {
          console.log('Filtering for uncommitted work');
          
          // Split by section headers (## format in Markdown)
          const sections = branchNoteContent.split('## ').filter(Boolean);
          
          if (sections.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: `Branch note exists but has no entries.`,
                },
              ],
            };
          }
          
          // Log section headers to help debug
          console.log(`Found ${sections.length} sections`);
          
          // Find the last commit separator by looking for the string "COMMIT:"
          const reversedSections = [...sections].reverse();
          const lastCommitIndex = reversedSections.findIndex(section => 
            section.includes('COMMIT:')
          );
          
          console.log(`Last commit separator found at index ${lastCommitIndex}`);
          
          if (lastCommitIndex === -1) {
            // No commit separator found, return all entries
            let resultContent = `# Uncommitted Work in Branch Notes for ${projectName}\n\n`;
            resultContent += `*Note: No commit separators found. Showing all entries.*\n\n`;
            
            for (let i = 0; i < sections.length; i++) {
              const lines = sections[i].split('\n');
              const timestamp = lines[0].trim();
              const content = lines.slice(1).join('\n');
              resultContent += `## ${timestamp}\n${content}\n\n`;
            }
            
            return {
              content: [
                {
                  type: 'text',
                  text: resultContent,
                },
              ],
            };
          }
          
          // Get only entries after the last commit separator
          const entriesSinceCommit = reversedSections.slice(0, lastCommitIndex).reverse();
          
          console.log(`Found ${entriesSinceCommit.length} entries since last commit`);
          
          if (entriesSinceCommit.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No uncommitted work found in branch notes for "${branchName}". All changes have been committed.`,
                },
              ],
            };
          }
          
          let resultContent = `# Uncommitted Work in Branch Notes for ${projectName}\n\n`;
          resultContent += `*Showing ${entriesSinceCommit.length} entries since last commit*\n\n`;
          
          for (const entry of entriesSinceCommit) {
            const lines = entry.split('\n');
            const timestamp = lines[0].trim();
            const content = lines.slice(1).join('\n');
            resultContent += `## ${timestamp}\n${content}\n\n`;
          }
          
          // Return only the uncommitted entries
          return {
            content: [
              {
                type: 'text',
                text: resultContent,
              },
            ],
          };
        }
        
        // For other types of filtering
        // Extract entries from branch note
        const entries = branchNoteContent.split('## ').filter(Boolean);
        if (entries.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `Branch note exists but has no entries.`,
              },
            ],
          };
        }
        
        // Filter entries based on criteria
        const filteredEntries = entries.filter((entry) => {
          // Skip commit separator entries
          if (entry.includes('COMMIT:')) {
            return false;
          }
          
          // Filter by commit hash
          if (commitHash && !entry.includes(commitHash)) {
            return false;
          }
          
          // Filter by date range
          const lines = entry.split('\n');
          const timestamp = lines[0].trim();
          
          let entryDate;
          try {
            entryDate = new Date(timestamp);
            const before = beforeDate ? new Date(beforeDate) >= entryDate : true;
            const after = afterDate ? new Date(afterDate) <= entryDate : true;
            
            return before && after;
          } catch (error) {
            // If we can't parse the date, include the entry by default for safety
            console.error('Failed to parse date:', timestamp, error.message);
            return true;
          }
        });
        
        if (filteredEntries.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `No branch notes found matching the filter criteria.`,
              },
            ],
          };
        }
        
        // Format filtered branch notes with appropriate title
        let resultContent;
        if (commitHash) {
          resultContent = `# Branch Notes for Commit ${commitHash} in ${projectName}\n\n`;
        } else if (beforeDate || afterDate) {
          resultContent = `# Branch Notes for ${projectName} (${afterDate || 'start'} to ${beforeDate || 'now'})\n\n`;
        } else {
          resultContent = `# Filtered Branch Notes for ${projectName}\n\n`;
        }
        
        resultContent += filteredEntries.map(entry => {
          const lines = entry.split('\n');
          const timestamp = lines[0].trim();
          const changes = lines.slice(1).filter(line => line.trim() !== '').join('\n');
          return `## ${timestamp}\n${changes}\n\n`;
        }).join('\n');
        
        return {
          content: [
            {
              type: 'text',
              text: resultContent,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error filtering branch notes: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'search_branch_notes') {
      try {
        const { 
          projectName = 'all',
          searchTerm, 
          branchName,
          semanticSearch = true,
          similarityThreshold = 0.4,
          dateRange,
          maxResults = 30,
          sortBy = 'relevance'
        } = toolArgs;
        
        console.log(`Searching branch notes for: "${searchTerm}"`);
        
        const results = [];
        const storageRoot = getStorageRoot();
        const branchNotesDir = path.join(storageRoot, 'branch_notes');
        
        // Get projects to search
        let projectsToSearch = [];
        if (projectName === 'all') {
          try {
            const dirs = await storageReaddir(branchNotesDir);
            projectsToSearch = dirs.filter(dir => !dir.startsWith('.'));
          } catch (error) {
            projectsToSearch = [];
          }
        } else {
          projectsToSearch = [projectName];
        }
        
        // Search through branch notes using semantic or text search
        if (semanticSearch) {
          // Use findSimilarDocuments for efficient semantic search
          try {
            const embeddingsModule = await import('./embeddings-cpu.js');
            const findSimilarDocuments = embeddingsModule.findSimilarDocuments;
            
            for (const project of projectsToSearch) {
              const embeddingKey = `branch_notes_${project}`;
              
              // Find similar documents using stored embeddings
              const vectorResults = await findSimilarDocuments(
                searchTerm,
                embeddingKey,
                similarityThreshold,
                500 // Get more results since we have multiple entries per branch
              );
              
              // Process each result (including individual entries)
              for (const vectorResult of vectorResults) {
                const entryKey = vectorResult.document;
                const branch = entryKey.replace(/_entry_\d+$/, '');
                const similarity = vectorResult.similarity;
                // Skip if specific branch requested and doesn't match
                if (branchName && !branch.includes(branchName)) {
                  continue;
                }
                
                try {
                  const notePath = path.join(branchNotesDir, project, `${branch}.md`);
                  const content = await storageReadFile(notePath, 'utf8');
                  
                  // Apply date range filter if specified
                  if (dateRange) {
                    const [startDate, endDate] = dateRange.split(',');
                    if (startDate && !content.includes(startDate.substring(0, 7))) continue;
                  }
                  
                  // Check if this is an entry-level match
                  const entryMatch = entryKey.match(/_entry_(\d+)$/);
                  const entryNumber = entryMatch ? parseInt(entryMatch[1]) : null;
                  
                  // Extract context for display
                  const lines = content.split('\n');
                  let contextLines = [];
                  
                  if (entryNumber !== null) {
                    // For entry-level match, extract context from that specific entry
                    const dateHeaders = [];
                    lines.forEach((line, idx) => {
                      if (line.match(/^## \d{4}-\d{2}-\d{2}/)) {
                        dateHeaders.push(idx);
                      }
                    });
                    
                    if (dateHeaders[entryNumber] !== undefined) {
                      const startIdx = dateHeaders[entryNumber];
                      const endIdx = dateHeaders[entryNumber + 1] || lines.length;
                      const entryLines = lines.slice(startIdx, endIdx);
                      
                      // Get the date header
                      const dateHeader = entryLines[0]; // The ## YYYY-MM-DD line
                      
                      // Get meaningful lines from this entry (including section headers, excluding only date separators)
                      const contentLines = entryLines
                        .slice(1)
                        .filter(line => {
                          const trimmed = line.trim();
                          // Keep headers (they might have [STALE INFO] tags) and content lines
                          // Only skip empty lines and separator lines
                          return trimmed && !trimmed.startsWith('---') && !trimmed.match(/^#{5,}/);
                        })
                        .slice(0, 2); // Get 2 lines (could be headers or content)
                      
                      // Combine: [date header, line 1, line 2]
                      contextLines = [dateHeader, ...contentLines];
                    }
                  }
                  
                  // Fallback to file header if entry extraction failed or for overall match
                  if (contextLines.length === 0) {
                    contextLines = lines
                      .filter(line => {
                        const trimmed = line.trim();
                        return trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('---');
                      })
                      .slice(0, 3);
                  }
                  
                  const context = contextLines.map(line => {
                    const trimmed = line.trim();
                    return trimmed.length > 100 ? trimmed.substring(0, 100) + '...' : trimmed;
                  }).join(' | ');
                  
                  // Count keyword matches for reference (even in semantic search)
                  const matchingLines = lines.filter(line => 
                    line.toLowerCase().includes(searchTerm.toLowerCase())
                  );
                  const matchCount = matchingLines.length;
                  
                  results.push({
                    project,
                    branch,
                    type: 'branch-note',
                    context,
                    path: notePath,
                    matchCount,
                    similarity: Math.round(similarity * 1000) / 10, // Convert to percentage
                    entryNumber // null for overall embedding, number for specific entry
                  });
                } catch (error) {
                  // Skip files that can't be read
                }
              }
            }
          } catch (vectorError) {
            console.error(`Semantic search failed, falling back to text search:`, vectorError.message);
            semanticSearch = false; // Fall through to text search below
          }
        }
        
        // Text search (either requested or fallback from semantic failure)
        if (!semanticSearch) {
          for (const project of projectsToSearch) {
            const projectBranchDir = path.join(branchNotesDir, project);
            
            try {
              const branchFiles = await storageReaddir(projectBranchDir);
              const noteFiles = branchFiles.filter(file => file.endsWith('.md'));
              
              for (const noteFile of noteFiles) {
                const branch = noteFile.replace('.md', '');
                
                // Skip if specific branch requested and doesn't match
                if (branchName && !branch.includes(branchName)) {
                  continue;
                }
                
                const notePath = path.join(projectBranchDir, noteFile);
                const content = await storageReadFile(notePath, 'utf8');
                
                // Apply date range filter if specified
                if (dateRange) {
                  const [startDate, endDate] = dateRange.split(',');
                  if (startDate && !content.includes(startDate.substring(0, 7))) continue;
                }
                
                // Text matching
                const isMatch = content.toLowerCase().includes(searchTerm.toLowerCase());
                
                if (isMatch) {
                  // Extract relevant context around the search term
                  const lines = content.split('\n');
                  const matchingLines = lines.filter(line => 
                    line.toLowerCase().includes(searchTerm.toLowerCase())
                  );
                  const matchCount = matchingLines.length;
                  
                  // Get first few matching entries with context
                  const context = matchingLines.slice(0, 3).map(line => {
                    const trimmed = line.trim();
                    return trimmed.length > 100 ? trimmed.substring(0, 100) + '...' : trimmed;
                  }).join(' | ');
                  
                  results.push({
                    project,
                    branch,
                    type: 'branch-note',
                    context,
                    path: notePath,
                    matchCount,
                    entryNumber: null // Keyword search doesn't do entry-level matching
                  });
                }
              }
            } catch (error) {
              console.error(`Error searching project ${project}:`, error.message);
            }
          }
        }
        
        // Sort by relevance - similarity for semantic search, match count for text search
        if (semanticSearch && results.some(r => r.similarity)) {
          results.sort((a, b) => (b.similarity || 0) - (a.similarity || 0));
        } else {
          results.sort((a, b) => b.matchCount - a.matchCount);
        }
        
        if (results.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `No branch notes found matching "${searchTerm}"`,
              },
            ],
          };
        }
        
        // Optional: newest-first by note file mtime (still capped by maxResults)
        if (String(sortBy).toLowerCase() === 'recent') {
          const withMtime = await Promise.all(
            results.map(async (r) => {
              try {
                const st = await storageStat(r.path);
                return { ...r, _mtime: st.mtimeMs };
              } catch {
                return { ...r, _mtime: 0 };
              }
            }),
          );
          withMtime.sort((a, b) => b._mtime - a._mtime);
          for (const r of withMtime) {
            delete r._mtime;
          }
          results.splice(0, results.length, ...withMtime);
        }
        
        // Limit results
        const totalResults = results.length;
        const limitedResults = results.slice(0, maxResults);
        
        // Format results with improved output
        const searchMode = semanticSearch ? '🧠 Semantic-First (AI-powered concept discovery)' : '📝 Text-based (keyword matching)';
        const resultsCount = totalResults > maxResults 
          ? `${maxResults} of ${totalResults} (use maxResults parameter to show more)`
          : `${totalResults}`;
        let output = `# 🔍 Branch Notes Search Results\n\n**Query**: "${searchTerm}"\n**Search Mode**: ${searchMode}\n\n## 📋 Results (${resultsCount})\n\n`;
        
        limitedResults.forEach((result, index) => {
          const num = index + 1;
          const entryInfo = typeof result.entryNumber === 'number' ? ` [Entry #${result.entryNumber}]` : '';
          if (result.similarity) {
            output += `**${num}. ${result.project}/${result.branch}${entryInfo}** 🧠 (${result.similarity}% similarity)\n`;
          } else {
            output += `**${num}. ${result.project}/${result.branch}${entryInfo}** 📝 (${result.matchCount} matches)\n`;
          }
          output += `\`\`\`\n${result.context}\n\`\`\`\n\n`;
        });
        
        return {
          content: [
            {
              type: 'text',
              text: output,
            },
          ],
        };
        
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error searching branch notes: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'archive_branch_note') {
      try {
        const { branchName, projectName, archiveDate = new Date().toISOString().split('T')[0] } = toolArgs;
        const filePath = getBranchNotePath(projectName, branchName);
        const archiveFilePath = getBranchNoteArchivePath(projectName, branchName, archiveDate);
        
        // Ensure the archives directory exists
        await ensureDirectoryExists(archiveFilePath);
        
        console.log(`Archiving branch note at ${filePath} to ${archiveFilePath}`);
        
        // Read the current content
        let content = await storageReadFile(filePath, 'utf-8');
        
        // Archive the branch note
        await fs.writeFile(archiveFilePath, content);
        
        // Delete the original branch note
        await fs.unlink(filePath);
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully archived branch note from ${filePath} to ${archiveFilePath}`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error archiving branch note: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'clear_branch_note') {
      try {
        const { branchName, projectName, createArchive = true, keepHeader = true } = toolArgs;
        const filePath = getBranchNotePath(projectName, branchName);
        const archiveFilePath = getBranchNoteArchivePath(projectName, branchName, new Date().toISOString().split('T')[0]);
        
        // Check if the file exists
        try {
          await storageAccess(filePath);
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              content: [
                {
                  type: 'text',
                  text: `No branch note exists yet for branch "${branchName}" in project "${projectName}".`,
                },
              ],
            };
          }
          throw error;
        }
        
        console.log(`Clearing branch note at ${filePath}`);
        
        // Read the current content
        let content = await storageReadFile(filePath, 'utf-8');
        
        // Archive the branch note if requested
        if (createArchive) {
          // Ensure the archives directory exists
          await ensureDirectoryExists(archiveFilePath);
          console.log(`Archiving to ${archiveFilePath} before clearing`);
          await fs.writeFile(archiveFilePath, content);
        }
        
        // Clear the branch note
        await fs.writeFile(filePath, keepHeader ? `# Branch Note: ${branchName} (${projectName})\n\n` : '');
        
        return {
          content: [
            {
              type: 'text',
              text: `Successfully cleared branch note for ${branchName} in project ${projectName}${createArchive ? ' (archived first)' : ''}`,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error clearing branch note: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'list_all_branch_notes') {
      try {
        const { currentProject, includeEmpty = false, maxItems } = toolArgs;
        const maxItemsN =
          maxItems != null && Number(maxItems) > 0 ? Math.min(10000, Math.floor(Number(maxItems))) : null;
        const storageRoot = getStorageRoot();
        const branchNotesDir = path.join(storageRoot, 'branch_notes');
        
        console.log('Listing all branch notes from', branchNotesDir);
        
        // Get all project directories
        let projectDirs = [];
        try {
          projectDirs = await storageReaddir(branchNotesDir);
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              content: [
                {
                  type: 'text',
                  text: 'No branch notes directory found. Create some branch notes first.',
                },
              ],
            };
          }
          throw error;
        }
        
        // Collect all branch notes organized by branch name
        let branchGroups = {};
        let projectBranchCounts = {};
        
        for (const projectName of projectDirs) {
          const projectPath = path.join(branchNotesDir, projectName);
          let stat;
          try {
            stat = await storageStat(projectPath);
          } catch {
            continue;
          }
          
          if (!stat.isDirectory()) continue;
          
          projectBranchCounts[projectName] = 0;
          
          try {
            const branchFiles = await storageReaddir(projectPath);
            
            for (const branchFile of branchFiles) {
              if (!branchFile.endsWith('.md')) continue;
              
              const branchName = branchFile.replace('.md', '');
              const branchFilePath = path.join(projectPath, branchFile);
              
              // Read file to check if it has content (optional)
              let hasContent = true;
              if (!includeEmpty) {
                try {
                  const content = await storageReadFile(branchFilePath, 'utf-8');
                  // Check if file has content beyond just header
                  const lines = content.split('\n').filter(line => line.trim());
                  hasContent = lines.length > 1; // More than just header
                } catch (error) {
                  hasContent = false;
                }
              }
              
              if (hasContent || includeEmpty) {
                if (!branchGroups[branchName]) {
                  branchGroups[branchName] = [];
                }
                
                branchGroups[branchName].push({
                  projectName,
                  branchName,
                  filePath: branchFilePath,
                  isCurrentProject: currentProject === projectName
                });
                
                projectBranchCounts[projectName]++;
              }
            }
          } catch (error) {
            console.error(`Error reading project ${projectName}:`, error.message);
          }
        }
        
        const totalFilesBeforeFilter = Object.values(branchGroups).flat().length;
        if (maxItemsN && totalFilesBeforeFilter > maxItemsN) {
          const flat = Object.values(branchGroups).flat();
          const withMtime = await Promise.all(
            flat.map(async (e) => {
              try {
                const st = await storageStat(e.filePath);
                return { ...e, mtime: st.mtimeMs };
              } catch {
                return { ...e, mtime: 0 };
              }
            }),
          );
          withMtime.sort((a, b) => b.mtime - a.mtime);
          const kept = withMtime.slice(0, maxItemsN);
          branchGroups = {};
          projectBranchCounts = {};
          for (const k of kept) {
            if (!branchGroups[k.branchName]) {
              branchGroups[k.branchName] = [];
            }
            branchGroups[k.branchName].push({
              projectName: k.projectName,
              branchName: k.branchName,
              filePath: k.filePath,
              isCurrentProject: currentProject === k.projectName,
            });
            projectBranchCounts[k.projectName] = (projectBranchCounts[k.projectName] || 0) + 1;
          }
        }
        
        // Sort branches by priority: main, stage, then alphabetically
        const sortedBranchNames = Object.keys(branchGroups).sort((a, b) => {
          if (a === 'main') return -1;
          if (b === 'main') return 1;
          if (a === 'stage') return -1;
          if (b === 'stage') return 1;
          return a.localeCompare(b);
        });
        
        // Build response
        let response = '# All Branch Notes\n\n';
        
        // Summary
        const totalBranches = sortedBranchNames.length;
        const totalProjects = Object.keys(projectBranchCounts).length;
        const totalFiles = Object.values(branchGroups).flat().length;
        
        const filterNote =
          maxItemsN && totalFilesBeforeFilter > maxItemsN
            ? ` (showing ${totalFiles} most recently modified of ${totalFilesBeforeFilter} — maxItems=${maxItemsN})`
            : '';
        response += `**Summary:** ${totalFiles} branch notes across ${totalBranches} branches in ${totalProjects} projects${filterNote}\n\n`;
        
        // Project breakdown
        response += '**Projects:**\n';
        Object.entries(projectBranchCounts)
          .sort(([a], [b]) => a.localeCompare(b))
          .forEach(([project, count]) => {
            const marker = currentProject === project ? ' ← Current' : '';
            response += `- ${project}: ${count} branches${marker}\n`;
          });
        response += '\n---\n\n';
        
        // List by branch
        for (const branchName of sortedBranchNames) {
          const branches = branchGroups[branchName];
          response += `## Branch: ${branchName}\n\n`;
          
          // Sort projects within each branch alphabetically
          branches.sort((a, b) => a.projectName.localeCompare(b.projectName));
          
          branches.forEach(branch => {
            const currentMarker = branch.isCurrentProject ? ' ★' : '';
            response += `- **${branch.projectName}**${currentMarker}\n`;
            response += `  - Path: \`${branch.filePath}\`\n`;
          });
          
          response += '\n';
        }
        
        if (totalFiles === 0) {
          response = 'No branch notes found. Create some branch notes first using update_branch_note.';
        }
        
        return {
          content: [
            {
              type: 'text',
              text: response,
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error listing branch notes: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'timeline_reconstruction') {
      try {
        const { 
          projectName, 
          branchName, 
          dateRange, 
          includeCommits = true, 
          includeEntries = true,
          showFullTimeline = false
        } = toolArgs;
        
        console.log(`Timeline reconstruction for project: ${projectName || 'ALL'}, branch: ${branchName || 'ALL'}`);
        
        const timeline = await reconstructTimeline(projectName, branchName, dateRange, includeCommits, includeEntries, showFullTimeline);
        
        return {
          content: [
            {
              type: 'text',
              text: timeline,
            },
          ],
        };
      } catch (error) {
        console.error(`Error reconstructing timeline: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error reconstructing timeline: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'comprehensive_knowledge_search') {
      try {
        const { 
          searchTerm, 
          semanticSearch = true, 
          similarityThreshold = 0.55, 
          includeArchives = false, 
          maxResults = 10, 
          fileTypes = 'all', 
          projectName 
        } = toolArgs;

        // Initialize embeddings if semantic search enabled
        let semanticSearchEnabled = false;
        let findSimilarDocuments = null;
        
        if (semanticSearch) {
          try {
            const embeddingsModule = await import('./embeddings-cpu.js');
            findSimilarDocuments = embeddingsModule.findSimilarDocuments;
            semanticSearchEnabled = await embeddingsModule.isModelAvailable();
          } catch (error) {
            // Graceful fallback to text search
            semanticSearchEnabled = false;
          }
        }

        // Multi-token text match: prefer phrase, else require all tokens (len>2)
        const queryTokens = String(searchTerm)
          .toLowerCase()
          .split(/[^a-z0-9_-]+/)
          .filter((t) => t.length > 2);
        function textMatchesContent(content) {
          const lower = content.toLowerCase();
          const phrase = String(searchTerm).toLowerCase().trim();
          if (phrase && lower.includes(phrase)) return true;
          if (queryTokens.length === 0) return lower.includes(phrase);
          return queryTokens.every((t) => lower.includes(t));
        }

        let response = `# 🔍 Comprehensive Knowledge Search\n\n`;
        response += `**Query**: "${searchTerm}"\n`;
        response += `**Search Mode**: ${semanticSearchEnabled ? '🧠 Semantic-First (AI-powered concept discovery)' : '📝 Text-based (keyword matching)'}\n`;
        if (projectName) response += `**Project**: ${projectName}\n`;
        response += `**File Types**: ${fileTypes}\n`;
        response += `**Include Archives**: ${includeArchives}\n\n`;

        const results = [];
        const cortexDir = getStorageRoot();

        // Helper function to search using stored embeddings
        async function searchWithStoredEmbeddings(projectKey, type, basePath) {
          if (!semanticSearchEnabled || !findSimilarDocuments) return [];
          
          try {
            const vectorResults = await findSimilarDocuments(
              searchTerm,
              projectKey,
              similarityThreshold,
              Math.max(maxResults * 3, maxResults)
            );
            
            const semanticResults = [];
            for (const vectorResult of vectorResults) {
              try {
                // Build path based on type
                let docPath;
                let displayProject = projectKey;
                
                if (type === 'Tacit Knowledge') {
                  docPath = path.join(basePath, `${vectorResult.document}.md`);
                } else if (type === 'Branch Note') {
                  // Extract project from key: branch_notes_cursor-cortex -> cursor-cortex
                  displayProject = projectKey.replace('branch_notes_', '');
                  docPath = path.join(basePath, `${vectorResult.document}.md`);
                } else if (type === 'Context File') {
                  // Extract project from key: context_cursor-cortex -> cursor-cortex  
                  displayProject = projectKey.replace('context_', '');
                  docPath = path.join(basePath, `${vectorResult.document}.md`);
                } else if (type === 'Archive') {
                  docPath = path.join(basePath, `${vectorResult.document}.md`);
                  displayProject = 'archives';
                }
                
                if (docPath) {
                  const content = await storageReadFile(docPath, 'utf8');
                  const preview = content.split('\n').slice(0, 10).filter(line => line.trim()).join('\n').substring(0, 300);
                  
                  semanticResults.push({
                    type,
                    project: displayProject,
                    file: `${vectorResult.document}.md`,
                    path: docPath,
                    preview: preview + (preview.length >= 300 ? '...' : ''),
                    matchType: 'semantic',
                    semanticScore: vectorResult.similarity,
                    wordCount: content.split(/\s+/).length
                  });
                }
              } catch (error) {
                // Skip files that can't be read
              }
            }
            
            return semanticResults;
          } catch (error) {
            return [];
          }
        }

        // Helper function for text search (fallback)
        async function searchWithText(directory, filePattern, type) {
          const textResults = [];
          
          try {
            const files = await storageReaddir(directory, { withFileTypes: true });
            
            for (const file of files) {
              const filePath = path.join(directory, file.name);
              
              if (file.isDirectory()) {
                // Recursively search subdirectories (projects)
                if (!projectName || file.name === projectName) {
                  const subResults = await searchWithText(filePath, filePattern, type);
                  textResults.push(...subResults);
                }
              } else if (file.isFile() && filePattern.test(file.name)) {
                try {
                  const content = await storageReadFile(filePath, 'utf8');
                  
                  if (textMatchesContent(content)) {
                    // Extract context around match
                    const lines = content.split('\n');
                    let matchLine = -1;
                    const lowerQuery = String(searchTerm).toLowerCase().trim();
                    
                    // Find the line with the match (phrase or any query token)
                    for (let i = 0; i < lines.length; i++) {
                      const ll = lines[i].toLowerCase();
                      if (
                        (lowerQuery && ll.includes(lowerQuery)) ||
                        queryTokens.some((t) => ll.includes(t))
                      ) {
                        matchLine = i;
                        break;
                      }
                    }
                    
                    // Extract context (5 lines before and after match)
                    let contextLines = [];
                    if (matchLine >= 0) {
                      const start = Math.max(0, matchLine - 5);
                      const end = Math.min(lines.length, matchLine + 6);
                      contextLines = lines.slice(start, end);
                    } else {
                      contextLines = lines.slice(0, 10).filter(line => line.trim());
                    }
                    
                    const preview = contextLines.join('\n').substring(0, 300);
                    const projectMatch = filePath.match(/\.(?:local-cortex|cursor-cortex)[\/\\](?:knowledge|branch_notes|context|embeddings)[\/\\]([^\/\\]+)[\/\\]/);
                    const detectedProject = projectMatch ? projectMatch[1] : 'unknown';
                    
                    textResults.push({
                      type,
                      project: detectedProject,
                      file: file.name,
                      path: filePath,
                      preview: preview + (preview.length >= 300 ? '...' : ''),
                      matchType: 'text',
                      semanticScore: 0,
                      wordCount: content.split(/\s+/).length
                    });
                  }
                } catch (error) {
                  // Skip files that can't be read
                }
              }
            }
          } catch (error) {
            // Skip directories that can't be accessed
          }
          
          return textResults;
        }

        // Search different file types with semantic-first approach
        if (fileTypes === 'all' || fileTypes === 'tacit_knowledge') {
          // Get projects to search for tacit knowledge
          const knowledgeRoot = path.join(cortexDir, 'knowledge');
          let projects = [];
          
          if (projectName) {
            projects = [projectName];
          } else {
            try {
              const dirs = await storageReaddir(knowledgeRoot);
              projects = dirs.filter(dir => !dir.startsWith('.'));
            } catch (error) {
              projects = [];
            }
          }
          
          // Try semantic search first for each project
          let semanticFound = false;
          if (semanticSearchEnabled) {
            for (const project of projects) {
              const projectPath = path.join(knowledgeRoot, project);
              const semanticResults = await searchWithStoredEmbeddings(project, 'Tacit Knowledge', projectPath);
              if (semanticResults.length > 0) {
                results.push(...semanticResults);
                semanticFound = true;
              }
            }
          }
          
          // If no semantic results, fall back to text search
          if (!semanticFound) {
            const textResults = await searchWithText(knowledgeRoot, /\.md$/, 'Tacit Knowledge');
            results.push(...textResults);
          }
        }
        
        if (fileTypes === 'all' || fileTypes === 'branch_notes') {
          const branchNotesRoot = path.join(cortexDir, 'branch_notes');
          let projects = [];
          
          if (projectName) {
            projects = [projectName];
          } else {
            try {
              const dirs = await storageReaddir(branchNotesRoot);
              projects = dirs.filter(dir => !dir.startsWith('.'));
            } catch (error) {
              projects = [];
            }
          }
          
          // Try semantic search first for each project
          let semanticFound = false;
          if (semanticSearchEnabled) {
            for (const project of projects) {
              const projectPath = path.join(branchNotesRoot, project);
              const projectKey = `branch_notes_${project}`;
              const semanticResults = await searchWithStoredEmbeddings(projectKey, 'Branch Note', projectPath);
              if (semanticResults.length > 0) {
                results.push(...semanticResults);
                semanticFound = true;
              }
            }
          }
          
          // If no semantic results, fall back to text search
          if (!semanticFound) {
            const textResults = await searchWithText(branchNotesRoot, /\.md$/, 'Branch Note');
            results.push(...textResults);
          }
        }
        
        if (fileTypes === 'all' || fileTypes === 'context') {
          const contextRoot = path.join(cortexDir, 'context');
          let projects = [];
          
          if (projectName) {
            projects = [projectName];
          } else {
            try {
              const dirs = await storageReaddir(contextRoot);
              projects = dirs.filter(dir => !dir.startsWith('.'));
            } catch (error) {
              projects = [];
            }
          }
          
          // Try semantic search first for each project
          let semanticFound = false;
          if (semanticSearchEnabled) {
            for (const project of projects) {
              const projectPath = path.join(contextRoot, project);
              const projectKey = `context_${project}`;
              const semanticResults = await searchWithStoredEmbeddings(projectKey, 'Context File', projectPath);
              if (semanticResults.length > 0) {
                results.push(...semanticResults);
                semanticFound = true;
              }
            }
          }
          
          // If no semantic results, fall back to text search
          if (!semanticFound) {
            const textResults = await searchWithText(contextRoot, /\.md$/, 'Context File');
            results.push(...textResults);
          }
        }
        
        if ((fileTypes === 'all' || fileTypes === 'archives') && includeArchives) {
          const archiveDir = path.join(cortexDir, 'archive');
          
          // Try semantic search first for archives
          let semanticFound = false;
          if (semanticSearchEnabled) {
            const semanticResults = await searchWithStoredEmbeddings('archives', 'Archive', archiveDir);
            if (semanticResults.length > 0) {
              results.push(...semanticResults);
              semanticFound = true;
            }
          }
          
          // If no semantic results, fall back to text search
          if (!semanticFound) {
            const textResults = await searchWithText(archiveDir, /\.md$/, 'Archive');
            results.push(...textResults);
          }
        }

        // Sort: project match boost → semantic score → text wordCount
        results.sort((a, b) => {
          if (projectName) {
            const aLocal = a.project === projectName || String(a.project).endsWith(projectName) ? 1 : 0;
            const bLocal = b.project === projectName || String(b.project).endsWith(projectName) ? 1 : 0;
            if (aLocal !== bLocal) return bLocal - aLocal;
          }
          if (a.matchType === 'semantic' && b.matchType === 'semantic') {
            return b.semanticScore - a.semanticScore;
          }
          if (a.matchType === 'semantic' && b.matchType === 'text') return -1;
          if (a.matchType === 'text' && b.matchType === 'semantic') return 1;
          return b.wordCount - a.wordCount;
        });

        // Limit results
        const limitedResults = results.slice(0, maxResults);

        if (limitedResults.length === 0) {
          response += `❌ **No results found** for "${searchTerm}"\n\n`;
          response += `💡 **Try:**\n`;
          response += `- Different search terms or concepts\n`;
          response += `- Lower similarity threshold (current: ${similarityThreshold})\n`;
          response += `- Broader file type filter\n`;
          response += `- Including archives if disabled\n`;
        } else {
          response += `## 📋 Results (${limitedResults.length}${results.length > maxResults ? ` of ${results.length}` : ''})\n\n`;
          
          // Group by type
          const groupedResults = {};
          limitedResults.forEach(result => {
            if (!groupedResults[result.type]) groupedResults[result.type] = [];
            groupedResults[result.type].push(result);
          });

          for (const [type, typeResults] of Object.entries(groupedResults)) {
            response += `### ${getTypeIcon(type)} ${type}\n\n`;
            
            typeResults.forEach((result, index) => {
              const matchIcon = result.matchType === 'semantic' ? '🧠' : '📝';
              const scoreDisplay = result.matchType === 'semantic' ? ` (${(result.semanticScore * 100).toFixed(1)}% similarity)` : '';
              
              response += `**${index + 1}. ${result.project}/${result.file}** ${matchIcon}${scoreDisplay}\n`;
              response += `\`\`\`\n${result.preview}\n\`\`\`\n\n`;
            });
          }

          response += `## 📊 Search Summary\n\n`;
          response += `- **Total Results**: ${results.length}\n`;
          response += `- **Semantic Matches**: ${results.filter(r => r.matchType === 'semantic').length}\n`;
          response += `- **Text Matches**: ${results.filter(r => r.matchType === 'text').length}\n`;
          response += `- **Projects Covered**: ${new Set(results.map(r => r.project)).size}\n`;
          response += `- **File Types**: ${Object.keys(groupedResults).join(', ')}\n\n`;

          if (semanticSearchEnabled) {
            response += `🧠 **Semantic search enabled** - Results ranked by conceptual relevance\n`;
          } else {
            response += `📝 **Text search mode** - Consider installing TensorFlow.js for semantic capabilities\n`;
          }
        }

        function getTypeIcon(type) {
          const icons = {
            'Branch Note': '🌿',
            'Tacit Knowledge': '🧠',
            'Context File': '📋',
            'Project Context': '🎯',
            'Archive': '📦'
          };
          return icons[type] || '📄';
        }

        return {
          content: [{ type: 'text', text: response }],
        };

      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: `❌ **Error during comprehensive knowledge search:**\n\n${error.message}` }],
        };
      }

    } else if (name === 'request_critical_thinking_space') {
      try {
        const { topic, projectName, context = '', analysisId } = toolArgs;
        
        // Generate analysis ID if not provided
        const id = analysisId || `${topic.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now()}`;
        
        console.log(`Creating critical thinking space: ${id} for project: ${projectName}`);
        
        // Create analysis directory structure
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, id);
        await fs.mkdir(analysisDir, { recursive: true });
        
        // Create semaphore file
        const semaphore = {
          analysisId: id,
          topic,
          projectName,
          context,
          createdAt: new Date().toISOString(),
          perspectives: {
            white: { completed: false, completedAt: null },
            red: { completed: false, completedAt: null },
            black: { completed: false, completedAt: null },
            yellow: { completed: false, completedAt: null },
            green: { completed: false, completedAt: null },
            blue: { completed: false, completedAt: null }
          },
          synthesis: {
            spaceRequested: false,
            spaceCreatedAt: null,
            steps: {
              conflict_identification: { completed: false, completedAt: null, guidanceRequested: false },
              priority_weighting: { completed: false, completedAt: null, guidanceRequested: false },
              integration: { completed: false, completedAt: null, guidanceRequested: false },
              recommendation_generation: { completed: false, completedAt: null, guidanceRequested: false },
              implementation_planning: { completed: false, completedAt: null, guidanceRequested: false }
            },
            completed: false,
            completedAt: null
          },
          isComplete: false,
          completedAt: null
        };
        
        await fs.writeFile(
          path.join(analysisDir, 'semaphore.json'),
          JSON.stringify(semaphore, null, 2)
        );
        
        // Create topic file
        const topicContent = `# Critical Thinking Analysis: ${topic}

**Project:** ${projectName}  
**Analysis ID:** ${id}  
**Created:** ${new Date().toISOString()}

## Topic
${topic}

## Context
${context || 'No additional context provided.'}

## Six Thinking Hats Analysis

This analysis requires completion of all six perspectives before final decision:

- 🤍 **White Hat** - Facts, data, information
- ❤️ **Red Hat** - Emotions, feelings, intuition  
- 🖤 **Black Hat** - Caution, critical thinking, problems
- 💛 **Yellow Hat** - Benefits, optimism, value
- 💚 **Green Hat** - Creativity, alternatives, innovation
- 💙 **Blue Hat** - Process, next steps, metacognition

---
*Use check_critical_thinking_status to see progress and add_perspective to contribute analysis.*
`;
        
        await fs.writeFile(path.join(analysisDir, 'topic.md'), topicContent);
        
        return {
          content: [
            {
              type: 'text',
              text: `🧠 Critical thinking space created!

**Analysis ID:** ${id}  
**Topic:** ${topic}  
**Project:** ${projectName}

📁 Workspace: ~/.local-cortex/critical_thinking/${projectName}/${id}/

🎯 **Next Steps:**
1. Use check_critical_thinking_status to see what perspectives are needed
2. Use add_perspective to add each Six Thinking Hats analysis
3. Complete all 6 perspectives for final analysis

⚠️  **Analysis incomplete** - No perspectives added yet`,
            },
          ],
        };
      } catch (error) {
        console.error(`Error creating critical thinking space: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error creating critical thinking space: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'check_critical_thinking_status') {
      try {
        const { analysisId, projectName } = toolArgs;
        
        console.log(`Checking critical thinking status for: ${analysisId}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        try {
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          const semaphore = JSON.parse(semaphoreContent);
          
          const perspectiveNames = {
            white: '🤍 White Hat (Facts & Data)',
            red: '❤️ Red Hat (Emotions & Intuition)', 
            black: '🖤 Black Hat (Caution & Problems)',
            yellow: '💛 Yellow Hat (Benefits & Optimism)',
            green: '💚 Green Hat (Creativity & Alternatives)',
            blue: '💙 Blue Hat (Process & Next Steps)'
          };
          
          const completed = Object.entries(semaphore.perspectives)
            .filter(([_, data]) => data.completed);
          const missing = Object.entries(semaphore.perspectives)
            .filter(([_, data]) => !data.completed);
          const allPerspectivesComplete = missing.length === 0;
          
          let statusReport = `🧠 **Critical Thinking Analysis Status**

**Topic:** "${semaphore.topic}"  
**Analysis ID:** ${analysisId}  
**Project:** ${projectName}  
**Created:** ${new Date(semaphore.createdAt).toLocaleString()}

## Phase 1: Perspective Gathering
**Progress:** ${completed.length}/6 perspectives completed

### ✅ Completed Perspectives:
${completed.length > 0 ? 
  completed.map(([perspective, data]) => 
    `- ${perspectiveNames[perspective]} - ${new Date(data.completedAt).toLocaleString()}`
  ).join('\n') : 
  '(None completed yet)'}

### ❌ Missing Perspectives:
${missing.length > 0 ?
  missing.map(([perspective]) => 
    `- ${perspectiveNames[perspective]} - **REQUIRED**`
  ).join('\n') :
  '✅ All perspectives complete!'}

## Phase 2: Synthesis & Integration
**Status:** ${semaphore.synthesis && semaphore.synthesis.completed ? 
  `✅ Complete - ${new Date(semaphore.synthesis.completedAt).toLocaleString()}` : 
  (semaphore.synthesis && semaphore.synthesis.spaceRequested ? 
    `🔄 In Progress - ${Object.values(semaphore.synthesis.steps).filter(s => s.completed).length}/5 steps complete` :
    (allPerspectivesComplete ? '🔄 Ready for synthesis' : '⏸️ Waiting for all perspectives'))}
`;

          if (semaphore.isComplete) {
            statusReport += `\n\n🎉 **CRITICAL THINKING ANALYSIS COMPLETE!**  
✅ All Six Thinking Hats perspectives documented  
✅ Comprehensive synthesis generated  
📄 Full analysis available in synthesis.md  
🎯 Ready for informed decision making!`;
          } else if (allPerspectivesComplete && (!semaphore.synthesis || !semaphore.synthesis.completed)) {
            if (!semaphore.synthesis.spaceRequested) {
              statusReport += `\n\n🎯 **PERSPECTIVES COMPLETE - SYNTHESIS NEEDED!**  
✅ All Six Thinking Hats documented  
🔄 **Next Step:** Use request_synthesis_space to start stepped synthesis  
⚠️ Analysis incomplete until synthesis phase completed`;
            } else {
              const completedSteps = Object.values(semaphore.synthesis.steps).filter(s => s.completed).length;
              const remainingSteps = Object.entries(semaphore.synthesis.steps)
                .filter(([_, data]) => !data.completed)
                .map(([step]) => step.replace(/_/g, ' '))
                .join(', ');
              
              statusReport += `\n\n🔄 **SYNTHESIS IN PROGRESS**  
✅ All Six Thinking Hats documented  
📊 Synthesis Progress: ${completedSteps}/5 steps complete  

**Remaining Steps:** ${remainingSteps}  
🔄 **Next:** Use request_synthesis_step_guidance for next step`;
            }
          } else {
            statusReport += `\n\n⚠️  **Analysis incomplete** - ${missing.length} perspective${missing.length !== 1 ? 's' : ''} remaining  
🚫 Synthesis blocked until all hats complete  

**Next:** Use add_perspective to complete missing analyses`;
          }
          
          return {
            content: [
              {
                type: 'text',
                text: statusReport,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Critical thinking analysis not found: ${analysisId} for project ${projectName}. Use request_critical_thinking_space to create it.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        console.error(`Error checking critical thinking status: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error checking critical thinking status: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'request_thinking_guidance') {
      try {
        const { analysisId, projectName, perspective } = toolArgs;
        
        console.log(`Requesting thinking guidance for ${perspective} hat in analysis: ${analysisId}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        // Validate perspective
        const validPerspectives = ['white', 'red', 'black', 'yellow', 'green', 'blue'];
        if (!validPerspectives.includes(perspective)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Invalid perspective: ${perspective}. Must be one of: ${validPerspectives.join(', ')}`,
              },
            ],
          };
        }
        
        // Read and update semaphore to track guidance request
        let semaphore;
        try {
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          semaphore = JSON.parse(semaphoreContent);
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Analysis not found: ${analysisId}. Use request_critical_thinking_space first.`,
                },
              ],
            };
          }
          throw error;
        }
        
        // Initialize guidance tracking if not exists
        if (!semaphore.guidanceRequested) {
          semaphore.guidanceRequested = {};
        }
        
        // Mark guidance as requested for this perspective
        semaphore.guidanceRequested[perspective] = {
          requested: true,
          requestedAt: new Date().toISOString()
        };
        
        await fs.writeFile(semaphorePath, JSON.stringify(semaphore, null, 2));
        
        // Return thinking guidance for this perspective
        const thinkingGuidance = {
          white: `🤍 **WHITE HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- What do we know for certain? What are the objective facts?
- What information is missing? What data do we need?
- What evidence supports or contradicts this approach?
- What are the measurable, verifiable aspects?

**Think factually and objectively. Focus on data, evidence, and information gaps.**`,
          
          red: `❤️ **RED HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- How does this FEEL? Trust your gut reactions
- What emotional responses might users/stakeholders have?
- What does your intuition say about risks/opportunities?
- What hunches or instincts emerge about this decision?

**Think emotionally and intuitively. Trust feelings, hunches, and gut reactions.**`,
          
          black: `🖤 **BLACK HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- What could go wrong? What are the potential problems?
- What risks and obstacles might we encounter?
- What weaknesses exist in this approach?
- Why might this fail? What are the downsides?

**Think critically and cautiously. Focus on risks, problems, and potential failures.**`,
          
          yellow: `💛 **YELLOW HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- What are the benefits and positive outcomes?
- Why might this succeed? What advantages exist?
- What opportunities does this create?
- What value and optimistic possibilities emerge?

**Think positively and optimistically. Focus on benefits, value, and success potential.**`,
          
          green: `💚 **GREEN HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- What alternative approaches exist? Think creatively!
- What new ideas or innovations could emerge?
- How could we do this differently or better?
- What provocative questions or concepts arise?

**Think creatively and innovatively. Generate alternatives, ideas, and possibilities.**`,
          
          blue: `💙 **BLUE HAT THINKING GUIDANCE:**

Before analyzing, focus on:
- How should we proceed? What's the process?
- What steps need to be taken next?
- How do we organize and prioritize actions?
- What's the overall plan and framework?

**Think systematically about process. Focus on planning, organization, and next steps.**`
        };
        
        return {
          content: [
            {
              type: 'text',
              text: `${thinkingGuidance[perspective]}

🎯 **Now use add_perspective to submit your ${perspective.toUpperCase()} HAT analysis following this thinking approach.**`,
            },
          ],
        };
        
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error requesting thinking guidance: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'add_perspective') {
      try {
        const { analysisId, projectName, perspective, analysis } = toolArgs;
        
        console.log(`Adding ${perspective} hat perspective to analysis: ${analysisId}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        // Validate perspective
        const validPerspectives = ['white', 'red', 'black', 'yellow', 'green', 'blue'];
        if (!validPerspectives.includes(perspective)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Invalid perspective: ${perspective}. Must be one of: ${validPerspectives.join(', ')}`,
              },
            ],
          };
        }
        
        try {
          // Read and update semaphore
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          const semaphore = JSON.parse(semaphoreContent);
          
          // Check if perspective already completed
          if (semaphore.perspectives[perspective].completed) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ ${perspective.toUpperCase()} Hat perspective already completed for this analysis. Each perspective can only be added once.`,
                },
              ],
            };
          }
          
          // ENFORCE: Check if thinking guidance was requested first
          if (!semaphore.guidanceRequested || !semaphore.guidanceRequested[perspective]?.requested) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ **GUIDANCE REQUIRED FIRST!**

You must call request_thinking_guidance for ${perspective.toUpperCase()} Hat before adding analysis.

🎯 **Proper workflow:**
1. Call request_thinking_guidance with perspective: "${perspective}"
2. Read the thinking guidance carefully
3. Analyze following that thinking approach  
4. Call add_perspective with your analysis

This enforces proper Six Thinking Hats methodology!`,
                },
              ],
            };
          }
          
          // Update semaphore
          semaphore.perspectives[perspective] = {
            completed: true,
            completedAt: new Date().toISOString()
          };
          
          // Check if all perspectives complete (but don't mark full analysis complete yet)
          const allPerspectivesComplete = Object.values(semaphore.perspectives).every(p => p.completed);
          // Analysis is only complete when all synthesis steps are also done
          const allSynthesisStepsComplete = Object.values(semaphore.synthesis.steps).every(s => s.completed);
          if (allPerspectivesComplete && allSynthesisStepsComplete && !semaphore.isComplete) {
            semaphore.synthesis.completed = true;
            semaphore.synthesis.completedAt = new Date().toISOString();
            semaphore.isComplete = true;
            semaphore.completedAt = new Date().toISOString();
          }
          
          await fs.writeFile(semaphorePath, JSON.stringify(semaphore, null, 2));
          
          // Save perspective analysis
          const perspectiveNames = {
            white: 'White Hat - Facts & Data',
            red: 'Red Hat - Emotions & Intuition',
            black: 'Black Hat - Caution & Problems', 
            yellow: 'Yellow Hat - Benefits & Optimism',
            green: 'Green Hat - Creativity & Alternatives',
            blue: 'Blue Hat - Process & Next Steps'
          };
          
          const perspectiveContent = `# ${perspectiveNames[perspective]}

**Analysis ID:** ${analysisId}  
**Topic:** ${semaphore.topic}  
**Added:** ${new Date().toISOString()}

## Analysis

${analysis}

---
*Part of Six Thinking Hats critical thinking analysis*
`;
          
          await fs.writeFile(
            path.join(analysisDir, `${perspective}_hat.md`),
            perspectiveContent
          );
          
          let result = `✅ **${perspective.toUpperCase()} Hat perspective added successfully!**

Your ${perspective.toUpperCase()} HAT analysis has been recorded.

**Topic:** ${semaphore.topic}  
**Analysis ID:** ${analysisId}

`;
          
          if (allPerspectivesComplete) {
            result += `🎯 **ALL PERSPECTIVES COMPLETE - READY FOR SYNTHESIS!**

All Six Thinking Hats perspectives have been documented:
✅ White Hat (Facts & Data)  
✅ Red Hat (Emotions & Intuition)  
✅ Black Hat (Caution & Problems)  
✅ Yellow Hat (Benefits & Optimism)  
✅ Green Hat (Creativity & Alternatives)  
✅ Blue Hat (Process & Next Steps)  

🔄 **Next Step:** Use request_synthesis_space to start stepped synthesis process

⚠️ **Analysis incomplete** until synthesis phase is completed`;
          } else {
            const remaining = Object.entries(semaphore.perspectives)
              .filter(([_, data]) => !data.completed)
              .map(([p]) => p)
              .join(', ');
            
            result += `**Progress:** ${Object.values(semaphore.perspectives).filter(p => p.completed).length}/6 perspectives complete

**Still needed:** ${remaining}  
Use check_critical_thinking_status to see detailed progress.`;
          }
          
          return {
            content: [
              {
                type: 'text',
                text: result,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Critical thinking analysis not found: ${analysisId} for project ${projectName}. Use request_critical_thinking_space to create it.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        console.error(`Error adding perspective: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error adding perspective: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'request_synthesis_space') {
      try {
        const { analysisId, projectName } = toolArgs;
        
        console.log(`Requesting synthesis space: ${analysisId} for project: ${projectName}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        try {
          // Read and validate semaphore
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          const semaphore = JSON.parse(semaphoreContent);
          
          // Check if all perspectives are complete
          const allPerspectivesComplete = Object.values(semaphore.perspectives).every(p => p.completed);
          if (!allPerspectivesComplete) {
            const missing = Object.entries(semaphore.perspectives)
              .filter(([_, data]) => !data.completed)
              .map(([p]) => p)
              .join(', ');
            
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ **Cannot start synthesis - Missing perspectives!**

All Six Thinking Hats perspectives must be completed before synthesis.

**Missing:** ${missing}

Complete all perspectives first using add_perspective, then return for synthesis.`,
                },
              ],
            };
          }
          
          // Check if synthesis space already requested
          if (semaphore.synthesis.spaceRequested) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Synthesis space already created for this analysis. Use check_critical_thinking_status to see synthesis progress.`,
                },
              ],
            };
          }
          
          // Read all perspective files for display
          const perspectiveFiles = ['white_hat', 'red_hat', 'black_hat', 'yellow_hat', 'green_hat', 'blue_hat'];
          const perspectives = {};
          
          for (const hatFile of perspectiveFiles) {
            try {
              const content = await storageReadFile(path.join(analysisDir, `${hatFile}.md`), 'utf8');
              perspectives[hatFile] = content;
            } catch (error) {
              console.error(`Warning: Could not read ${hatFile}.md: ${error.message}`);
              perspectives[hatFile] = `Content not available`;
            }
          }
          
          // Update semaphore to mark synthesis space requested
          semaphore.synthesis.spaceRequested = true;
          semaphore.synthesis.spaceCreatedAt = new Date().toISOString();
          
          await fs.writeFile(semaphorePath, JSON.stringify(semaphore, null, 2));
          
          // Generate perspectives summary for synthesis workspace
          const perspectivesSummary = generatePerspectivesSummary(perspectives);
          
          return {
            content: [
              {
                type: 'text',
                text: `🔄 **SYNTHESIS WORKSPACE CREATED!**

**Analysis ID:** ${analysisId}  
**Topic:** ${semaphore.topic}  
**Project:** ${projectName}

## 📋 All Perspectives Loaded:

${perspectivesSummary}

## 🎯 Stepped Synthesis Process:

**5 Required Steps:**
1. **Conflict Identification** - Identify tensions between perspectives
2. **Priority Weighting** - Determine relative importance of factors  
3. **Integration** - Combine compatible insights
4. **Recommendation Generation** - Create unified recommendation
5. **Implementation Planning** - Define execution approach

**Next Steps:**
1. Use request_synthesis_step_guidance to get guidance for first step
2. Use complete_synthesis_step to complete each step systematically
3. Complete all 5 steps for comprehensive synthesis

⚠️ **0/5 synthesis steps completed** - Use request_synthesis_step_guidance to begin`,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Critical thinking analysis not found: ${analysisId} for project ${projectName}. Use request_critical_thinking_space to create it.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        console.error(`Error creating synthesis space: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error creating synthesis space: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'request_synthesis_step_guidance') {
      try {
        const { analysisId, projectName, step } = toolArgs;
        
        console.log(`Requesting synthesis guidance for step: ${step} in analysis: ${analysisId}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        // Validate step
        const validSteps = ['conflict_identification', 'priority_weighting', 'integration', 'recommendation_generation', 'implementation_planning'];
        if (!validSteps.includes(step)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Invalid step: ${step}. Must be one of: ${validSteps.join(', ')}`,
              },
            ],
          };
        }
        
        try {
          // Read and update semaphore to track guidance request
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          const semaphore = JSON.parse(semaphoreContent);
          
          // Check if synthesis space was requested
          if (!semaphore.synthesis.spaceRequested) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ **Synthesis space not created!**

You must call request_synthesis_space first to load all perspectives into synthesis workspace.

**Proper workflow:**
1. Complete all 6 perspectives using add_perspective
2. Call request_synthesis_space to load perspectives
3. Call request_synthesis_step_guidance for each step
4. Call complete_synthesis_step for each step`,
                },
              ],
            };
          }
          
          // Check if step already completed
          if (semaphore.synthesis.steps[step].completed) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Step "${step}" already completed for this synthesis. Each step can only be completed once.`,
                },
              ],
            };
          }
          
          // Mark guidance as requested for this step
          semaphore.synthesis.steps[step].guidanceRequested = true;
          await fs.writeFile(semaphorePath, JSON.stringify(semaphore, null, 2));
          
          // Generate step-specific guidance
          const guidance = generateSynthesisStepGuidance(step, semaphore.topic);
          
          return {
            content: [
              {
                type: 'text',
                text: guidance,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Critical thinking analysis not found: ${analysisId} for project ${projectName}. Use request_critical_thinking_space to create it.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        console.error(`Error requesting synthesis step guidance: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error requesting synthesis step guidance: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'complete_synthesis_step') {
      try {
        const { analysisId, projectName, step, analysis } = toolArgs;
        
        console.log(`Completing synthesis step: ${step} for analysis: ${analysisId}`);
        
        const analysisDir = path.join(getStorageRoot(), 'critical_thinking', projectName, analysisId);
        const semaphorePath = path.join(analysisDir, 'semaphore.json');
        
        // Validate step
        const validSteps = ['conflict_identification', 'priority_weighting', 'integration', 'recommendation_generation', 'implementation_planning'];
        if (!validSteps.includes(step)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Invalid step: ${step}. Must be one of: ${validSteps.join(', ')}`,
              },
            ],
          };
        }
        
        try {
          // Read and update semaphore
          const semaphoreContent = await storageReadFile(semaphorePath, 'utf8');
          const semaphore = JSON.parse(semaphoreContent);
          
          // Check if step already completed
          if (semaphore.synthesis.steps[step].completed) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Step "${step}" already completed for this synthesis. Each step can only be completed once.`,
                },
              ],
            };
          }
          
          // ENFORCE: Check if guidance was requested first
          if (!semaphore.synthesis.steps[step].guidanceRequested) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ **GUIDANCE REQUIRED FIRST!**

You must call request_synthesis_step_guidance for "${step}" before completing this step.

🎯 **Proper workflow:**
1. Call request_synthesis_step_guidance with step: "${step}"
2. Read the step guidance carefully
3. Complete synthesis work following that guidance approach
4. Call complete_synthesis_step with your completed analysis

This enforces systematic synthesis methodology!`,
                },
              ],
            };
          }
          
          // Update semaphore
          semaphore.synthesis.steps[step] = {
            completed: true,
            completedAt: new Date().toISOString(),
            guidanceRequested: true
          };
          
          // Check if all synthesis steps complete
          const allSynthesisStepsComplete = Object.values(semaphore.synthesis.steps).every(s => s.completed);
          if (allSynthesisStepsComplete && !semaphore.synthesis.completed) {
            semaphore.synthesis.completed = true;
            semaphore.synthesis.completedAt = new Date().toISOString();
            semaphore.isComplete = true;
            semaphore.completedAt = new Date().toISOString();
          }
          
          await fs.writeFile(semaphorePath, JSON.stringify(semaphore, null, 2));
          
          // Save step content
          const stepNames = {
            conflict_identification: 'Conflict Identification - Tensions Analysis',
            priority_weighting: 'Priority Weighting - Importance Assessment',
            integration: 'Integration - Compatible Insights Combination',
            recommendation_generation: 'Recommendation Generation - Unified Decision',
            implementation_planning: 'Implementation Planning - Execution Approach'
          };
          
          const stepContent = `# ${stepNames[step]}

**Analysis ID:** ${analysisId}  
**Topic:** ${semaphore.topic}  
**Project:** ${projectName}
**Completed:** ${new Date().toISOString()}

## Step Analysis

${analysis}

---
*Part of systematic critical thinking synthesis process*
`;
          
          await fs.writeFile(
            path.join(analysisDir, `synthesis_${step}.md`),
            stepContent
          );
          
          let result = `✅ **${step.toUpperCase().replace(/_/g, ' ')} step completed successfully!**

Your synthesis step analysis has been recorded.

**Topic:** ${semaphore.topic}  
**Analysis ID:** ${analysisId}

`;
          
          if (allSynthesisStepsComplete) {
            // Generate final synthesis document when all steps complete
            const finalSynthesis = await generateFinalSynthesisDocument(semaphore, analysisDir);
            await fs.writeFile(path.join(analysisDir, 'final_synthesis.md'), finalSynthesis);
            
            result += `🎉 **CRITICAL THINKING SYNTHESIS COMPLETE!**

All 5 systematic synthesis steps have been completed:
✅ Conflict Identification (Tensions Analysis)  
✅ Priority Weighting (Importance Assessment)  
✅ Integration (Compatible Insights Combination)  
✅ Recommendation Generation (Unified Decision)  
✅ Implementation Planning (Execution Approach)  

📄 **Final comprehensive synthesis generated**  
🎯 **Analysis fully complete and ready for decision making!**`;
          } else {
            const remaining = Object.entries(semaphore.synthesis.steps)
              .filter(([_, data]) => !data.completed)
              .map(([s]) => s.replace(/_/g, ' '))
              .join(', ');
            
            result += `**Progress:** ${Object.values(semaphore.synthesis.steps).filter(s => s.completed).length}/5 synthesis steps complete

**Still needed:** ${remaining}  
Use check_critical_thinking_status to see detailed progress.`;
          }
          
          return {
            content: [
              {
                type: 'text',
                text: result,
              },
            ],
          };
        } catch (error) {
          if (error.code === 'ENOENT') {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Critical thinking analysis not found: ${analysisId} for project ${projectName}. Use request_critical_thinking_space to create it.`,
                },
              ],
            };
          }
          throw error;
        }
      } catch (error) {
        console.error(`Error completing synthesis step: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error completing synthesis step: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'generate_context_zip') {
      try {
        const { outputPath, projectNames, includeTypes = ['branch-notes', 'context', 'tacit-knowledge', 'checklists'], includeBranches, description = '' } = toolArgs;
        
        console.log(`Generating context ZIP: ${outputPath}`);
        
        const storageRoot = getStorageRoot();
        const zip = new AdmZip();
        
        // Create metadata
        const metadata = {
          version: '1.0.0',
          createdAt: new Date().toISOString(),
          description: description,
          includedTypes: includeTypes,
          projects: {},
          cortexVersion: '1.2.0'
        };
        
        // Get all available projects or use specified ones
        let projectsToInclude = [];
        if (projectNames && projectNames.length > 0) {
          projectsToInclude = projectNames;
        } else {
          // Get all projects by scanning project subdirectories
          const contextDir = path.join(storageRoot, 'context');
          try {
            const projectDirs = await storageReaddir(contextDir);
            const projectSet = new Set();
            for (const dir of projectDirs) {
              const dirPath = path.join(contextDir, dir);
              const stats = await fs.stat(dirPath);
              if (stats.isDirectory()) {
                projectSet.add(dir);
              }
            }
            projectsToInclude = Array.from(projectSet);
          } catch (error) {
            console.log('No context directory found, checking other directories...');
          }
          
          // Also check branch notes directory
          const branchNotesDir = path.join(storageRoot, 'branch_notes');
          try {
            const projectDirs = await storageReaddir(branchNotesDir);
            const projectSet = new Set(projectsToInclude);
            for (const dir of projectDirs) {
              const dirPath = path.join(branchNotesDir, dir);
              const stats = await fs.stat(dirPath);
              if (stats.isDirectory()) {
                projectSet.add(dir);
              }
            }
            projectsToInclude = Array.from(projectSet);
          } catch (error) {
            console.log('No branch notes directory found');
          }
        }
        
        if (projectsToInclude.length === 0) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'No projects found to package. Make sure you have some Cursor-Cortex data first.',
              },
            ],
          };
        }
        
        // Package each data type for each project
        for (const projectName of projectsToInclude) {
          metadata.projects[projectName] = {
            included: [],
            branches: []
          };
          
          // Package branch notes
          if (includeTypes.includes('branch-notes')) {
            const branchNotesProjectDir = path.join(storageRoot, 'branch_notes', projectName);
            try {
              const files = await storageReaddir(branchNotesProjectDir);
              for (const file of files) {
                if (file.endsWith('.md')) {
                  const branchName = file.replace('.md', '');
                  if (!includeBranches || includeBranches.includes(branchName)) {
                    const content = await storageReadFile(path.join(branchNotesProjectDir, file), 'utf8');
                    zip.addFile(`branch_notes/${projectName}/${file}`, Buffer.from(content, 'utf8'));
                    metadata.projects[projectName].branches.push(branchName);
                  }
                }
              }
              if (metadata.projects[projectName].branches.length > 0) {
                metadata.projects[projectName].included.push('branch-notes');
              }
            } catch (error) {
              console.log(`No branch notes found for project ${projectName}`);
            }
          }
          
          // Package context files
          if (includeTypes.includes('context')) {
            const contextProjectDir = path.join(storageRoot, 'context', projectName);
            try {
              const files = await storageReaddir(contextProjectDir);
              let contextFileCount = 0;
              for (const file of files) {
                if (file.endsWith('.md')) {
                  const content = await storageReadFile(path.join(contextProjectDir, file), 'utf8');
                  zip.addFile(`context/${projectName}/${file}`, Buffer.from(content, 'utf8'));
                  contextFileCount++;
                }
              }
              if (contextFileCount > 0) {
                metadata.projects[projectName].included.push('context');
              }
            } catch (error) {
              console.log(`No context files found for project ${projectName}`);
            }
          }
          
          // Package tacit knowledge
          if (includeTypes.includes('tacit-knowledge')) {
            const knowledgeProjectDir = path.join(storageRoot, 'knowledge', projectName);
            try {
              const files = await storageReaddir(knowledgeProjectDir);
              let knowledgeFileCount = 0;
              for (const file of files) {
                if (file.endsWith('.md')) {
                  const content = await storageReadFile(path.join(knowledgeProjectDir, file), 'utf8');
                  zip.addFile(`knowledge/${projectName}/${file}`, Buffer.from(content, 'utf8'));
                  knowledgeFileCount++;
                }
              }
              if (knowledgeFileCount > 0) {
                metadata.projects[projectName].included.push('tacit-knowledge');
              }
            } catch (error) {
              console.log(`No tacit knowledge found for project ${projectName}`);
            }
          }
          
          // Package checklists
          if (includeTypes.includes('checklists')) {
            const checklistsDir = path.join(storageRoot, 'checklists', projectName);
            try {
              const files = await storageReaddir(checklistsDir);
              for (const file of files) {
                if (file.endsWith('.json')) {
                  const content = await storageReadFile(path.join(checklistsDir, file), 'utf8');
                  zip.addFile(`checklists/${projectName}/${file}`, Buffer.from(content, 'utf8'));
                }
              }
              if (files.length > 0) {
                metadata.projects[projectName].included.push('checklists');
              }
            } catch (error) {
              console.log(`No checklists found for project ${projectName}`);
            }
          }
          
          // Package embeddings (if requested)
          if (includeTypes.includes('embeddings')) {
            const embeddingsDir = path.join(storageRoot, 'embeddings', projectName);
            try {
              const files = await storageReaddir(embeddingsDir);
              for (const file of files) {
                if (file.endsWith('.json')) {
                  const content = await storageReadFile(path.join(embeddingsDir, file), 'utf8');
                  zip.addFile(`embeddings/${projectName}/${file}`, Buffer.from(content, 'utf8'));
                }
              }
              if (files.length > 0) {
                metadata.projects[projectName].included.push('embeddings');
              }
            } catch (error) {
              console.log(`No embeddings found for project ${projectName}`);
            }
          }
        }
        
        // Add metadata file
        zip.addFile('cortex-metadata.json', Buffer.from(JSON.stringify(metadata, null, 2), 'utf8'));
        
        // Write ZIP file
        const zipBuffer = zip.toBuffer();
        await fs.writeFile(outputPath, zipBuffer);
        
        const totalProjects = Object.keys(metadata.projects).length;
        const totalTypes = new Set(Object.values(metadata.projects).flatMap(p => p.included)).size;
        const zipSizeKB = Math.round(zipBuffer.length / 1024);
        
        return {
          content: [
            {
              type: 'text',
              text: `✅ **Context ZIP package created successfully!**

📦 **Package Details:**
- **File:** ${outputPath}
- **Size:** ${zipSizeKB} KB
- **Projects:** ${totalProjects} (${Object.keys(metadata.projects).join(', ')})
- **Data Types:** ${totalTypes} (${Array.from(new Set(Object.values(metadata.projects).flatMap(p => p.included))).join(', ')})
- **Created:** ${metadata.createdAt}

📋 **Package Contents:**
${Object.entries(metadata.projects).map(([project, data]) => 
  `- **${project}**: ${data.included.join(', ')} ${data.branches.length > 0 ? `(branches: ${data.branches.join(', ')})` : ''}`
).join('\n')}

🚀 **Ready for sharing!** Send this ZIP file to share your Cursor-Cortex knowledge context.

💡 **To import:** Use \`unpack_context\` tool with the ZIP file path.`,
            },
          ],
        };
      } catch (error) {
        console.error(`Error generating context ZIP: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error generating context ZIP: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'unpack_context') {
      try {
        const { zipPath, previewOnly = false, conflictStrategy = 'merge', createBackup = true } = toolArgs;

        // Normalize so CRLF / cosmetic Cloud↔Cursor drift don't create false conflicts.
        // Branch notes: compare entry bodies only (ignore title project suffix, ---,
        // Provenance lines, and ## timestamps / COMMIT timestamp tails).
        const normalizeUnpackContent = (text, entryName = '') => {
          let s = String(text || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .replace(/[ \t]+$/gm, '');
          if (!entryName.startsWith('branch_notes/')) {
            return s.trimEnd();
          }
          s = s
            .replace(/^# Branch Note:.*$/m, '')
            .replace(/^\*{0,2}Provenance:\*{0,2}\s*.*$/gim, '')
            .replace(/^-{3,}\s*$/gm, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          const chunks = s.split(/^## /m).filter((c) => c && c.trim());
          const bodies = [];
          for (const chunk of chunks) {
            const nl = chunk.indexOf('\n');
            const heading = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
            let body = (nl === -1 ? '' : chunk.slice(nl + 1))
              .replace(/^\*{0,2}Provenance:\*{0,2}\s*.*$/gim, '')
              .replace(/^-{3,}\s*$/gm, '')
              .trim();
            const commitHeading = heading.match(/^COMMIT:\s*(.+?)\s*\|\s*/i);
            if (commitHeading) {
              const short = commitHeading[1].trim().substring(0, 8);
              if (!/^COMMIT:/i.test(body)) {
                body = `COMMIT: ${short}${body ? `\n${body}` : ''}`;
              } else {
                body = body.replace(/^COMMIT:\s*(.+)$/m, (_, id) => `COMMIT: ${String(id).trim().substring(0, 8)}`);
              }
            } else if (/^COMMIT:\s*/i.test(body)) {
              body = body.replace(/^COMMIT:\s*(.+)$/m, (_, id) => `COMMIT: ${String(id).trim().substring(0, 8)}`);
            }
            if (body) bodies.push(body);
          }
          return bodies.join('\n<<ENTRY>>\n');
        };
        const contentsEqual = (a, b, entryName = '') =>
          normalizeUnpackContent(a, entryName) === normalizeUnpackContent(b, entryName);
        
        console.log(`Unpacking context ZIP: ${zipPath} (preview: ${previewOnly})`);
        
        const storageRoot = getStorageRoot();
        
        // Read and validate ZIP file
        let zip;
        try {
          zip = new AdmZip(zipPath);
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `❌ Cannot read ZIP file: ${zipPath}\nError: ${error.message}`,
              },
            ],
          };
        }
        
        const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
        
        // Find and read metadata
        const metadataEntry = entries.find(entry => entry.entryName === 'cortex-metadata.json');
        if (!metadataEntry) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `❌ Invalid Cursor-Cortex package: No metadata found in ${zipPath}`,
              },
            ],
          };
        }
        
        const metadata = JSON.parse(metadataEntry.getData().toString('utf8'));
        
        // Create backup if requested and not preview
        let backupPath = null;
        if (createBackup && !previewOnly) {
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
          backupPath = path.join(storageRoot, `backup-${timestamp}.zip`);
          
          // Create backup of current state
          const backupZip = new AdmZip();
          const dataTypes = ['branch_notes', 'context', 'knowledge', 'checklists', 'embeddings'];
          
          for (const dataType of dataTypes) {
            const dataDir = path.join(storageRoot, dataType);
            try {
              const files = await storageReaddir(dataDir, { recursive: true });
              for (const file of files) {
                const filePath = path.join(dataDir, file);
                const stats = await fs.stat(filePath);
                if (stats.isFile()) {
                  const content = await storageReadFile(filePath, 'utf8');
                  backupZip.addFile(`${dataType}/${file}`, Buffer.from(content, 'utf8'));
                }
              }
            } catch (error) {
              // Directory doesn't exist, skip
            }
          }
          
          const backupBuffer = backupZip.toBuffer();
          await fs.writeFile(backupPath, backupBuffer);
        }
        
        // Analyze what will be imported
        const analysis = {
          totalFiles: 0,
          projects: {},
          conflicts: [],
          identical: [],
          newFiles: [],
          dataTypes: new Set()
        };
        
        for (const entry of entries) {
          if (entry.entryName === 'cortex-metadata.json') continue;
          
          analysis.totalFiles++;
          const parts = entry.entryName.split('/');
          const dataType = parts[0];
          analysis.dataTypes.add(dataType);
          
          // Check for conflicts vs identical content
          const targetPath = path.join(storageRoot, entry.entryName);
          const incoming = entry.getData().toString('utf8');
          try {
            const existing = await storageReadFile(targetPath, 'utf8');
            if (contentsEqual(existing, incoming, entry.entryName)) {
              analysis.identical.push(entry.entryName);
            } else {
              analysis.conflicts.push({
                file: entry.entryName,
                strategy: conflictStrategy
              });
            }
          } catch (error) {
            analysis.newFiles.push(entry.entryName);
          }
        }
        
        if (previewOnly) {
          return {
            content: [
              {
                type: 'text',
                text: `🔍 **Context Package Preview**

📦 **Package Info:**
- **Source:** ${zipPath}
- **Created:** ${metadata.createdAt}
- **Description:** ${metadata.description || 'No description'}
- **Cortex Version:** ${metadata.cortexVersion || 'Unknown'}

📊 **Import Analysis:**
- **Total Files:** ${analysis.totalFiles}
- **Data Types:** ${Array.from(analysis.dataTypes).join(', ')}
- **Projects:** ${Object.keys(metadata.projects || {}).join(', ')}
- **New Files:** ${analysis.newFiles.length}
- **Identical (will skip):** ${analysis.identical.length}
- **Conflicts (content differs):** ${analysis.conflicts.length}

${analysis.identical.length > 0 ? `✅ **Identical (skipped on import):**
${analysis.identical.slice(0, 20).map((f) => `- ${f}`).join('\n')}${analysis.identical.length > 20 ? `\n- …and ${analysis.identical.length - 20} more` : ''}
` : ''}
${analysis.conflicts.length > 0 ? `⚠️ **Conflicts Found:**
${analysis.conflicts.map(c => `- ${c.file} (strategy: ${c.strategy})`).join('\n')}
` : ''}

📋 **Projects in Package:**
${Object.entries(metadata.projects || {}).map(([project, data]) => 
  `- **${project}**: ${(data.included || []).join(', ')} ${(data.branches || []).length > 0 ? `(branches: ${data.branches.join(', ')})` : ''}`
).join('\n')}

💡 **To import:** Run again with \`previewOnly: false\` to proceed with import.`,
              },
            ],
          };
        }
        
        // Perform actual import
        let importedFiles = 0;
        let skippedFiles = 0;
        let identicalSkipped = 0;
        let mergedFiles = 0;
        
        for (const entry of entries) {
          if (entry.entryName === 'cortex-metadata.json') continue;
          
          const targetPath = path.join(storageRoot, entry.entryName);
          const targetDir = path.dirname(targetPath);
          
          // Ensure target directory exists
          await fs.mkdir(targetDir, { recursive: true });
          
          const content = entry.getData().toString('utf8');
          
          // Check if file exists
          let existingContent = null;
          try {
            existingContent = await storageReadFile(targetPath, 'utf8');
          } catch (error) {
            // File doesn't exist
          }
          
          if (existingContent !== null) {
            // Always skip byte/text-identical files — no duplicate merges or side copies.
            if (contentsEqual(existingContent, content, entry.entryName)) {
              identicalSkipped++;
              skippedFiles++;
              continue;
            }
            if (conflictStrategy === 'skip') {
              skippedFiles++;
              continue;
            } else if (conflictStrategy === 'replace') {
              await fs.writeFile(targetPath, content);
              importedFiles++;
            } else if (conflictStrategy === 'merge') {
              // Merge strategy: for branch notes, append; for others, side-copy with timestamp
              if (entry.entryName.includes('branch_notes/')) {
                const mergedContent = existingContent + '\n\n---\n**IMPORTED FROM SHARED CONTEXT**\n---\n\n' + content;
                await fs.writeFile(targetPath, mergedContent);
                mergedFiles++;
              } else {
                // For other files, create timestamped version
                const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
                const newPath = targetPath.replace(/(\.[^.]+)$/, `_imported_${timestamp}$1`);
                await fs.writeFile(newPath, content);
                importedFiles++;
              }
            }
          } else {
            await fs.writeFile(targetPath, content);
            importedFiles++;
          }
        }
        
        return {
          content: [
            {
              type: 'text',
              text: `✅ **Context import completed successfully!**

📦 **Import Summary:**
- **Source:** ${zipPath}
- **Files Imported:** ${importedFiles}
- **Files Merged:** ${mergedFiles}
- **Files Skipped:** ${skippedFiles} (${identicalSkipped} identical)
- **Projects:** ${Object.keys(metadata.projects || {}).join(', ')}
- **Data Types:** ${Array.from(analysis.dataTypes).join(', ')}

${backupPath ? `🛡️ **Backup Created:** ${backupPath}
💡 To restore from backup if needed, use \`unpack_context\` with the backup ZIP.
` : ''}

🎉 **Shared knowledge successfully integrated into your Cursor-Cortex!**

🔄 **Regenerate embeddings** (if tacit knowledge was imported):
Run semantic search tools to update embeddings for new content.`,
            },
          ],
        };
      } catch (error) {
        console.error(`Error unpacking context: ${error.message}`);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error unpacking context: ${error.message}`,
            },
          ],
        };
      }
    } else if (name === 'graphql_knowledge_query') {
      const { query, variables = {}, endpoint = 'http://localhost:4000/graphql' } = toolArgs;

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables }),
        });

        const json = await response.json();

        if (json.errors) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: `GraphQL Errors:\n${JSON.stringify(json.errors, null, 2)}`,
            }],
          };
        }

        return {
          content: [{
            type: 'text',
            text: `# GraphQL Knowledge Query Results\n\n## Query\n\`\`\`graphql\n${query}\n\`\`\`\n${variables && Object.keys(variables).length > 0 ? `\n## Variables\n\`\`\`json\n${JSON.stringify(variables, null, 2)}\n\`\`\`\n` : ''}\n## Results\n\`\`\`json\n${JSON.stringify(json.data, null, 2)}\n\`\`\`\n`,
          }],
        };
      } catch (error) {
        const isConnectionError = error.cause?.code === 'ECONNREFUSED' || error.message.includes('fetch failed');
        const errorMessage = isConnectionError
          ? `GraphQL server is not running at ${endpoint}. Start it with: node graphql/server.cjs`
          : error.message;

        return {
          isError: true,
          content: [{
            type: 'text',
            text: `GraphQL Query Failed\n\nError: ${errorMessage}\nQuery: ${query}\nEndpoint: ${endpoint}\n\nTroubleshooting:\n1. Start the GraphQL server: node graphql/server.cjs\n2. Check endpoint URL\n3. Validate query syntax`,
          }],
        };
      }
    }

    throw new Error(`Tool not found: ${name}`);
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Error processing tool request: ${error.message}`,
        },
      ],
    };
  }
});

// =============================================================================
// TIMELINE RECONSTRUCTION TOOL (Phase 2.2)
// Knowledge Archaeology & Reality Sync Engine
// =============================================================================

/**
 * Extracts a meaningful title from entry content
 * Uses first non-empty line, with intelligent fallback logic
 */
function extractEntryTitle(content) {
  if (!content || !content.trim()) return '[Empty entry]';
  
  const lines = content.trim().split('\n');
  
  // Find first non-empty, non-whitespace line
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.match(/^[\s\-\*\#]*$/)) {
      // Remove markdown formatting and emoji for cleaner titles
      const cleaned = trimmed
        .replace(/^#+\s*/, '')           // Remove markdown headers
        .replace(/^\*+\s*/, '')          // Remove bullet points
        .replace(/^[\-\+]\s*/, '')       // Remove dash/plus bullets
        .replace(/^\d+\.\s*/, '')        // Remove numbered lists
        .substring(0, 100);              // Limit length
      
      return cleaned || '[Untitled entry]';
    }
  }
  
  // Fallback: use first 50 chars if no clear title found
  const fallback = content.trim().substring(0, 50).replace(/\n/g, ' ');
  return fallback || '[Untitled entry]';
}

/**
 * Reconstructs chronological timeline from branch notes and commit separators
 * Pure data extraction - now optimized for titles-only output to improve performance
 */
async function reconstructTimeline(projectName, branchName, dateRange, includeCommits, includeEntries, showFullTimeline) {
  const storageRoot = getStorageRoot();
  const timelineEvents = [];
  
  // Smart date filtering with shortcuts and defaults
  let startDate = null;
  let endDate = null;
  
  if (showFullTimeline) {
    // No date limits when explicitly requested
    startDate = null;
    endDate = null;
  } else if (dateRange) {
    // Handle shortcuts and custom ranges
    const now = new Date();
    if (dateRange === '7d') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      startDate.setHours(0, 0, 0, 0); // Start of day
      endDate = new Date(now);
      endDate.setHours(23, 59, 59, 999); // End of day
    } else if (dateRange === '30d') {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      startDate.setHours(0, 0, 0, 0);
      endDate = new Date(now);
      endDate.setHours(23, 59, 59, 999);
    } else if (dateRange === '90d') {
      startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      startDate.setHours(0, 0, 0, 0);
      endDate = new Date(now);
      endDate.setHours(23, 59, 59, 999);
    } else {
      // Parse custom date range (format: "YYYY-MM-DD,YYYY-MM-DD")
      const [start, end] = dateRange.split(',');
      startDate = start ? new Date(start + 'T00:00:00') : null;
      endDate = end ? new Date(end + 'T23:59:59') : null;
    }
  } else {
    // Default: last 90 days for performance
    const now = new Date();
    startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    startDate.setHours(0, 0, 0, 0);
    endDate = new Date(now);
    endDate.setHours(23, 59, 59, 999);
  }

  // Helper function to check if date is in range
  const isInDateRange = (dateStr) => {
    if (!startDate && !endDate) return true;
    
    // Parse timestamp consistently - treat as local time to avoid timezone shifts
    let eventDate;
    if (dateStr.includes(' ')) {
      // Handle format "YYYY-MM-DD HH:MM:SS" - parse as local time
      const [datePart, timePart] = dateStr.split(' ');
      eventDate = new Date(datePart + 'T' + timePart);
    } else {
      // Handle other date formats
      eventDate = new Date(dateStr);
    }
    
    if (isNaN(eventDate)) return true;
    
    if (startDate && eventDate < startDate) return false;
    if (endDate && eventDate > endDate) return false;
    return true;
  };
  
  // Get projects to analyze
  const projectsToAnalyze = projectName ? [projectName] : await getAllProjectsFromBranchNotes();
  
  for (const proj of projectsToAnalyze) {
    const branchNotesDir = path.join(storageRoot, 'branch_notes', proj);
    
    try {
      const branchFiles = await storageReaddir(branchNotesDir);
      
      for (const branchFile of branchFiles) {
        if (!branchFile.endsWith('.md')) continue;
        
        const currentBranch = branchFile.replace('.md', '');
        
        // Skip if specific branch requested and this isn't it
        // Convert branchName to safe filename format for comparison
        const safeBranchName = branchName ? branchName.replace(/[^a-zA-Z0-9-_]/g, '_') : null;
        if (safeBranchName && currentBranch !== safeBranchName) continue;
        
        const branchPath = path.join(branchNotesDir, branchFile);
        const content = await storageReadFile(branchPath, 'utf-8');
        
        // Extract commit separators
        if (includeCommits) {
          const commitPattern = /---\s*\n\s*## COMMIT:\s*([a-f0-9]{7,})\s*\|\s*(.+?)\s*\n\*\*Full Hash:\*\*\s*([a-f0-9]+)\s*\n\*\*Message:\*\*\s*(.+?)\s*\n/g;
          let match;
          
          while ((match = commitPattern.exec(content)) !== null) {
            const [, shortHash, timestamp, fullHash, message] = match;
            
            if (isInDateRange(timestamp)) {
              timelineEvents.push({
                type: 'commit',
                project: proj,
                branch: currentBranch,
                timestamp: timestamp.trim(),
                shortHash: shortHash.trim(),
                fullHash: fullHash.trim(),
                message: message.trim(),
                significance: 'high'
              });
            }
          }
        }
        
        // Extract timestamped entries
        if (includeEntries) {
          const lines = content.split('\n');
          let currentTimestamp = null;
          let currentEntry = '';
          
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            
            // Check for timestamp headers (## YYYY-MM-DD HH:MM:SS)
            const timestampMatch = line.match(/^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/);
            if (timestampMatch) {
              // Save previous entry if exists
              if (currentTimestamp && currentEntry.trim() && isInDateRange(currentTimestamp)) {
                timelineEvents.push({
                  type: 'entry',
                  project: proj,
                  branch: currentBranch,
                  timestamp: currentTimestamp,
                  title: extractEntryTitle(currentEntry.trim()),
                  significance: 'medium'
                });
              }
              
              currentTimestamp = timestampMatch[1];
              currentEntry = '';
              continue;
            }
            
            // Check for other section headers (reset entry) - but not commit separators
            if (line.startsWith('## ') && !timestampMatch && !line.includes('COMMIT:')) {
              // Save previous entry if exists
              if (currentTimestamp && currentEntry.trim() && isInDateRange(currentTimestamp)) {
                timelineEvents.push({
                  type: 'entry',
                  project: proj,
                  branch: currentBranch,
                  timestamp: currentTimestamp,
                  title: extractEntryTitle(currentEntry.trim()),
                  significance: 'medium'
                });
              }
              currentTimestamp = null;
              currentEntry = '';
              continue;
            }
            
            // Accumulate content for current entry
            if (currentTimestamp) {
              currentEntry += line + '\n';
            }
          }
          
          // Don't forget the last entry
          if (currentTimestamp && currentEntry.trim() && isInDateRange(currentTimestamp)) {
            timelineEvents.push({
              type: 'entry',
              project: proj,
              branch: currentBranch,
              timestamp: currentTimestamp,
              title: extractEntryTitle(currentEntry.trim()),
              significance: 'medium'
            });
          }
        }
      }
    } catch (error) {
      console.error(`Error reading branch notes for project ${proj}: ${error.message}`);
    }
  }
  
  // Sort chronologically
  timelineEvents.sort((a, b) => {
    const dateA = new Date(a.timestamp);
    const dateB = new Date(b.timestamp);
    if (isNaN(dateA) && isNaN(dateB)) return 0;
    if (isNaN(dateA)) return 1;
    if (isNaN(dateB)) return -1;
    return dateA - dateB;
  });
  
  return formatTimelineOutput(timelineEvents, projectsToAnalyze, dateRange, showFullTimeline);
}

/**
 * Get all projects that have branch notes
 */
async function getAllProjectsFromBranchNotes() {
  const storageRoot = getStorageRoot();
  const branchNotesRoot = path.join(storageRoot, 'branch_notes');
  
  try {
    const projects = await storageReaddir(branchNotesRoot);
    
    const validProjects = await Promise.all(
      projects.map(async (proj) => {
        try {
          const projPath = path.join(branchNotesRoot, proj);
          const stat = await fs.stat(projPath);
          return stat.isDirectory() ? proj : null;
        } catch {
          return null;
        }
      })
    );
    
    return validProjects.filter(proj => proj !== null);
    
  } catch (error) {
    console.error(`Error reading branch notes directory: ${error.message}`);
    return [];
  }
}

/**
 * Format timeline output for display
 */
function formatTimelineOutput(events, projects, dateRange, showFullTimeline) {
  let output = '# 📅 Timeline Reconstruction Report (Titles Only)\n\n';
  
  // Summary
  output += '## Summary\n\n';
  output += `**Projects Analyzed:** ${projects.join(', ')}\n`;
  
  // Smarter date range display
  let displayRange = 'Last 90 days (default)';
  if (showFullTimeline) {
    displayRange = 'All time';
  } else if (dateRange === '7d') {
    displayRange = 'Last 7 days';
  } else if (dateRange === '30d') {
    displayRange = 'Last 30 days';
  } else if (dateRange === '90d') {
    displayRange = 'Last 90 days';
  } else if (dateRange && dateRange.includes(',')) {
    displayRange = dateRange;
  }
  
  output += `**Date Range:** ${displayRange}\n`;
  output += `**Total Events:** ${events.length}\n`;
  output += `**Commits:** ${events.filter(e => e.type === 'commit').length}\n`;
  output += `**Entries:** ${events.filter(e => e.type === 'entry').length}\n\n`;
  
  if (events.length === 0) {
    output += '⚠️ No timeline events found matching the criteria.\n\n';
    return output;
  }
  
  // Group by date
  const eventsByDate = {};
  events.forEach(event => {
    const date = event.timestamp.split(' ')[0]; // Get just the date part
    if (!eventsByDate[date]) {
      eventsByDate[date] = [];
    }
    eventsByDate[date].push(event);
  });
  
  output += '## Chronological Timeline\n\n';
  
  Object.keys(eventsByDate).sort().forEach(date => {
    output += `### ${date}\n\n`;
    
    eventsByDate[date].forEach(event => {
      const time = event.timestamp.split(' ')[1] || '';
      const projectBranch = `${event.project}/${event.branch}`;
      
      if (event.type === 'commit') {
        output += `**${time}** 🔄 **COMMIT** [${projectBranch}]\n`;
        output += `- Hash: \`${event.shortHash}\`\n`;
        output += `- Message: ${event.message}\n\n`;
      } else if (event.type === 'entry') {
        output += `**${time}** 📝 **ENTRY** [${projectBranch}]\n`;
        output += `- ${event.title}\n\n`;
      }
    });
  });
  
  output += '---\n\n';
  output += '💡 **Generated by Cursor-Cortex Timeline Reconstruction Tool**\n';
  output += '*Pure chronological data extraction from branch notes and commit separators.*\n';
  
  return output;
}

// Start the server
async function main() {
  // Check if we're being called as a CLI tool with arguments
  const args = process.argv.slice(2);
  
  if (args.length > 0) {
    // CLI mode - parse arguments and execute tool directly
    const toolName = args[0];
    const toolArgs = {};
    
    // Parse --param=value arguments
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg.startsWith('--') && arg.includes('=')) {
        const [param, value] = arg.slice(2).split('=');
        // Remove quotes if present
        toolArgs[param] = value.replace(/^"(.*)"$/, '$1');
      }
    }
    
    console.log(`CLI mode: calling ${toolName} with args:`, toolArgs);
    
    try {
      // Create storage directories first
      const storageRoot = getStorageRoot();
      await fs.mkdir(storageRoot, { recursive: true });
      await fs.mkdir(path.join(storageRoot, 'branch_notes'), { recursive: true });
      await fs.mkdir(path.join(storageRoot, 'context'), { recursive: true });
      await fs.mkdir(path.join(storageRoot, 'knowledge'), { recursive: true });
      await fs.mkdir(path.join(storageRoot, 'checklists'), { recursive: true });
      
      // Direct tool execution for CLI mode
      if (toolName === 'add_commit_separator') {
        const { branchName, projectName, commitHash, commitMessage } = toolArgs;
        
        // Get utility functions
        function getBranchNotePath(projectName, branchName) {
          const safeProjectName = projectName.replace(/[^a-zA-Z0-9-_]/g, '_');
          const safeBranchName = branchName.replace(/[^a-zA-Z0-9-_]/g, '_');
          return path.join(storageRoot, 'branch_notes', safeProjectName, `${safeBranchName}.md`);
        }
        
        function getFormattedDateTime() {
          return new Date().toISOString().replace('T', ' ').substring(0, 19);
        }
        
        const filePath = getBranchNotePath(projectName, branchName);
        
        // Check if file exists
        try {
          await storageAccess(filePath);
        } catch (error) {
          if (error.code === 'ENOENT') {
            console.log(`No branch note exists yet for branch "${branchName}" in project "${projectName}".`);
            process.exit(1);
          }
          throw error;
        }
        
        // Read the current content
        let content = await storageReadFile(filePath, 'utf-8');
        
        // Format the commit separator
        const timestamp = getFormattedDateTime();
        const separator = `\n---\n\n## COMMIT: ${commitHash.substring(0, 8)} | ${timestamp}\n**Full Hash:** ${commitHash}\n**Message:** ${commitMessage}\n\n---\n\n`;
        
        // Add the separator to the branch note
        await fs.writeFile(filePath, content + separator);
        
        console.log(`Successfully added commit separator for commit ${commitHash.substring(0, 8)} to branch note.`);
        process.exit(0);
        
      } else {
        console.log(`CLI mode: Tool not supported: ${toolName}`);
        console.log('Supported tools: add_commit_separator');
        process.exit(1);
      }
      
    } catch (error) {
      console.error('Error executing tool:', error.message);
      process.exit(1);
    }
    return;
  }
  
  // MCP Server mode — write root ~/.local-cortex; reads may use ~/.cursor-cortex
  try {
    const storageRoot = await ensureWriteLayout();
    console.log(`Storage directory ready at ${storageRoot}`);
    if (legacyStoreExists()) {
      console.log(`Legacy Cursor Cortex store detected at ${getLegacyStorageRoot()} (read-only fallback)`);
    }
  } catch (error) {
    console.error(`Failed to create storage directory: ${error.message}`);
  }
  
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error('Error starting the server:', error);
}); 