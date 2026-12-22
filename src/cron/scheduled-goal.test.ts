import { describe, expect, it } from "vitest";
import {
  buildScheduledGoalJobParams,
  createScheduledGoalRunState,
  evaluateScheduledGoalRun,
  parseScheduledGoalMessage,
  recordScheduledGoalOutcome,
  type ScheduledGoalGateInput,
} from "./scheduled-goal.js";

const NOW = 1_000_000;

function input(overrides: Partial<ScheduledGoalGateInput> = {}): ScheduledGoalGateInput {
  return {
    now: NOW,
    jobEnabled: true,
    spec: { goalId: "goal-1" },
    goal: { id: "goal-1", status: "active", tokensUsed: 0 },
    session: { idle: true },
    grant: { valid: true },
    state: createScheduledGoalRunState(),
    ...overrides,
  };
}

describe("scheduled goal", () => {
  it("builds a cron job that targets one session and embeds the goal marker", () => {
    const job = buildScheduledGoalJobParams({
      sessionKey: "agent:main:main",
      goalId: "goal-1",
      objective: "Ship the fix",
      intervalMs: 600_000,
      endsAt: NOW + 3_600_000,
      tokenBudget: 50_000,
      timeoutSeconds: 300,
    });

    expect(job).toMatchObject({
      schedule: { kind: "every", everyMs: 600_000 },
      sessionTarget: "session:agent:main:main",
      idleOnly: true,
      payload: { kind: "agentTurn", timeoutSeconds: 300 },
    });
    const message = (job.payload as { message: string }).message;
    expect(parseScheduledGoalMessage(message)).toEqual({
      goalId: "goal-1",
      endsAt: NOW + 3_600_000,
      tokenBudget: 50_000,
    });
    expect(parseScheduledGoalMessage("plain automation message")).toBeUndefined();
  });

  it("validates that exactly one schedule type is set", () => {
    expect(() => buildScheduledGoalJobParams({ sessionKey: "s", goalId: "g" })).toThrow(
      "exactly one",
    );
    expect(() =>
      buildScheduledGoalJobParams({ sessionKey: "s", goalId: "g", intervalMs: 10, cronExpr: "* * * * *" }),
    ).toThrow("exactly one");
    expect(() =>
      buildScheduledGoalJobParams({ sessionKey: "s", goalId: "g", intervalMs: 0 }),
    ).toThrow("intervalMs");
  });

  it("runs only when the goal is active and the owning session is idle", () => {
    expect(evaluateScheduledGoalRun(input())).toMatchObject({
      action: "run",
      continuation: "goal",
      goalId: "goal-1",
    });
    expect(evaluateScheduledGoalRun(input({ session: { idle: false } }))).toEqual({
      action: "skip",
      reason: "owning session is busy",
    });
    expect(
      evaluateScheduledGoalRun(
        input({ state: { ...createScheduledGoalRunState(), activeRunId: "run-1" } }),
      ),
    ).toEqual({ action: "skip", reason: "a scheduled goal run is already active" });
  });

  it("disables at the end time and when access is revoked", () => {
    expect(
      evaluateScheduledGoalRun(input({ spec: { goalId: "goal-1", endsAt: NOW } })),
    ).toEqual({ action: "disable", reason: "schedule reached its end time" });
    expect(
      evaluateScheduledGoalRun(input({ grant: { valid: false, reason: "grant expired" } })),
    ).toEqual({ action: "disable", reason: "access revoked: grant expired" });
  });

  it.each([
    ["paused", { action: "skip", reason: "goal is paused" }],
    ["budget_limited", { action: "skip", reason: "goal is budget_limited" }],
    ["blocked", { action: "disable", reason: "goal is blocked" }],
    ["complete", { action: "disable", reason: "goal is complete" }],
  ] as const)("handles a %s goal", (status, expected) => {
    expect(
      evaluateScheduledGoalRun(input({ goal: { id: "goal-1", status, tokensUsed: 0 } })),
    ).toEqual(expected);
  });

  it("skips budget and runtime limited goals and enforces bot daily limits", () => {
    expect(
      evaluateScheduledGoalRun(
        input({ spec: { goalId: "goal-1", tokenBudget: 100 }, goal: { id: "goal-1", status: "active", tokensUsed: 100 } }),
      ),
    ).toEqual({ action: "skip", reason: "goal token budget reached" });
    expect(
      evaluateScheduledGoalRun(
        input({ spec: { goalId: "goal-1", runtimeBudgetMs: 1000 }, state: { ...createScheduledGoalRunState(), totalRuntimeMs: 1000 } }),
      ),
    ).toEqual({ action: "disable", reason: "goal runtime budget reached" });
    expect(
      evaluateScheduledGoalRun(
        input({
          goal: { id: "goal-1", status: "active", tokensUsed: 0, origin: "bot" },
          limits: { dailyTokenLimit: 100, usedTodayTokens: 100 },
        }),
      ),
    ).toEqual({ action: "skip", reason: "bot-owned goal daily limit reached" });
  });

  it("pauses after three consecutive runs with no progress", () => {
    let state = createScheduledGoalRunState();
    for (let run = 0; run < 3; run += 1) {
      expect(evaluateScheduledGoalRun(input({ state })).action).toBe("run");
      state = recordScheduledGoalOutcome({
        state,
        outcome: { blocker: "waiting for login", changed: false, runtimeMs: 100 },
      });
    }
    expect(state.consecutiveNoProgress).toBe(3);
    expect(evaluateScheduledGoalRun(input({ state }))).toMatchObject({
      action: "disable",
      reason: expect.stringContaining("owner-review pending"),
    });

    const recovered = recordScheduledGoalOutcome({
      state,
      outcome: { changed: true, stateHash: "new-state", runtimeMs: 50 },
    });
    expect(recovered.consecutiveNoProgress).toBe(0);
    expect(evaluateScheduledGoalRun(input({ state: recovered })).action).toBe("run");
  });

  it("does not treat a new blocker as no progress when state changed", () => {
    const first = recordScheduledGoalOutcome({
      state: createScheduledGoalRunState(),
      outcome: { blocker: "waiting for login", changed: true },
    });
    const second = recordScheduledGoalOutcome({
      state: first,
      outcome: { blocker: "network error", changed: true },
    });
    expect(second.consecutiveNoProgress).toBe(0);
    expect(second.lastBlocker).toBe("network error");
  });
});
