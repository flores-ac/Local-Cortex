# Local Cortex: Structured Memory for AI Assistants

<p align="center">
  <img src="explorer/public/cortex-logo.png" alt="Local Cortex" width="96" height="96" />
</p>

> Successor to Cursor Cortex. Works with Cursor, Claude Code, and any MCP-compatible AI assistant. Built for people, companies, universities, and civilian governments that need institutional memory they control.

Cursor Cortex remains the legacy line. This repository is the line that receives new work. Local Cortex **writes** to `~/.local-cortex` and **reads** that store first, falling back to legacy `~/.cursor-cortex` when a file is missing locally (never writes into the legacy tree).

**One-command install** (MCP + Explorer UI): `npm run setup` (Node 20+). Then `npm run ui` → http://127.0.0.1:5180/. Plain `npm install` works too. See [docs/EASIER-SETUP.md](docs/EASIER-SETUP.md). Product and license direction: [docs/DIRECTION.md](docs/DIRECTION.md).

**Solve AI assistant memory loss and context confusion.** Local Cortex gives your AI structured long-term memory so it can actually help you build.

## 🧠 The Problem with AI Assistants

LLM-based AI assistants are amazing at **generating code** and **explaining concepts**, but they struggle with:

- **❌ Memory Loss**: "What were we working on yesterday?"
- **❌ Context Switching**: "Wait, what is this project about again?"  
- **❌ Agent Failures**: Getting lost, hallucinating, losing track of goals
- **❌ No Structure**: Jumping between ideas without systematic thinking
- **❌ Knowledge Gaps**: No access to company-specific or project-specific insights

**Result**: You spend more time explaining context than actually solving problems.

## 🎯 The Local Cortex Solution

Local Cortex provides your AI with **structured external memory**:

### **📋 Context Files** → "What is this project about?"
Your AI always knows the project goals, architecture decisions, and current focus.

### **📝 Branch Notes** → "What have we been working on?"  
Continuous development log so your AI can pick up exactly where you left off.

### **🧠 Tacit Knowledge** → "How do we solve this type of problem?"
Company-specific solutions, patterns, and hard-won insights that LLMs don't know.

### **✅ Checklists** → "What's our systematic approach?"
Structured thinking frameworks that keep AI (and you) organized and thorough.

## 💡 Before vs After

### **❌ Without Local Cortex:**
```
You: "Help me continue the authentication work"
AI: "I need more context. What authentication system? What issues were you facing?"
You: "Ugh, let me explain everything again..."
```

### **✅ With Local Cortex:**
```
You: "Help me continue the authentication work"  
AI: *reads context + branch notes + knowledge base*
"I see you're implementing JWT refresh tokens and hit CORS issues yesterday. 
Based on our company knowledge doc about API security, let's check the middleware..."
```

## 🚀 Core Benefit

**Turn your AI from a smart intern into an experienced teammate** who remembers everything, follows structured thinking, and has access to institutional knowledge.

## ⚡ Complete Setup Guide

### 1. Install Dependencies (MCP + Explorer UI)
```bash
npm run setup
```

That one command installs the MCP server **and** the Knowledge Explorer UI. Prefer it over a bare `npm install`.

> **Note:** Universal Sentence Encoder’s package still *declares* tfjs 3.x peers (no newer USE release). We keep tfjs 4.x and satisfy npm via `overrides` — no `--legacy-peer-deps` required. Embeddings use native `@tensorflow/tfjs-node` (lazy-loaded so MCP handshake is not blocked).

### 2. Get Full Path
```bash
pwd
# Copy the output - you'll need it for configuration
```

### 3. Vector Search Setup (Optional)
For AI-powered semantic search capabilities:

**System Requirements:**
- Node.js 20+
- 2GB RAM for vector models
- 500MB disk space

**Setup Steps:**

```bash
# Step 1: Generate embeddings for all knowledge files
node generate-all-embeddings-cpu.js

# This creates vector embeddings for:
# - All tacit knowledge documents
# - All branch notes
# - All context files
# Duration varies by document count and system specs

# Step 2 (Optional): Force regenerate if content changes
node generate-all-embeddings-cpu.js --force

# Step 3 (Optional): View progress during generation
node generate-all-embeddings-cpu.js --verbose
```

**Why This Matters:**
- Without embeddings, semantic search falls back to text search
- Pre-computed embeddings make searches 100x faster
- Generate once, use for all semantic queries
- Embeddings stored in `~/.local-cortex/embeddings/` (legacy embeddings under `~/.cursor-cortex/embeddings/` are still readable)

### 4. Configure Cursor MCP
Create or edit `~/.cursor/mcp.json` (Settings → MCP also works). Recommended launcher (finds Node 20+):

```json
"local-cortex": {
  "command": "/bin/bash",
  "args": ["/YOUR/FULL/PATH/TO/local-cortex/scripts/mcp-launch.sh"],
  "stdio": true
}
```

Or call Node directly:

```json
"local-cortex": {
  "command": "node",
  "args": ["/YOUR/FULL/PATH/TO/local-cortex/index.js"],
  "stdio": true
}
```

**Replace `/YOUR/FULL/PATH/TO/local-cortex/` with the output from step 2.**

> **Note:** Register as `local-cortex`. Writes go to `~/.local-cortex`; existing Cursor Cortex memories under `~/.cursor-cortex` remain readable. Cursor’s MCP list shows a generic icon for user servers — the silicon-cortex logo appears in the Explorer UI (`npm run ui`), not in Settings.

### 5. Restart Cursor
Close and reopen Cursor completely.

---

### Claude Code Installation

Create or edit `.claude/settings.json` in your project root (or `~/.claude/settings.json` globally):

```json
{
  "mcpServers": {
    "local-cortex": {
      "command": "node",
      "args": ["/YOUR/FULL/PATH/TO/local-cortex/index.js"]
    }
  }
}
```

**Replace `/YOUR/FULL/PATH/TO/local-cortex/` with the output from step 2**, then restart Claude Code.

---

### 6. Enable MCP Server
1. Go to **Cursor Settings** (Cmd/Ctrl + ,)
2. Navigate to **Features → Model Context Protocol**
3. Find **local-cortex** and toggle it **ON**
4. You should see: `Storage directory ready at /Users/yourname/.local-cortex`

### 7. Test It
In any Cursor chat, try:
```
"Update my branch notes: Testing Local Cortex setup"
```

Or ask it to `read_project_context` / `read_branch_notes` for `local-cortex`.

### 8. Knowledge Explorer (the UI for all of it)

There is no separate installer GUI. The visual UI for `~/.local-cortex` (plus readable legacy `~/.cursor-cortex`) is **Cortex Explorer** (vendored under [`explorer/`](explorer/)). MCP stays in Cursor/Claude; the Explorer shows the graph.

```bash
npm run ui
# same as: npm run explorer
```

That starts the GraphQL hub (`:4000`), demo bridge (`:47123`), and UI, then opens **http://127.0.0.1:5180/**.

- GraphQL hub alone: `npm run hub` → `http://localhost:4000/graphql` (legacy HTML at `/legacy`)
- With MCP + UI both running, tool calls can glow nodes on the graph

**Features:**
- **Three-tier visualization**: Projects, branch notes, and tacit knowledge as interconnected nodes
- **Depth toggle**: Compact / Branches / Full
- **Live MCP glow**: Tool activity highlights related nodes when the bridge is running
- **Click to explore**: Node detail panel with related context

## 🔧 Troubleshooting

### Common Issues:

**❌ "Tool not found" error**
- Restart Cursor completely after configuration
- Verify MCP server is enabled in settings
- Check file path in mcp.json is correct (no typos)

**❌ MCP configuration not working**
- Validate JSON syntax at [jsonlint.com](https://jsonlint.com)
- Ensure commas and quotes are correct
- Check file permissions on mcp.json

**❌ Vector search not working**
- Run `npm install` to ensure TensorFlow.js is installed
- Check system has 2GB+ RAM available
- Try text search mode if vector search fails

**Need Help?** Create an issue with your error message for quick support.

### 9. Start Using
- **"Show my uncommitted work"** - See what you've been working on
- **"Generate a commit message"** - Create commits from your notes
- **"Create tacit knowledge document"** - Save solutions for later



## 📖 Basic Usage

### **Capture Your Thoughts**
As you code, tell your AI assistant:
```
"Update branch notes: Fixed the login validation bug by adding proper error handling 
for expired tokens. Had to modify the JWT middleware."
```

### **Stay Oriented**  
When you return to work:
```
"Show me my uncommitted work"
```

### **Smart Commits**
When ready to commit:
```
"Generate a commit message"
```
*AI reads all your notes and creates: "Fix JWT token validation and error handling"*

## 🏗️ Project Structure

Local Cortex organizes your knowledge into:

- **📝 Branch Notes**: What you're working on right now
- **📋 Context Files**: Project documentation and decisions  
- **🧠 Knowledge Base**: Solutions and insights for future reference
- **✅ Checklists**: Track project completion

All stored in `~/.local-cortex/` (with legacy read fallback) and accessible through AI.

---

## 🎓 Power User Features

Once you're comfortable with basics, explore these advanced capabilities:

### **Cross-Project Knowledge Search**
```
"Search all my projects for JWT authentication solutions"
```

### **Automatic Commit Tracking**
```bash
node setup-hooks.js  # Auto-separates pre/post commit work
```

### **Project Checklists**
Track requirements, testing, and sign-offs:
```
"Create a completion checklist for the user auth feature"
```

### **Team Knowledge Sharing**
Create reusable solution documents:
```
"Create tacit knowledge document about our JWT implementation approach"
```

### **Timeline & Branch Inventory**
```
"Show me a timeline of what we did in the last 7 days"
"List all branch notes across my projects"
```

## 🛠️ All Available Tools

<details>
<summary><strong>📝 Branch Management</strong></summary>

- `update_branch_note` - Add entries to your development log
- `read_branch_notes` - Default is the full file (including COMMIT separators); `mode=uncommitted` or `uncommittedOnly=true` for work since the last commit; optional `beforeDate`, `afterDate`, or `commitHash` to filter
- `add_commit_separator` - Mark commit boundaries (auto via git hooks)
- `generate_commit_message` - AI creates commits from your notes

</details>

<details>
<summary><strong>📋 Project Documentation</strong></summary>

- `update_context_file` - Document project goals and decisions
- `read_project_context` - Read branch-agnostic project context only
- `read_branch_context` - Read branch-specific context only
- `list_context_files` - Browse all project docs with cross-project warnings

</details>

<details>
<summary><strong>🧠 Knowledge Management</strong></summary>

- `create_tacit_knowledge` - Document solutions for future reference
- `read_tacit_knowledge` - Search knowledge across all projects with tags and content search
- `search_branch_notes` - Search branch notes across projects with semantic search
- `generate_embeddings` - Generate or regenerate vector embeddings for semantic search
- `comprehensive_knowledge_search` - Global semantic search across ALL Local Cortex knowledge

</details>

<details>
<summary><strong>✅ Project Tracking</strong></summary>

- `create_completion_checklist` - Track requirements and deliverables
- `read_checklist` - View progress
- `update_checklist` - Mark items completed (manual or auto-detect)
- `sign_off_checklist` - Formal approval with signatures

</details>

<details>
<summary><strong>🔧 Maintenance</strong></summary>

- `archive_branch_note` - Archive completed work
- `clear_branch_note` - Reset branch documentation

</details>

<details>
<summary><strong>📅 Timeline & Inventory</strong></summary>

- `list_all_branch_notes` - View all branch notes across all projects with priority ordering
- `timeline_reconstruction` - Chronological timeline from branch notes/commits; supports `7d` / `30d` / `90d` shortcuts

</details>

<details>
<summary><strong>🎭 Critical Thinking & Six Thinking Hats</strong></summary>

- `request_critical_thinking_space` - Create systematic analysis workspace using Six Thinking Hats methodology
- `check_critical_thinking_status` - Check completion status of critical thinking analysis
- `request_thinking_guidance` - Get guidance for specific Six Thinking Hats perspectives
- `add_perspective` - Add specific perspective analysis to critical thinking workspace
- `request_synthesis_space` - Load perspectives into synthesis workspace for integration
- `request_synthesis_step_guidance` - Get detailed guidance for synthesis steps
- `complete_synthesis_step` - Complete specific synthesis step and update process

</details>

<details>
<summary><strong>📦 Context Sharing</strong></summary>

- `generate_context_zip` - Package knowledge into portable ZIP archive for sharing between users/environments
- `unpack_context` - Import shared context package with safe conflict resolution

</details>

## 🎛️ Advanced Configuration



### **Git Integration**
Automatic commit separators require the MCP server to be running:
```bash
node setup-hooks.js  # Install git hooks
```

### **CLI Interface**
Direct access without AI:
```bash
npm run cli                # CLI (add_commit_separator; other tools via MCP)
```

## 🤝 Contributing

Found a bug or have an idea? Open an issue or submit a pull request — contributions are welcome!

**Author:** Manuel Flores-Ramirez

## 📄 License

See [LICENSE](./LICENSE) and [docs/DIRECTION.md](docs/DIRECTION.md). Local Cortex is a working draft: civilian governments, universities, and institutions may use it; military / intelligence / law enforcement / surveillance stay prohibited. Do not call this open source yet.

© Manuel Flores-Ramirez.