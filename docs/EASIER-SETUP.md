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
runs **tfjs 4.22** (CPU). There is no newer USE release to “upgrade into.”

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

- Register MCP as `local-cortex` pointing `node` at this repo’s `index.js`.
- Storage: writes `~/.local-cortex`; reads that first, then legacy `~/.cursor-cortex`.
