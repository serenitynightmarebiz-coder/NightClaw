import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type NightclawCheckpointStatus = "active" | "paused" | "blocked" | "done";

export type NightclawCheckpointVerificationCheck = {
  name: string;
  status: "passed" | "failed" | "not-run";
  detail?: string;
};

export type NightclawCheckpointInFlight = {
  actionId: string;
  description: string;
  startedAt: number;
  state: "pending" | "uncertain";
};

export type NightclawCheckpoint = {
  version: 1;
  checkpointId: string;
  sessionKey?: string;
  objective: string;
  status: NightclawCheckpointStatus;
  completedWork: string[];
  nextAction: { description: string; actionId?: string } | null;
  blockers: string[];
  filesChanged: string[];
  verification: {
    checks: NightclawCheckpointVerificationCheck[];
    verifiedAt?: number;
  };
  inFlight?: NightclawCheckpointInFlight;
  createdAt: number;
  updatedAt: number;
};

export type NightclawCheckpointInput = {
  checkpointId?: string;
  sessionKey?: string;
  objective: string;
  status?: NightclawCheckpointStatus;
  completedWork?: readonly string[];
  nextAction?: { description: string; actionId?: string } | null;
  blockers?: readonly string[];
  filesChanged?: readonly string[];
  verification?: {
    checks?: readonly NightclawCheckpointVerificationCheck[];
    verifiedAt?: number;
  };
  inFlight?: NightclawCheckpointInFlight;
  now?: number;
};

export type NightclawResumeVerification = {
  stateOk: boolean;
  detail?: string;
  inFlightOutcome?: "completed" | "not-started" | "failed" | "unknown";
  completedWork?: readonly string[];
  filesChanged?: readonly string[];
  verification?: readonly NightclawCheckpointVerificationCheck[];
};

export type NightclawResumeResult = {
  canResume: boolean;
  checkpoint: NightclawCheckpoint;
  reason?: string;
};

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function cleanStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(cleanString).filter((entry): entry is string => entry !== undefined)
    : [];
}

export function createNightclawCheckpoint(input: NightclawCheckpointInput): NightclawCheckpoint {
  const objective = cleanString(input.objective);
  if (!objective) {
    throw new Error("nightclaw checkpoint: objective is required");
  }
  const now = input.now ?? Date.now();
  const checks = (input.verification?.checks ?? [])
    .map((check) => ({
      name: cleanString(check.name) ?? "",
      status: check.status,
      ...(cleanString(check.detail) ? { detail: cleanString(check.detail) } : {}),
    }))
    .filter((check) => check.name.length > 0);
  const nextAction = input.nextAction
    ? {
        description: cleanString(input.nextAction.description) ?? "",
        ...(cleanString(input.nextAction.actionId) ? { actionId: cleanString(input.nextAction.actionId) } : {}),
      }
    : null;
  if (nextAction && !nextAction.description) {
    throw new Error("nightclaw checkpoint: nextAction.description is required");
  }
  const inFlight = input.inFlight
    ? {
        actionId: cleanString(input.inFlight.actionId) ?? "",
        description: cleanString(input.inFlight.description) ?? "",
        startedAt: input.inFlight.startedAt,
        state: input.inFlight.state,
      }
    : undefined;
  if (inFlight && (!inFlight.actionId || !inFlight.description)) {
    throw new Error("nightclaw checkpoint: inFlight action needs an actionId and description");
  }
  return {
    version: 1,
    checkpointId: cleanString(input.checkpointId) ?? `chk-${crypto.randomBytes(6).toString("hex")}`,
    ...(cleanString(input.sessionKey) ? { sessionKey: cleanString(input.sessionKey) } : {}),
    objective,
    status: input.status ?? "active",
    completedWork: cleanStrings(input.completedWork),
    nextAction,
    blockers: cleanStrings(input.blockers),
    filesChanged: cleanStrings(input.filesChanged),
    verification: {
      checks,
      ...(input.verification?.verifiedAt !== undefined ? { verifiedAt: input.verification.verifiedAt } : {}),
    },
    ...(inFlight ? { inFlight } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function validateNightclawCheckpoint(input: unknown): NightclawCheckpoint {
  if (!input || typeof input !== "object") {
    throw new Error("nightclaw checkpoint: expected an object");
  }
  const record = input as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error("nightclaw checkpoint: unsupported version");
  }
  const objective = cleanString(record.objective);
  if (!objective) {
    throw new Error("nightclaw checkpoint: objective is required");
  }
  const status = record.status;
  if (status !== "active" && status !== "paused" && status !== "blocked" && status !== "done") {
    throw new Error("nightclaw checkpoint: invalid status");
  }
  const nextActionRaw = record.nextAction;
  let nextAction: NightclawCheckpoint["nextAction"] = null;
  if (nextActionRaw !== null && nextActionRaw !== undefined) {
    if (typeof nextActionRaw !== "object") {
      throw new Error("nightclaw checkpoint: invalid nextAction");
    }
    const nextRecord = nextActionRaw as Record<string, unknown>;
    const description = cleanString(nextRecord.description);
    if (!description) {
      throw new Error("nightclaw checkpoint: nextAction.description is required");
    }
    nextAction = {
      description,
      ...(cleanString(nextRecord.actionId) ? { actionId: cleanString(nextRecord.actionId) } : {}),
    };
  }
  const verificationRaw =
    record.verification && typeof record.verification === "object"
      ? (record.verification as Record<string, unknown>)
      : {};
  const checksRaw = Array.isArray(verificationRaw.checks) ? verificationRaw.checks : [];
  const checks: NightclawCheckpointVerificationCheck[] = [];
  for (const entry of checksRaw) {
    if (!entry || typeof entry !== "object") {
      throw new Error("nightclaw checkpoint: invalid verification check");
    }
    const check = entry as Record<string, unknown>;
    const name = cleanString(check.name);
    if (!name || (check.status !== "passed" && check.status !== "failed" && check.status !== "not-run")) {
      throw new Error("nightclaw checkpoint: invalid verification check");
    }
    checks.push({
      name,
      status: check.status,
      ...(cleanString(check.detail) ? { detail: cleanString(check.detail) } : {}),
    });
  }
  const inFlightRaw = record.inFlight;
  let inFlight: NightclawCheckpointInFlight | undefined;
  if (inFlightRaw !== undefined) {
    if (!inFlightRaw || typeof inFlightRaw !== "object") {
      throw new Error("nightclaw checkpoint: invalid inFlight action");
    }
    const flight = inFlightRaw as Record<string, unknown>;
    const actionId = cleanString(flight.actionId);
    const description = cleanString(flight.description);
    if (
      !actionId ||
      !description ||
      typeof flight.startedAt !== "number" ||
      (flight.state !== "pending" && flight.state !== "uncertain")
    ) {
      throw new Error("nightclaw checkpoint: invalid inFlight action");
    }
    inFlight = { actionId, description, startedAt: flight.startedAt, state: flight.state };
  }
  const checkpointId = cleanString(record.checkpointId);
  if (!checkpointId) {
    throw new Error("nightclaw checkpoint: checkpointId is required");
  }
  const createdAt = typeof record.createdAt === "number" ? record.createdAt : 0;
  const updatedAt = typeof record.updatedAt === "number" ? record.updatedAt : createdAt;
  return {
    version: 1,
    checkpointId,
    ...(cleanString(record.sessionKey) ? { sessionKey: cleanString(record.sessionKey) } : {}),
    objective,
    status,
    completedWork: cleanStrings(record.completedWork),
    nextAction,
    blockers: cleanStrings(record.blockers),
    filesChanged: cleanStrings(record.filesChanged),
    verification: {
      checks,
      ...(typeof verificationRaw.verifiedAt === "number" ? { verifiedAt: verificationRaw.verifiedAt } : {}),
    },
    ...(inFlight ? { inFlight } : {}),
    createdAt,
    updatedAt,
  };
}

export async function writeNightclawCheckpoint(
  filePath: string,
  checkpoint: NightclawCheckpoint,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(checkpoint, null, 2)}\n`, { mode: 0o600 });
}

export async function readNightclawCheckpoint(filePath: string): Promise<NightclawCheckpoint | undefined> {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return validateNightclawCheckpoint(JSON.parse(text) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export async function resolveNightclawResume(input: {
  checkpoint: NightclawCheckpoint;
  verify: (
    checkpoint: NightclawCheckpoint,
  ) => Promise<NightclawResumeVerification> | NightclawResumeVerification;
  now?: number;
}): Promise<NightclawResumeResult> {
  const checkpoint = validateNightclawCheckpoint(input.checkpoint);
  const now = input.now ?? Date.now();
  const next: NightclawCheckpoint = {
    ...checkpoint,
    completedWork: [...checkpoint.completedWork],
    blockers: [...checkpoint.blockers],
    filesChanged: [...checkpoint.filesChanged],
    verification: {
      ...checkpoint.verification,
      checks: [...checkpoint.verification.checks],
    },
    updatedAt: now,
  };
  const refuse = (reason: string, extra?: { blocker?: boolean }): NightclawResumeResult => {
    if (extra?.blocker) {
      next.status = "blocked";
      next.blockers = uniqueStrings([...next.blockers, reason]);
    }
    return { canResume: false, checkpoint: next, reason };
  };
  if (checkpoint.status === "done") {
    return refuse("checkpoint is done");
  }
  let verification: NightclawResumeVerification;
  try {
    verification = await input.verify(checkpoint);
  } catch (error) {
    return refuse(
      `state verification failed: ${error instanceof Error ? error.message : String(error)}`,
      { blocker: true },
    );
  }
  if (verification.verification) {
    next.verification.checks = verification.verification.map((check) => ({
      name: check.name,
      status: check.status,
      ...(check.detail ? { detail: check.detail } : {}),
    }));
  }
  next.verification.verifiedAt = now;
  if (verification.completedWork) {
    next.completedWork = uniqueStrings([...next.completedWork, ...verification.completedWork]);
  }
  if (verification.filesChanged) {
    next.filesChanged = uniqueStrings([...next.filesChanged, ...verification.filesChanged]);
  }
  if (checkpoint.inFlight && (checkpoint.inFlight.state === "pending" || checkpoint.inFlight.state === "uncertain")) {
    if (verification.inFlightOutcome === "completed") {
      next.completedWork = uniqueStrings([
        ...next.completedWork,
        `${checkpoint.inFlight.description} (${checkpoint.inFlight.actionId})`,
      ]);
      delete next.inFlight;
    } else if (verification.inFlightOutcome === "not-started") {
      delete next.inFlight;
    } else if (verification.inFlightOutcome === "failed") {
      return refuse(`in-flight action failed: ${checkpoint.inFlight.description}`, { blocker: true });
    } else {
      return refuse(
        `uncertain in-flight action requires verification before replay: ${checkpoint.inFlight.description}`,
        { blocker: true },
      );
    }
  }
  if (!verification.stateOk) {
    return refuse(
      `state verification failed${verification.detail ? `: ${verification.detail}` : ""}`,
      { blocker: true },
    );
  }
  const failedCheck = next.verification.checks.find((check) => check.status === "failed");
  if (failedCheck) {
    return refuse(`verification check failed: ${failedCheck.name}`, { blocker: true });
  }
  if (next.blockers.length > 0) {
    return refuse(`checkpoint has unresolved blockers: ${next.blockers.join("; ")}`);
  }
  if (!next.nextAction) {
    return refuse("checkpoint has no next action");
  }
  next.status = "active";
  return { canResume: true, checkpoint: next };
}
