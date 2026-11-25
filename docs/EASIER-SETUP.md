# Easier setup

Status: **one-command install**; plain `npm install` works (no `--legacy-peer-deps`).

## Install everything (MCP + Explorer UI)

```bash
npm run setup
```

Requires Node.js 20+. Runs `npm install` for the MCP server, then installs
`explorer/` UI dependencies, and prints the MCP config snippet.

Equivalent:

```bash
npm install
npm run explorer:install   # if you skipped setup
```

## Why we used to need `--legacy-peer-deps`

`@tensorflow-models/universal-sentence-encoder@1.3.3` (latest) still declares
peer deps on `@tensorflow/tfjs-core` / `converter` **^3.6.0**. Local Cortex
runs **tfjs 4.22** with native `@tensorflow/tfjs-node` for encode. There is no
newer USE release to “upgrade into.”

Runtime already worked on tfjs 4; npm only refused the tree. We fixed install
with `package.json` `overrides` that point USE at our tfjs 4 packages.

Still open if you want a cleaner long-term fix: replace USE with another
on-device embedding model (behavior change — do not do silently).

## Run the UI

```bash
npm run ui
```

→ http://127.0.0.1:5180/

## After setup

- Register MCP as `local-cortex` pointing `node` at this repo’s `index.js`
  (or `scripts/mcp-launch.sh`). See the root [README](../README.md).
- Storage: writes `~/.local-cortex`; reads that first, then a legacy store at `~/.cursor-cortex` if present.

## Vector search (embeddings)

Optional. Pre-computed embeddings make semantic search useful; without them,
search falls back to text match. Encode uses native `tfjs-node` (lazy-loaded
by the MCP server so handshake is not blocked).

**Requirements:** Node.js 20+, roughly 2GB RAM for the model, disk for vectors.

```bash
# Generate embeddings for tacit knowledge, branch notes, and context files
npm run embeddings:generate
# same as: node generate-all-embeddings-cpu.js

# Force regenerate (ignore existing files)
node generate-all-embeddings-cpu.js --force

# Verbose progress
node generate-all-embeddings-cpu.js --verbose
```

Embeddings are written under `~/.local-cortex/embeddings/`. Legacy vectors under
`~/.cursor-cortex/embeddings/` remain readable when a local file is missing.

You can also call the MCP tool `generate_embeddings` from the assistant
(`forceRegenerate`, `verbose` optional).
