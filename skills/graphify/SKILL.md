---
name: graphify
description: "Map code and task relationships as a compact graph before large edits: entry points, callers, data stores, and tests, so the agent reads less and edits the right layer."
---

# graphify

Use before a large edit, a cross-repo port, or a bug fix in an unfamiliar area.

## Steps

1. Start at the real entry point named by the user or the card.
2. List the small graph around it: entry, owning module, callers, shared helpers, state or database owner, and tests.
3. Record each node as `path#symbol` and each edge as `calls`, `reads`, `writes`, `schedules`, or `tests`.
4. Put the graph on the Workboard card as a short text list. Update it as the change moves.
5. Reuse the graph to pick the smallest owning layer to change. Ask what step can disappear before adding code.

## Rules

- Keep the graph small: only nodes that affect the change.
- Never include secrets, credentials, or private data.
- Prefer text on the existing card over a new store or tool.
