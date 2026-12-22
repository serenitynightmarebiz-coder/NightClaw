import type { OpenClawConfig } from "../types.openclaw.js";

export const GOAL_AUTONOMY_PERMISSION = "goal.autonomy";

export type BotGoalLimits = {
  maxActiveBotGoals: number;
  dailyTokenLimit: number;
  dailyRuntimeLimitMs: number;
};

export const DEFAULT_BOT_GOAL_LIMITS: BotGoalLimits = {
  maxActiveBotGoals: 1,
  dailyTokenLimit: 250_000,
  dailyRuntimeLimitMs: 8 * 60 * 60 * 1000,
};

export type GoalOwnershipView = {
  id: string;
  status: string;
  origin?: "owner" | "bot";
};

export function resolveBotGoalLimits(overrides: Partial<BotGoalLimits> = {}): BotGoalLimits {
  return {
    maxActiveBotGoals: Math.max(1, overrides.maxActiveBotGoals ?? DEFAULT_BOT_GOAL_LIMITS.maxActiveBotGoals),
    dailyTokenLimit: Math.max(1, overrides.dailyTokenLimit ?? DEFAULT_BOT_GOAL_LIMITS.dailyTokenLimit),
    dailyRuntimeLimitMs: Math.max(
      1,
      overrides.dailyRuntimeLimitMs ?? DEFAULT_BOT_GOAL_LIMITS.dailyRuntimeLimitMs,
    ),
  };
}

export type GoalAutonomyLimitsConfig = Partial<BotGoalLimits>;

export function resolveGoalAutonomyGoalLimits(
  config: OpenClawConfig | null | undefined,
  agentId: string | undefined,
): BotGoalLimits {
  const agentLimits = agentId ? config?.agents?.entries?.[agentId]?.tools?.goalLimits : undefined;
  const globalLimits = config?.tools?.goalLimits;
  return resolveBotGoalLimits({ ...globalLimits, ...agentLimits });
}

export function resolveGoalAutonomyPermission(
  config: OpenClawConfig | null | undefined,
  agentId: string | undefined,
): boolean {
  if (config?.tools?.goalAutonomy !== undefined) {
    return config.tools.goalAutonomy;
  }
  if (agentId) {
    const agentValue = config?.agents?.entries?.[agentId]?.tools?.goalAutonomy;
    if (agentValue !== undefined) {
      return agentValue;
    }
  }
  return true;
}

function isFinished(goal: GoalOwnershipView): boolean {
  return goal.status === "complete";
}

export function evaluateBotGoalCreation(params: {
  existingGoals: readonly GoalOwnershipView[];
  usageToday: { tokens: number; runtimeMs: number };
  limits?: Partial<BotGoalLimits>;
  objective: string;
  reason: string;
  ownerRequested?: boolean;
}): { allowed: true } | { allowed: false; reason: string } {
  if (!params.objective.trim()) {
    return { allowed: false, reason: "objective required" };
  }
  if (!params.reason.trim()) {
    return { allowed: false, reason: "bot-owned goals need a visible reason" };
  }
  const limits = resolveBotGoalLimits(params.limits);
  const unfinished = params.existingGoals.filter((goal) => !isFinished(goal));
  if (!params.ownerRequested && unfinished.some((goal) => goal.origin !== "bot")) {
    return { allowed: false, reason: "owner goal has priority; finish or stop it first" };
  }
  const activeBotGoals = unfinished.filter((goal) => goal.origin === "bot");
  if (activeBotGoals.length >= limits.maxActiveBotGoals) {
    return { allowed: false, reason: "bot-owned goal limit reached" };
  }
  if (params.usageToday.tokens >= limits.dailyTokenLimit) {
    return { allowed: false, reason: "bot-owned goal daily token limit reached" };
  }
  if (params.usageToday.runtimeMs >= limits.dailyRuntimeLimitMs) {
    return { allowed: false, reason: "bot-owned goal daily runtime limit reached" };
  }
  return { allowed: true };
}

export function canBotModifyGoal(params: {
  action: "replace" | "pause" | "resume" | "complete" | "clear";
  goal: GoalOwnershipView;
  ownerRequested?: boolean;
}): { allowed: true } | { allowed: false; reason: string } {
  if (params.goal.origin !== "bot" && !params.ownerRequested) {
    return {
      allowed: false,
      reason: "the bot cannot change an owner goal without an owner request",
    };
  }
  return { allowed: true };
}
