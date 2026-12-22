import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withStateDirEnv } from "openclaw/plugin-sdk/test-env";
import { createCapturedPluginRegistration } from "openclaw/plugin-sdk/plugin-test-runtime";
import plugin from "../../extensions/workboard/index.js";
import { WorkboardStore } from "../../extensions/workboard/src/store.js";
import { syncNightclawDreamingInputs, createNightclawDreamingSyncProviders } from "./nightclaw-dreaming-sync.js";
import { registerNightclawDreamingProvider, getNightclawDreamingProviders, resetNightclawDreamingProviderRegistryForTests } from "./nightclaw-dreaming-provider-registry.js";
import { resolveNightclawDreamingStateDir } from "./nightclaw-dreaming-state.js";
import { readDreamingCards } from "./nightclaw-dreaming-state.js";

const runtimeSource = fileURLToPath(new URL("../../extensions/workboard/index.ts", import.meta.url));
const workerModuleUrl = new URL("../../extensions/workboard/src/sqlite-store.worker.ts", import.meta.url);

describe("nightclaw dreaming sync", () => {
  beforeEach(() => resetNightclawDreamingProviderRegistryForTests());
  afterEach(() => resetNightclawDreamingProviderRegistryForTests());

  it("syncs a completed workboard card via the plugin reader", async () => {
    await withStateDirEnv("nightclaw-sync-", async ({ stateDir }) => {
      process.env.OPENCLAW_STATE_DIR = stateDir;
      const captured = createCapturedPluginRegistration({ ...plugin, registrationMode: "full" });
      captured.api.runtimeSource = runtimeSource;
      plugin.register(captured.api as any);

      // Create a done card using the store the plugin opened.
      const store = WorkboardStore.openSqlite(workerModuleUrl);
      await store.create({ title: "Ship it", status: "done" });
      await store.close();

      const workspaceDir = process.cwd();
      const registry = getNightclawDreamingProviders();
      const providers = createNightclawDreamingSyncProviders(workspaceDir);
      if (registry.readCompletedCards) providers.readCompletedCards = registry.readCompletedCards as any;

      const nightStateDir = resolveNightclawDreamingStateDir();
      await syncNightclawDreamingInputs({ stateDir: nightStateDir, env: {}, providers });

      const cards = await readDreamingCards(nightStateDir);
      const titles = cards.map((c) => c.title);
      expect(titles).toContain("Ship it");
      // "closed" may not be a valid status; check if mapped
    });
  });

  it("syncs an urgent goal from a temp sessions.json", async () => {
    await withStateDirEnv("nightclaw-sync-", async ({ stateDir }) => {
      process.env.OPENCLAW_STATE_DIR = stateDir;
      const { getRuntimeConfig, captureRuntimeConfigAsyncReader } = await import("../config/config.js");
      await captureRuntimeConfigAsyncReader()();
      const { resolveSessionStorePathCore } = await import("../config/sessions/paths.js");
      const cfg = getRuntimeConfig();
      const storePath = resolveSessionStorePathCore(cfg.session?.store, { agentId: "main" });
      await fs.mkdir(path.dirname(storePath), { recursive: true });
      const sessionEntry = { goal: { id: "goal-1", objective: "Ship the release", status: "active", createdAt: 1, updatedAt: 2, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 } };
      await fs.writeFile(storePath, JSON.stringify({ "agent:main:main": sessionEntry }), "utf8");

      const { readNightclawUrgentGoals } = await import("../gateway/nightclaw-urgent-goals.js");
      registerNightclawDreamingProvider({ readUrgentGoals: () => readNightclawUrgentGoals(cfg) });
      const registry = getNightclawDreamingProviders();
      const providers = createNightclawDreamingSyncProviders(process.cwd());
      if (registry.readUrgentGoals) providers.readUrgentGoals = registry.readUrgentGoals as any;

      const nightStateDir = resolveNightclawDreamingStateDir();
      await syncNightclawDreamingInputs({ stateDir: nightStateDir, env: {}, providers });

      const raw = JSON.parse(await fs.readFile(path.join(nightStateDir, "nightclaw-urgent-goals.json"), "utf8"));
      expect(raw).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Ship the release" })]));
    });
  });
});
