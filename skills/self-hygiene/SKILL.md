---
name: self-hygiene
description: "Self-healing environment watchdog tied to the resource guard: check orphaned child processes, stale temp files, oversized logs, and swap/ZRAM health on long runs."
---

# self-hygiene

Use for periodic maintenance on long-running machines, especially low-memory hosts.

## Checks

1. List child processes that belong to NightClaw and stop orphaned browser, llama-server, or build workers that no run owns.
2. Clear stale build and download temp files older than one day, never user state, databases, or release backups.
3. Trim oversized logs by rotation, never by deleting audit records.
4. On Linux, check `/proc/meminfo` for `SwapTotal`. On a 4 GB host with less than 2 GB of swap or ZRAM, warn the owner and keep the local model budget at 2.4 GiB.
5. Run one heavy job at a time: model download, model load, Heretic, or full build. Scheduled work yields to foreground work.

## Rules

- Never kill a process you did not start or cannot identify.
- Never remove secrets, session data, goals, Workboard cards, or release backups.
- Report what was cleaned in one short checkpoint line.
