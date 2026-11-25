# Local Cortex: Structured Memory for AI Assistants

<p align="center">
  <img src="explorer/public/cortex-logo.png" alt="Local Cortex" width="96" height="96" />
</p>

Your assistant can write brilliant code and forget why you started. Every new chat is a blank room: the architecture decisions, the failed approaches, the one sentence that unlocked the bug — gone unless you retype them.

Local Cortex is structured memory that lives on your machine and plugs into Cursor, Claude Code, or any MCP-compatible assistant. It does not replace the model. It gives the model a place to look things up — so the next session begins where the last one left off.

What it keeps:

- **Context files** — what this project is, and what matters right now
- **Branch notes** — the running log of what you tried and why
- **Tacit knowledge** — solutions your team already paid for in time
- **Checklists** — when the work needs a spine, not another improvisation

Built for people, companies, universities, and civilian governments that need institutional memory they control — not a vendor chat history that evaporates.

Everything **writes** to `~/.local-cortex`. Reads check that store first, then a legacy directory at `~/.cursor-cortex` if a file is missing. Nothing is written back into the legacy tree.

Direction and license notes: [docs/DIRECTION.md](docs/DIRECTION.md).

## Install

```bash
npm run setup    # Node 20+ — MCP server + Explorer UI deps
npm run ui       # → http://127.0.0.1:5180/
```

Plain `npm install` works too. Setup detail: [docs/EASIER-SETUP.md](docs/EASIER-SETUP.md).

### Paste this to your assistant

Copy the block below into Cursor, Claude Code, or another coding agent so it can install and wire Local Cortex for you (clone only if you do not already have this repo):

```text
Install Local Cortex on this machine and register it as an MCP server named local-cortex.

1. If this repo is not already present, clone https://github.com/flores-ac/local-cortex.git and cd into it. Prefer an existing checkout if I already have one.
2. Require Node.js 20+. Run: npm run setup
3. Resolve the absolute repo path (pwd).
4. Register MCP server local-cortex:
   - Cursor: merge into ~/.cursor/mcp.json using scripts/mcp-launch.sh from this repo (stdio). Example shape: command /bin/bash, args [<repo>/scripts/mcp-launch.sh], stdio true.
   - Claude Code: merge into .claude/settings.json (project) or ~/.claude/settings.json with command node and args [<repo>/index.js].
   Do not overwrite unrelated MCP servers. Create the file if missing.
5. Tell me to fully restart the client, enable local-cortex if needed, then smoke-test with: Update my branch notes: Testing Local Cortex setup
6. Optional: npm run ui → http://127.0.0.1:5180/
7. Storage: writes ~/.local-cortex; may read a legacy store at ~/.cursor-cortex; never write into the legacy tree.
```

## Configure MCP

Get the repo path (`pwd`), then register **local-cortex**.

**Cursor** — `~/.cursor/mcp.json` (or Settings → MCP). Recommended launcher (finds Node 20+):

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

Restart Cursor, enable **local-cortex** under Features → Model Context Protocol, and confirm you see storage ready at `~/.local-cortex`.

**Claude Code** — project `.claude/settings.json` or `~/.claude/settings.json`:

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

Then restart Claude Code.

Smoke test in chat: `Update my branch notes: Testing Local Cortex setup`.

## Explorer

Cortex Explorer (vendored under [`explorer/`](explorer/)) is the visual UI for `~/.local-cortex` (plus readable legacy data). MCP stays in the assistant; the Explorer shows the graph.

```bash
npm run ui
```

Opens **http://127.0.0.1:5180/** (GraphQL hub on `:4000`, demo bridge on `:47123`). GraphQL alone: `npm run hub` → `http://localhost:4000/graphql`.

## Semantic search

Optional on-device embeddings let the assistant search by meaning, not just keywords. Generate once with `npm run embeddings:generate` (or `node generate-all-embeddings-cpu.js`). Encoding uses native `@tensorflow/tfjs-node`, lazy-loaded so MCP handshake stays fast. Full steps and flags: [docs/EASIER-SETUP.md](docs/EASIER-SETUP.md#vector-search-embeddings).

Without embeddings, search falls back to text match.

## Basic usage

```
Update branch notes: Fixed login validation for expired tokens in the JWT middleware.
Show me my uncommitted work
Generate a commit message
Search all my projects for JWT authentication solutions
```

## Tools

<details>
<summary><strong>Branch management</strong></summary>

- `update_branch_note` — Add entries to your development log
- `read_branch_notes` — Full file by default (including COMMIT separators); `mode=uncommitted` or `uncommittedOnly=true` for work since the last commit; optional date/`commitHash` filters
- `add_commit_separator` — Mark commit boundaries (auto via git hooks)
- `generate_commit_message` — Commit message from your notes
- `archive_branch_note` / `clear_branch_note` — Archive or reset a branch note
- `list_all_branch_notes` — Inventory across projects
- `search_branch_notes` — Cross-project branch-note search (semantic when embeddings exist)
- `timeline_reconstruction` — Chronological timeline (`7d` / `30d` / `90d`)

</details>

<details>
<summary><strong>Context and knowledge</strong></summary>

- `update_context_file` / `read_project_context` / `read_branch_context` / `read_pipeline_context` / `list_context_files`
- `create_tacit_knowledge` / `read_tacit_knowledge`
- `comprehensive_knowledge_search` — Global search across notes, knowledge, and context
- `generate_embeddings` — Regenerate vector embeddings
- `graphql_knowledge_query` — GraphQL over the knowledge store

</details>

<details>
<summary><strong>Checklists</strong></summary>

- `create_completion_checklist` / `read_checklist` / `update_checklist` / `sign_off_checklist`

</details>

<details>
<summary><strong>Critical thinking (Six Hats)</strong></summary>

- `request_critical_thinking_space` / `check_critical_thinking_status` / `request_thinking_guidance` / `add_perspective`
- `request_synthesis_space` / `request_synthesis_step_guidance` / `complete_synthesis_step`

</details>

<details>
<summary><strong>Sharing</strong></summary>

- `generate_context_zip` / `unpack_context` — Portable knowledge packages

</details>

## Advanced

```bash
node setup-hooks.js   # git hooks for automatic commit separators
npm run cli           # CLI entry (limited; prefer MCP for full tools)
```

## Troubleshooting

- **Tool not found** — Fully restart the client; confirm MCP is enabled and the path in config is correct.
- **Bad MCP config** — Validate JSON; check commas and quotes.
- **Weak semantic results** — Generate embeddings (see [EASIER-SETUP](docs/EASIER-SETUP.md#vector-search-embeddings)); or use text search.

## Contributing

Issues and pull requests welcome.

**Author:** Manuel Flores-Ramirez

## License

See [LICENSE](./LICENSE) and [docs/DIRECTION.md](docs/DIRECTION.md). Working draft: civilian governments, universities, and institutions may use Local Cortex; military / intelligence / law enforcement / surveillance stay prohibited. Do not call this open source yet.

© Manuel Flores-Ramirez.
