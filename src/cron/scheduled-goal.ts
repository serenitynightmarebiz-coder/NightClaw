export const SCHEDULED_GOAL_MARKER_PREFIX = "[nightclaw-scheduled-goal ";

export type ScheduledGoalSpec = {
  goalId: string;
  endsAt?: number;
  tokenBudget?: number;
  runtimeBudgetMs?: number;
};

export type ScheduledGoalJobParams = {
  sessionKey: string;
  goalId: string;
  objective?: string;
  intervalMs?: number;
  cronExpr?: string;
  tz?: string;
  endsAt?: number;
  tokenBudget?: number;
  runtimeBudgetMs?: number;
  timeoutSeconds?: number;
  idleOnly?: boolean;
  name?: string;
};

export type ScheduledGoalOwnerReview = {
  pausedAt: number;
  reason: string;
  blocker?: string;
  stateHash?: string;
};

export type ScheduledGoalRunState = {
  activeRunId?: string;
  consecutiveNoProgress: number;
  totalRuntimeMs: number;
  lastBlocker?: string;
  lastStateHash?: string;
  ownerReview?: ScheduledGoalOwnerReview;
};

export type ScheduledGoalGateInput = {
  now: number;
  jobEnabled: boolean;
  spec: ScheduledGoalSpec;
  goal?: { id: string; status: string; tokensUsed: number; tokenBudget?: number; origin?: "owner" | "bot" };
  session: { idle: boolean };
  grant: { valid: boolean; reason?: string };
  state: ScheduledGoalRunState;
  limits?: {
    dailyTokenLimit?: number;
    dailyRuntimeLimitMs?: number;
    usedTodayTokens?: number;
    usedTodayRuntimeMs?: number;
  };
  current?: { blocker?: string; stateHash?: string };
};

export type ScheduledGoalDecision =
  | { action: "run"; continuation: "goal"; goalId: string; reason: string }
  | { action: "skip"; reason: string }
  | { action: "disable"; reason: string };

export const MAX_CONSECUTIVE_NO_PROGRESS_RUNS = 3;

export function createScheduledGoalRunState(): ScheduledGoalRunState {
  return { consecutiveNoProgress: 0, totalRuntimeMs: 0 };
}

function scheduledGoalMessage(spec: ScheduledGoalSpec, objective?: string): string {
  const marker = `${SCHEDULED_GOAL_MARKER_PREFIX}${JSON.stringify(spec)}]`;
  return [
    "Continue the active goal: read its state, do one bounded step, checkpoint, stop when blocked or done.",
    objective ? `Goal: ${objective}` : undefined,
    marker,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

export function buildScheduledGoalJobParams(
  params: ScheduledGoalJobParams,
): Record<string, unknown> {
  const sessionKey = params.sessionKey.trim();
  if (!sessionKey) {
    throw new Error("sessionKey required");
  }
  const goalId = params.goalId.trim();
  if (!goalId) {
    throw new Error("goalId required");
  }
  const hasEvery = params.intervalMs !== undefined;
  const hasCron = params.cronExpr !== undefined;
  if (hasEvery === hasCron) {
    throw new Error("set exactly one of intervalMs or cronExpr");
  }
  if (hasEvery && (!Number.isFinite(params.intervalMs) || (params.intervalMs ?? 0) <= 0)) {
    throw new Error("intervalMs must be positive");
  }
  const spec: ScheduledGoalSpec = {
    goalId,
    ...(params.endsAt !== undefined ? { endsAt: params.endsAt } : {}),
    ...(params.tokenBudget !== undefined ? { tokenBudget: params.tokenBudget } : {}),
    ...(params.runtimeBudgetMs !== undefined
      ? { runtimeBudgetMs: params.runtimeBudgetMs }
      : {}),
  };
  const schedule = hasEvery
    ? { kind: "every", everyMs: Math.floor(params.intervalMs as number) }
    : { kind: "cron", expr: params.cronExpr as string, ...(params.tz ? { tz: params.tz } : {}) };
  return {
    name: params.name ?? `Scheduled goal ${goalId}`,
    schedule,
    sessionTarget: `session:${sessionKey}`,
    wakeMode: "now",
    idleOnly: params.idleOnly ?? true,
    payload: {
      kind: "agentTurn",
      message: scheduledGoalMessage(spec, params.objective),
      ...(params.timeoutSeconds !== undefined ? { timeoutSeconds: params.timeoutSeconds } : {}),
    },
  };
}

export function parseScheduledGoalMessage(message: string): ScheduledGoalSpec | undefined {
  const start = message.lastIndexOf(SCHEDULED_GOAL_MARKER_PREFIX);
  if (start < 0) {
    return undefined;
  }
  const rest = message.slice(start + SCHEDULED_GOAL_MARKER_PREFIX.length);
  const end = rest.indexOf("]");
  if (end < 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(rest.slice(0, end));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("goalId" in parsed) ||
      typeof (parsed as { goalId?: unknown }).goalId !== "string" ||
      !(parsed as { goalId: string }).goalId.trim()
    ) {
      return undefined;
    }
    return parsed as ScheduledGoalSpec;
  } catch {
    return undefined;
  }
}

export function resolveScheduledGoalMessage(message: string): ScheduledGoalSpec | undefined {
  return parseScheduledGoalMessage(message);
}

export function evaluateScheduledGoalRun(input: ScheduledGoalGateInput): ScheduledGoalDecision {
  const { now, spec, goal, session, grant, state, limits } = input;
  if (!input.jobEnabled) {
    return { action: "skip", reason: "schedule is disabled" };
  }
  if (spec.endsAt !== undefined && now >= spec.endsAt) {
    return { action: "disable", reason: "schedule reached its end time" };
  }
  if (!grant.valid) {
    return {
      action: "disable",
      reason: `access revoked${grant.reason ? `: ${grant.reason}` : ""}`,
    };
  }
  if (!goal || goal.id !== spec.goalId) {
    return { action: "disable", reason: "goal no longer exists" };
  }
  if (goal.status === "complete") {
    return { action: "disable", reason: "goal is complete" };
  }
  if (goal.status === "blocked") {
    return { action: "disable", reason: "goal is blocked" };
  }
  if (goal.status !== "active") {
    return { action: "skip", reason: `goal is ${goal.status}` };
  }
  if (state.activeRunId) {
    return { action: "skip", reason: "a scheduled goal run is already active" };
  }
  if (!session.idle) {
    return { action: "skip", reason: "owning session is busy" };
  }
  if (spec.tokenBudget !== undefined && goal.tokensUsed >= spec.tokenBudget) {
    return { action: "skip", reason: "goal token budget reached" };
  }
  if (spec.runtimeBudgetMs !== undefined && state.totalRuntimeMs >= spec.runtimeBudgetMs) {
    return { action: "disable", reason: "goal runtime budget reached" };
  }
  if (
    goal.origin === "bot" &&
    limits &&
    ((limits.dailyTokenLimit !== undefined &&
      (limits.usedTodayTokens ?? 0) >= limits.dailyTokenLimit) ||
      (limits.dailyRuntimeLimitMs !== undefined &&
        (limits.usedTodayRuntimeMs ?? 0) >= limits.dailyRuntimeLimitMs))
  ) {
    return { action: "skip", reason: "bot-owned goal daily limit reached" };
  }
  if (state.ownerReview) {
    if (!canResumeAfterOwnerReview(state, input.current)) {
      return {
        action: "disable",
        reason: ownerReviewDisableReason(state),
      };
    }
  } else if (state.consecutiveNoProgress >= MAX_CONSECUTIVE_NO_PROGRESS_RUNS) {
    return {
      action: "disable",
      reason: ownerReviewDisableReason(state),
    };
  }
  return {
    action: "run",
    continuation: "goal",
    goalId: goal.id,
    reason: "goal is active and the owning session is idle",
  };
}

export function ownerReviewReason(state: Pick<ScheduledGoalRunState, "consecutiveNoProgress" | "lastBlocker">): string {
  const blocker = state.lastBlocker ? ` Last blocker: ${state.lastBlocker}` : "";
  return `owner-review: paused after ${Math.max(MAX_CONSECUTIVE_NO_PROGRESS_RUNS, state.consecutiveNoProgress)} scheduled runs with no progress; the owner must review the Workboard card and change the blocker before resume.${blocker}`;
}

function ownerReviewDisableReason(state: ScheduledGoalRunState): string {
  if (state.ownerReview) {
    return `owner-review pending: ${state.ownerReview.reason}. Owner resume is allowed only after the blocker changes.`;
  }
  return ownerReviewReason(state);
}

export function canResumeAfterOwnerReview(
  state: ScheduledGoalRunState,
  current?: { blocker?: string; stateHash?: string },
): boolean {
  const review = state.ownerReview;
  if (!review) {
    return true;
  }
  if (!current) {
    return false;
  }
  if (review.blocker !== undefined || current.blocker !== undefined) {
    return current.blocker !== review.blocker;
  }
  if (review.stateHash !== undefined || current.stateHash !== undefined) {
    return current.stateHash !== review.stateHash;
  }
  return false;
}

export function applyOwnerResumeForScheduledGoal(params: {
  state: ScheduledGoalRunState;
  current?: { blocker?: string; stateHash?: string };
  now?: number;
}): { resumed: boolean; state: ScheduledGoalRunState; reason?: string } {
  if (!params.state.ownerReview) {
    return { resumed: true, state: params.state };
  }
  if (!canResumeAfterOwnerReview(params.state, params.current)) {
    return {
      resumed: false,
      state: params.state,
      reason: "owner resume denied: the blocker has not changed since the schedule paused",
    };
  }
  const { ownerReview: _ignored, ...rest } = params.state;
  return {
    resumed: true,
    state: {
      ...rest,
      consecutiveNoProgress: 0,
      ...(params.current?.blocker !== undefined ? { lastBlocker: params.current.blocker } : {}),
      ...(params.current?.stateHash !== undefined ? { lastStateHash: params.current.stateHash } : {}),
    },
  };
}

export function recordScheduledGoalOutcome(params: {
  state: ScheduledGoalRunState;
  outcome: { blocker?: string; stateHash?: string; changed: boolean; runtimeMs?: number };
  now?: number;
}): ScheduledGoalRunState {
  const { state, outcome } = params;
  const sameBlocker =
    outcome.blocker !== undefined && outcome.blocker === state.lastBlocker;
  const sameHash =
    outcome.stateHash !== undefined && outcome.stateHash === state.lastStateHash;
  const noProgress = !outcome.changed || sameBlocker || sameHash;
  const consecutiveNoProgress = noProgress ? state.consecutiveNoProgress + 1 : 0;
  const nextLastBlocker = outcome.blocker !== undefined ? outcome.blocker : state.lastBlocker;
  const nextLastStateHash = outcome.stateHash !== undefined ? outcome.stateHash : state.lastStateHash;
  const next: ScheduledGoalRunState = {
    ...state,
    activeRunId: undefined,
    consecutiveNoProgress,
    totalRuntimeMs: state.totalRuntimeMs + Math.max(0, outcome.runtimeMs ?? 0),
    ...(nextLastBlocker !== undefined ? { lastBlocker: nextLastBlocker } : {}),
    ...(nextLastStateHash !== undefined ? { lastStateHash: nextLastStateHash } : {}),
  };
  if (!noProgress) {
    delete next.ownerReview;
    return next;
  }
  if (consecutiveNoProgress >= MAX_CONSECUTIVE_NO_PROGRESS_RUNS) {
    next.ownerReview = {
      pausedAt: params.now ?? Date.now(),
      reason: ownerReviewReason({ consecutiveNoProgress, ...(nextLastBlocker ? { lastBlocker: nextLastBlocker } : {}) }),
      ...(nextLastBlocker !== undefined ? { blocker: nextLastBlocker } : {}),
      ...(nextLastStateHash !== undefined ? { stateHash: nextLastStateHash } : {}),
    };
  }
  return next;
}
