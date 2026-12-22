import { describe, expect, it } from "vitest";
import {
  MAX_CONSECUTIVE_NO_PROGRESS_RUNS,
  applyOwnerResumeForScheduledGoal,
  canResumeAfterOwnerReview,
  createScheduledGoalRunState,
  evaluateScheduledGoalRun,
  ownerReviewReason,
  recordScheduledGoalOutcome,
} from "./scheduled-goal.js";

const spec = { goalId: "g1" };

function gate(state: ReturnType<typeof createScheduledGoalRunState>) {
  return evaluateScheduledGoalRun({
    now: 100,
    jobEnabled: true,
    spec,
    goal: { id: "g1", status: "active", tokensUsed: 0, origin: "owner" },
    session: { idle: true },
    grant: { valid: true },
    state,
  });
}

describe("scheduled goal no-progress owner review", () => {
  it("pauses after three consecutive runs with the same blocker and flags owner review", () => {
    let state = createScheduledGoalRunState();
    for (let run = 1; run <= MAX_CONSECUTIVE_NO_PROGRESS_RUNS; run += 1) {
      state = recordScheduledGoalOutcome({
        state,
        outcome: { changed: false, blocker: "expired token", stateHash: "h1", runtimeMs: 10 },
        now: 1_000 + run,
      });
    }
    expect(state.consecutiveNoProgress).toBe(3);
    expect(state.ownerReview).toMatchObject({
      pausedAt: 1_003,
      blocker: "expired token",
      stateHash: "h1",
    });
    expect(state.ownerReview?.reason).toContain("owner-review:");
    expect(ownerReviewReason(state)).toContain("expired token");
    expect(gate(state)).toEqual({
      action: "disable",
      reason: expect.stringContaining("owner-review pending"),
    });
  });

  it("does not allow owner resume while the blocker is unchanged", () => {
    const paused = recordScheduledGoalOutcome({
      state: {
        ...createScheduledGoalRunState(),
        consecutiveNoProgress: 2,
        lastBlocker: "same blocker",
      },
      outcome: { changed: false, blocker: "same blocker" },
      now: 10,
    });
    expect(canResumeAfterOwnerReview(paused, { blocker: "same blocker" })).toBe(false);
    expect(canResumeAfterOwnerReview(paused, undefined)).toBe(false);
    const denied = applyOwnerResumeForScheduledGoal({
      state: paused,
      current: { blocker: "same blocker" },
    });
    expect(denied.resumed).toBe(false);
    expect(denied.reason).toContain("blocker has not changed");
  });

  it("allows owner resume after the blocker changes and resets the no-progress count", () => {
    const paused = recordScheduledGoalOutcome({
      state: {
        ...createScheduledGoalRunState(),
        consecutiveNoProgress: 2,
        lastBlocker: "dialog stuck",
        totalRuntimeMs: 500,
      },
      outcome: { changed: false, blocker: "dialog stuck" },
      now: 10,
    });
    const resumed = applyOwnerResumeForScheduledGoal({
      state: paused,
      current: { blocker: "dialog closed by owner" },
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.state.ownerReview).toBeUndefined();
    expect(resumed.state.consecutiveNoProgress).toBe(0);
    expect(resumed.state.lastBlocker).toBe("dialog closed by owner");
    expect(gate(resumed.state).action).toBe("run");
  });

  it("clears owner review after a changed run makes progress", () => {
    const paused = {
      ...createScheduledGoalRunState(),
      consecutiveNoProgress: 3,
      ownerReview: { pausedAt: 1, reason: "owner-review: paused", blocker: "x" },
    };
    const progressed = recordScheduledGoalOutcome({
      state: paused,
      outcome: { changed: true, stateHash: "new-state" },
    });
    expect(progressed.ownerReview).toBeUndefined();
    expect(progressed.consecutiveNoProgress).toBe(0);
  });
});
