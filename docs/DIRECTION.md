# Local Cortex

Local Cortex is the successor to Cursor Cortex. Cursor Cortex stays available
as the legacy product under the Parachute Public License. New work lands here.
There is one main line of evolution.

This direction was recorded on 2026-11-22 from the Cloud Cortex note
`cortex-pitch / pitch/business-plan` ("Local Cortex como sucesor de Cursor
Cortex y vía de adopción de Cloud Cortex"). That note is the source. The
earlier decision to leave the Cursor Cortex engine untouched is not a veto on
this successor.

## What this repository is

- A separate product name, independent of Cursor, so the same memory server
  can be offered to any MCP assistant.
- The place for installation, dependency, tool, and performance work.
- A local product that is useful on its own. Cloud Cortex is the later choice
  when an organization wants shared memory, permissions, and administration.
- Customer knowledge stays the customer's. It remains portable and exportable.

## What this repository is not

- Not a government-specific product. Cortex Gov and Cortex EDU, if they
  happen, are separate adaptations on this base.
- Not a claim that a local install means processing never leaves the
  building. The memory store is local. If the assistant calls a hosted model,
  prompts and retrieved context go to that model.
- Not a finished license. See `LICENSE`.

## Memory store

Local Cortex **writes** to `~/.local-cortex`. It **reads** that directory first,
and falls back to the legacy Cursor Cortex store at `~/.cursor-cortex` when a
file is missing locally. It never writes into `~/.cursor-cortex`.

Both servers can run against their own write roots without clobbering each
other. Shared history remains visible through the read fallback until notes
are updated (updates are copy-on-write into `~/.local-cortex`).

A checked migration into Cloud Cortex, preserving notes, sources, and
relations, is still future work. It has not been proven in this repository.

## License direction

Civilian governments, public universities, and other institutions may use
Local Cortex. Military, intelligence, law enforcement, surveillance, border
enforcement, and the named actors barred by the Parachute Public License stay
barred. Commercial terms (if any) are separate from this license draft.

Third-party redistribution / competing hosted service terms are not decided
yet; keep that out of LICENSE until they are. MIT, Apache-2.0, AGPL-3.0, and
Elastic License 2.0 were considered and not selected.

## Branches

- `main` — the successor line.
- `stage` — the branch that is about to be released.
- `dev` — the branch where the next change starts.

## Relationship

Local Cortex is meant to be the free local start. Cloud Cortex is the shared
product a customer can choose later, from the same provider, with compatible
formats. A customer can also pay for installation, training, support, and
maintenance and never move to Cloud Cortex.
