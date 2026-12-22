import crypto from "node:crypto";
import type { GatewayScheduler } from "../infra/gateway-scheduler.js";
import {
  runDreamingPass,
  type DreamingCard,
  type DreamingFact,
  type DreamingPassInput,
  type DreamingQuietHours,
} from "../infra/nightclaw-dreaming.js";
import {
  appendDreamingQuirk,
  readDreamingCards,
  readDreamingQuirks,
  readDreamingFacts,
  readUrgentGoals,
  resolveNightclawDreamingStateDir,
  writeDreamingCards,
  writeDreamingFacts,
} from "../infra/nightclaw-dreaming-state.js";
import { scheduleGatewayIdleTask } from "./server-idle-task.js";

export type NightclawDreamingIdleTaskParams = {
  scheduler: GatewayScheduler;
  delayMs?: number;
  isBusy: () => boolean;
  isClosing: () => boolean;
  log: { warn: (message: string) => void };
  stateDir?: string;
  now?: () => number;
  quietHours?: DreamingQuietHours;
  facts?: readonly DreamingFact[] | (() => readonly DreamingFact[] | Promise<readonly DreamingFact[]>);
  completedCards?:
    | readonly DreamingCard[]
    | (() => readonly DreamingCard[] | Promise<readonly DreamingCard[]>);
  ownerActive?: () => boolean | Promise<boolean>;
  urgentGoalActive?: () => boolean | Promise<boolean>;
};

async function resolveValue<T>(value: T | (() => T | Promise<T>)): Promise<T> {
  if (typeof value === "function") {
    return await (value as () => T | Promise<T>)();
  }
  return value;
}

export function startNightclawDreamingIdleTask(params: NightclawDreamingIdleTaskParams): void {
  const delayMs = params.delayMs ?? 5 * 60 * 1000;
  const stateDir = params.stateDir ?? resolveNightclawDreamingStateDir();
  scheduleGatewayIdleTask({
    id: "nightclaw:dreaming",
    scheduler: params.scheduler,
    delayMs,
    retryDelayMs: Math.max(1_000, delayMs),
    isClosing: params.isClosing,
    isBusy: params.isBusy,
    log: params.log,
    errorMessage: "NightClaw idle dreaming failed",
    run: async (signal) => {
      const now = params.now?.() ?? Date.now();
      const facts =
        params.facts !== undefined
          ? await resolveValue(params.facts)
          : await readDreamingFacts(stateDir);
      const completedCards =
        params.completedCards !== undefined
          ? await resolveValue(params.completedCards)
          : await readDreamingCards(stateDir);
      const ownerActive = params.ownerActive ?? (() => false);
      const urgentGoalActive =
        params.urgentGoalActive ??
        (async () => (await readUrgentGoals(stateDir)).length > 0);

      const input: DreamingPassInput = {
        now,
        quietHours: params.quietHours ?? { startHour: 1, endHour: 5 },
        ownerActive,
        urgentGoalActive,
        facts,
        completedCards,
        writeFact: async (entry) => {
          const current = await readDreamingFacts(stateDir);
          const merged = new Set(entry.mergedFrom);
          const next = current.filter((fact) => !merged.has(fact.id) || fact.text === entry.text);
          next.push({ id: crypto.randomUUID(), text: entry.text, updatedAt: entry.updatedAt });
          await writeDreamingFacts(stateDir, next);
        },
        deleteFact: async (id) => {
          const current = await readDreamingFacts(stateDir);
          await writeDreamingFacts(
            stateDir,
            current.filter((fact) => fact.id !== id),
          );
        },
        summarizeCard: async (card, summary) => {
          const current = await readDreamingCards(stateDir);
          const index = current.findIndex((entry) => entry.id === card.id);
          if (index >= 0) {
            const existing = current[index];
            if (existing) {
              current[index] = { ...existing, notes: summary };
              await writeDreamingCards(stateDir, current);
            }
          }
        },
        archiveCard: async (id, reason) => {
          const current = await readDreamingCards(stateDir);
          const index = current.findIndex((entry) => entry.id === id);
          if (index >= 0) {
            const existing = current[index];
            if (existing) {
              current[index] = {
                ...existing,
                archivedAt: now,
                notes: [existing.notes, reason].filter(Boolean).join(" "),
              };
              await writeDreamingCards(stateDir, current);
            }
          }
        },
        writeQuirk: async (line) => {
          await appendDreamingQuirk(stateDir, line);
        },
        readQuirks: () => readDreamingQuirks(stateDir),
      };
      signal.throwIfAborted();
      await runDreamingPass(input);
    },
  });
}