import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupCronServiceSuite } from "../../cron/service.test-harness.js";
import { createCronServiceState as createCronServiceStateBase } from "../../cron/service/state.js";
import { executeJobCore } from "./timer-execution.js";
import { buildScheduledGoalJobParams } from "../../cron/scheduled-goal.js";

const now = Date.parse("2026-03-23T12:00:00.000Z");

const { logger, makeStorePath } = setupCronServiceSuite({
  prefix: "cron-service-scheduled-goal",
});
let storePath: string;
let states: ReturnType<typeof createCronServiceStateBase>[] = [];

beforeEach(async () => {
  ({ storePath } = await makeStorePath());
  states = [];
});

afterEach(() => states.forEach((state) => void state));

function createState(extra: Record<string, unknown> = {}) {
  const state = createCronServiceStateBase({
    storePath,
    defaultAgentId: "main",
    nowMs: () => now,
    scheduler: { scope: () => ({}) } as any,
    enqueueSystemEvent: vi.fn(),
    runSessionEvent: vi.fn(async () => ({ status: "ok" as const })),
    runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    cronEnabled: true,
    log: logger,
    ...extra,
  });
  states.push(state);
  return state;
}

function makeScheduledGoalJob(overrides: Record<string, unknown> = {}) {
  const params = buildScheduledGoalJobParams({
    sessionKey: "agent:main:main",
    goalId: "goal-1",
    intervalMs: 60_000,
    endsAt: now + 3_600_000,
  });
  return {
    id: "scheduled-goal-job",
    name: "scheduled goal",
    enabled: true,
    createdAtMs: now - 60_000,
    updatedAtMs: now - 60_000,
    schedule: params.schedule,
    sessionTarget: params.sessionTarget,
    wakeMode: params.wakeMode,
    payload: params.payload,
    sessionKey: "agent:main:main",
    idleOnly: params.idleOnly,
    state: { nextRunAtMs: now - 1 },
    ...overrides,
  };
}

describe("scheduled goal executeJobCore gate", () => {
  it("disables the job when the schedule end time has passed", async () => {
    const job = makeScheduledGoalJob({
      payload: buildScheduledGoalJobParams({
        sessionKey: "agent:main:main",
        goalId: "goal-1",
        intervalMs: 60_000,
        endsAt: now - 1,
      }).payload,
    });
    const state = createState();
    const result = await executeJobCore(state, job as any);
    expect(result).toMatchObject({
      status: "skipped",
      summary: "schedule reached its end time",
      executionStarted: false,
      delivered: false,
      deliveryAttempted: false,
    });
    expect(job.enabled).toBe(false);
    expect(job.state.nextRunAtMs).toBeUndefined();
  });

  it("skips (without disabling) when the owning agent is busy", async () => {
    const job = makeScheduledGoalJob({ idleOnly: true });
    const state = createState({ isExecutionIdle: () => false });
    const result = await executeJobCore(state, job as any);
    expect(result).toMatchObject({
      status: "skipped",
      summary: "Automation deferred while its agent is busy",
      admissionDeferred: true,
      admissionDeferredReason: "busy",
      executionStarted: false,
      delivered: false,
      deliveryAttempted: false,
    });
    expect(job.enabled).toBe(true);
  });

  it("handles a null runtime config snapshot without crashing (bot daily limits)", async () => {
    const { createSessionGoal } = await import("../../config/sessions/goals.js");
    const { clearRuntimeConfigSnapshot } = await import("../../config/runtime-snapshot.js");
    const { upsertSessionEntryCore } = await import("../../config/sessions/session-accessor.js");
    await upsertSessionEntryCore({ storePath, sessionKey: "agent:main:main" }, {});
    clearRuntimeConfigSnapshot();
    const goal = await createSessionGoal({
      sessionKey: "agent:main:main",
      storePath,
      objective: "do work",
      origin: "bot",
      reason: "test",
    });
    const params = buildScheduledGoalJobParams({
      sessionKey: "agent:main:main",
      goalId: goal.id,
      intervalMs: 60_000,
      endsAt: now + 3_600_000,
    });
    const job = makeScheduledGoalJob({ payload: params.payload });
    const state = createState();
    const result = await executeJobCore(state, job as any);
    expect(result).toBeDefined();
    expect(job.enabled).toBe(true);
  });
});
