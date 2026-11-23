# Local Cortex Explorer

Knowledge-graph UI vendored into Local Cortex from the standalone Cortex Explorer
repo. Talks to this checkout’s GraphQL hub on `:4000` and the demo bridge on
`:47123` (MCP tool glow).

## Run from repo root

```bash
npm run setup            # once — installs root + explorer deps
npm run explorer         # hub + bridge + UI → http://127.0.0.1:5180/
```

`serve.mjs` defaults `CORTEX_ROOT` to the parent directory (this Local Cortex
checkout). Override only if the hub lives elsewhere:

```bash
CORTEX_ROOT=/path/to/local-cortex npm run explorer
```

## Dev (hot reload)

```bash
npm run hub              # terminal 1 — GraphQL :4000
npm run explorer:install # if needed
cd explorer && npm run dev   # Vite — usually :5175; needs hub already up
```

After source changes, refresh the static build used by `npm run explorer`:

```bash
npm run explorer:build
```

## Ports

| Service | Default |
|---------|---------|
| UI (`serve.mjs`) | `5180` |
| Vite `dev` | `5175` |
| Demo bridge | `47123` |
| GraphQL hub | `4000` |

Memory: GraphQL hub reads `~/.local-cortex` and falls back to `~/.cursor-cortex`.
