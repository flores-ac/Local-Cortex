# Easier setup

Status: considered, not built.

Today a fresh install needs:

```bash
npm install --legacy-peer-deps
```

The public Cursor Cortex README attributes that flag to TensorFlow.js peer
conflicts between the Universal Sentence Encoder stack and `@tensorflow/tfjs`
v4. This fork has not yet audited the dependency tree of this checkout, so
that explanation is inherited, not re-diagnosed.

## Why it matters

Local Cortex is meant for companies, universities, and civilian governments,
not only for people who already live in npm. `--legacy-peer-deps` is an
acceptable developer workaround and a poor first step for an institution.

## Options to weigh before changing dependencies

1. **Installer wrapper.** A `npm run setup` or small script that runs the
   known install command, checks Node 18+, and prints the MCP config block
   with the real path filled in. Smallest change. Does not remove TensorFlow.
2. **Make embeddings optional.** The server already falls back when the
   embedding model is unavailable. A default install without
   `@tensorflow/tfjs-node` and the Universal Sentence Encoder would avoid the
   peer conflict for people who only need text search. Semantic search would
   be a second, explicit step.
3. **Replace the local model.** Swap Universal Sentence Encoder for a
   dependency that installs cleanly, or call an embedding API. This changes
   behavior and, for an on-prem institution, may send text off the machine.
   Do not do it silently.
4. **Pin and override.** Keep TensorFlow and add an npm `overrides` field so
   a normal `npm install` works. Only after the tree is audited and tests
   show embeddings still load.

Do not start with option 3 or 4. Measure the current install and the current
tool set first, then pick the smallest change that lets a non-developer reach
a running server.

## Still true until that work lands

- Node.js 18 or newer.
- `npm install --legacy-peer-deps`
- MCP config still points `node` at this repo's `index.js`.
- Register the server as `local-cortex`. Do not run it beside Cursor Cortex.
