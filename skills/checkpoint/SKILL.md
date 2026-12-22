---
name: checkpoint
description: "Compact NightClaw habit: write durable task checkpoints for long operations, visual before/after evidence, shadow experiments, and turn ends with progress, a blocker, or a stop."
---

# checkpoint

Use for long tasks and long operations.

## When to write a checkpoint

- Before a long operation.
- When a turn ends with progress, a blocker, or a stop.
- Before a self-code release switch: record the old release, new release, checks, and rollback result.

## Card content

Record in the Workboard card linked to the goal: done, next step, blocker, changed files, tests or checks, and the command or path needed to resume.

For scheduled or autonomous goals, also keep a small progress fingerprint: the last state hash or blocker, and how many consecutive runs ended with no change. After 3 runs with no progress the schedule pauses and the card is flagged for owner review.

## Visual before and after

- When a change touches visual files or UI layout, capture a before screenshot and an after screenshot and attach both to the Workboard checkpoint.
- Purge old screenshots when the card is closed to save disk space.
- Store only summaries and screenshot paths, never secrets.

## Rules

- Keep secrets and full tool output out of cards.
- A mission longer than one context window reads the card first, not the whole transcript.
