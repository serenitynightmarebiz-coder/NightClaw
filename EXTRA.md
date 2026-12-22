**"Dreaming" / Idle Memory Consolidation**

Humans organize what they learned while sleeping; long-running agents usually just accumulate noisy logs until context windows bloat.

- **How it works:** During low-activity night hours when no urgent goal is running, schedule a lightweight consolidation pass over `memory-core` and old Workboard cards—deduplicating facts, archiving completed task noise, and summarizing recurring repo quirks so future runs start faster with fewer tokens.

**Self-Healing Local Environment Watchdog**

On a 4 GB machine running for weeks, zombie browser processes, stray `llama-cpp` servers, or full `/tmp` caches silently eat RAM until the OS freezes.

- **How it works:** Give NightClaw a lightweight periodic self-hygiene check (tied to your Resource Guard) that spots orphaned child processes, clears stale build/download temp files, and trims oversized logs—keeping the machine healthy over multi-month runs without manual maintenance.

**"Shadow Workspace" Experimentation Before Touching Real Repos**

Instead of risking half-finished ideas in your main checkout, let NightClaw test risky refactors or unfamiliar libraries in a disposable scratch worktree first.

- **How it works:** Extend your `port-code` / worktree flow with an explicit `experiment` mode: NightClaw spins up a temporary git worktree, tries an approach, runs tests, and if it's messy or fails, deletes the worktree cleanly and only keeps a 3-line lesson learned on the Workboard.

**Visual "Before & After" Diffs for UI/Desktop Work**

When NightClaw edits a web app, desktop config, or UI layout, code diffs alone don't prove it didn't break the visual layout.

- **How it works:** Since you already have `cua-computer` and `browser`, have NightClaw capture a quick **before** screenshot and **after** screenshot attached to the Workboard checkpoint whenever it modifies visual files, then automatically purge old screenshots once the card is closed to save disk space.

**"Leave a Note for Me" Handoff Mode**

When you sit back down at your computer (or open the remote link on your phone) while NightClaw is mid-task, you shouldn't have to abruptly kill its process and lose context. This could be made as a default enabled option which can be disabled in settings or through the bot.

- **How it works:** Add a **"Yield Desk"** trigger (triggered automatically if physical mouse/keyboard input is detected, or via a button in the Control UI) where NightClaw immediately pauses CUA actions, writes a 10-second checkpoint of what it was about to click, and hands control cleanly back to you until you're idle again.

**Human Window & Tab Habits (Desktop Hygiene)**

Bots leave 40 browser tabs open until a 4 GB machine crashes, or alt-tab frantically every second.

- **How it fits:** Teach the `computer-human` skill to work like a tidy human—closing finished tabs, scrolling smoothly with mouse wheel increments instead of jumping straight to the bottom, and occasionally highlighting text while reading or copying via `Ctrl+C` / `Ctrl+V` instead of always injecting raw strings.

**"Reading & Thinking" Dwell Pauses (Action Pacing)**

A human doesn't click the millisecond a page renders or paste a reply 0.1 seconds after reading a prompt—they scan the screen first. Make this enabled by default and can be disabled in settings or through the bot.

- **How it fits:** In your `computer-human` skill or CUA wrapper, scale the delay before the next click/type based on how much text changed on screen (e.g., ~200–300 words per minute reading dwell after opening a new page or dialog) before acting.

**Curved Mouse Paths & Overshoot-Correct (CUA Pointer)**

Bots snap the cursor in a straight line at infinite speed or teleport straight to `(x, y)` coordinates, which looks unnatural and occasionally trips basic UI hover states.

- **How it fits:** Add a small Bezier curve + micro-jitter path generator in [cua-computer](https://pypi.org/project/cua-computer/) before clicks, with a slight overshoot-and-settle on small targets (like close buttons or checkboxes), plus a `teleport` mode when speed matters.

Cap "No-Progress" Retry Loops in Autonomous & Scheduled Goals (Phase 4)

A scheduled goal running every 10 minutes over weeks can hit a deterministic error (e.g., an expired API token, rate limit, or stubborn UI dialog) and burn through its daily token budget repeating the exact same failing action.

- **Fix:** Track a lightweight `consecutiveSameErrorCount` or state hash on the Workboard checkpoint. If **3 consecutive scheduled runs** end with the same blocker or zero file/state changes, automatically pause the schedule and flag the card for owner review instead of waiting for the daily budget to run out.

Add a "Swap & ZRAM" Check on 4 GB Linux Hosts (Phase 2)

On a 4 GB RAM machine, physical free RAM alone can be misleading—if the host has no swap or ZRAM enabled, a sudden memory spike from a browser tab + Node.js + GGUF model will trigger the Linux OOM killer and wipe out the Gateway mid-task.

- **Fix:** Have the [llama-cpp](https://github.com/ggml-org/llama.cpp) hardware probe check `/proc/meminfo` (`SwapTotal` / `SwapFree` or `zram` devices) on Linux. If total swap is under 2 GB on a 4 GB host, lower the model peak memory budget from 3 GiB to **2.2–2.5 GiB** and surface a warning in `nightclaw doctor`.

Enforce an "Unattended Desktop Lock/Screensaver" Check (Phase 3 & 4)

For a computer agent running for weeks or months, scheduled CUA desktop actions will silently click into a black screen or lock prompt if the OS display sleeps or locks while you are away.

- **Fix:** In your `computer-human` skill and CUA preflight, detect lock-screen or display-sleep states before executing mouse/keyboard actions. If the screen is locked and no safe unlock flow is configured, pause the CUA step and record a clear `blocked: display locked` status on the Workboard card rather than burning tokens clicking blindly.

Freeze or Snapshot the Active Workboard Card Before Self-Update (Phase 4 & 5)

When the bot updates its own code, a schema change or bug in the new release could corrupt the active Workboard card or session state during its first post-restart turn.

- **Fix:** Before the release helper switches `current`, copy the SQLite database (or export the active Workboard card and goal JSON) into the release backup folder alongside the previous code build. If a rollback triggers, the owner also has a clean pre-update checkpoint.

Add a "Startup Boot-Loop" Guard to the Self-Update Helper (Phase 5)

Your staged release helper runs an isolated health check before switching `current`, which catches immediate startup crashes. However, a bad self-edit can pass a quick `/health` probe and then crash 15 seconds later when loading a session, running a cron tick, or initializing `llama-cpp`.

- **Fix:** Have your service supervisor wrapper write a short-lived `.boot-pending` timestamp file on release switch and clear it only after the Gateway stays healthy for **60 seconds**. If the process exits while `.boot-pending` exists, automatically revert `current` to the previous release before restarting.

One more thing Skills will be used for the AI mostly alot of context window saving skills plus graphify