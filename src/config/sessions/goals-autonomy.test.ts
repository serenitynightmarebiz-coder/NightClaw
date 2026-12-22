import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../types.openclaw.js";
import {
  canBotModifyGoal,
  evaluateBotGoalCreation,
  resolveBotGoalLimits,
  resolveGoalAutonomyPermission,
} from "./goals-autonomy.js";

describe("goal autonomy", () => {
  it("defaults goal.autonomy on for the main agent and honors explicit opt-out", () => {
    expect(resolveGoalAutonomyPermission(undefined, "main")).toBe(true);
    expect(
      resolveGoalAutonomyPermission({ agents: { entries: { main: { tools: { goalAutonomy: false } } } } } as OpenClawConfig, "main"),
    ).toBe(false);
    expect(
      resolveGoalAutonomyPermission({ tools: { goalAutonomy: false } } as OpenClawConfig, "main"),
    ).toBe(false);
  });

  it("allows one bot-owned goal inside daily limits with a visible reason", () => {
    const base = {
      existingGoals: [],
      usageToday: { tokens: 100, runtimeMs: 100 },
      objective: "Improve docs",
      reason: "Repeated docs drift noticed in checkpoints",
    };
    expect(evaluateBotGoalCreation(base)).toEqual({ allowed: true });
    expect(
      evaluateBotGoalCreation({ ...base, reason: "  " }),
    ).toEqual({ allowed: false, reason: "bot-owned goals need a visible reason" });
    expect(
      evaluateBotGoalCreation({
        ...base,
        existingGoals: [{ id: "g1", status: "active", origin: "bot" }],
      }),
    ).toEqual({ allowed: false, reason: "bot-owned goal limit reached" });
    expect(
      evaluateBotGoalCreation({
        ...base,
        existingGoals: [{ id: "g0", status: "active", origin: "owner" }],
      }),
    ).toEqual({ allowed: false, reason: "owner goal has priority; finish or stop it first" });
  });

  it("enforces daily token and runtime limits", () => {
    const limits = resolveBotGoalLimits({ dailyTokenLimit: 1000, dailyRuntimeLimitMs: 2000 });
    expect(
      evaluateBotGoalCreation({
        existingGoals: [],
        usageToday: { tokens: 1000, runtimeMs: 0 },
        limits,
        objective: "x",
        reason: "y",
      }),
    ).toEqual({ allowed: false, reason: "bot-owned goal daily token limit reached" });
    expect(
      evaluateBotGoalCreation({
        existingGoals: [],
        usageToday: { tokens: 0, runtimeMs: 2000 },
        limits,
        objective: "x",
        reason: "y",
      }),
    ).toEqual({ allowed: false, reason: "bot-owned goal daily runtime limit reached" });
  });

  it("does not let the bot change or weaken an owner goal without an owner request", () => {
    const ownerGoal = { id: "g1", status: "active", origin: "owner" as const };
    const botGoal = { id: "g2", status: "active", origin: "bot" as const };
    expect(canBotModifyGoal({ action: "clear", goal: ownerGoal })).toMatchObject({
      allowed: false,
    });
    expect(canBotModifyGoal({ action: "replace", goal: ownerGoal })).toMatchObject({
      allowed: false,
    });
    expect(canBotModifyGoal({ action: "pause", goal: ownerGoal, ownerRequested: true })).toEqual({
      allowed: true,
    });
    expect(canBotModifyGoal({ action: "complete", goal: botGoal })).toEqual({ allowed: true });
  });
});
