import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/state-dir.js";
import {
  createScheduledGoalRunState,
  type ScheduledGoalRunState,
} from "./scheduled-goal.js";

const STATE_FILE_NAME = "nightclaw-scheduled-goal-state.json";

export type ScheduledGoalStateStore = {
  jobs: Record<string, ScheduledGoalRunState>;
};

export function resolveScheduledGoalStateFilePath(
  options: { stateDir?: string; env?: NodeJS.ProcessEnv } = {},
): string {
  const stateDir = options.stateDir ?? resolveStateDir(options.env ?? process.env);
  return path.join(stateDir, STATE_FILE_NAME);
}

function readStore(filePath: string): ScheduledGoalStateStore {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ScheduledGoalStateStore>;
    if (parsed && typeof parsed === "object" && parsed.jobs && typeof parsed.jobs === "object") {
      return { jobs: parsed.jobs as Record<string, ScheduledGoalRunState> };
    }
  } catch {
    // Missing or corrupt state starts empty; a new run re-creates the entry.
  }
  return { jobs: {} };
}

function writeStore(filePath: string, store: ScheduledGoalStateStore): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(temp, JSON.stringify(store), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, filePath);
}

export function readScheduledGoalJobState(
  jobId: string,
  options: { filePath?: string } = {},
): ScheduledGoalRunState {
  const filePath = options.filePath ?? resolveScheduledGoalStateFilePath();
  const stored = readStore(filePath).jobs[jobId];
  if (!stored) {
    return createScheduledGoalRunState();
  }
  return {
    ...createScheduledGoalRunState(),
    ...stored,
    consecutiveNoProgress: Number.isFinite(stored.consecutiveNoProgress)
      ? stored.consecutiveNoProgress
      : 0,
    totalRuntimeMs: Number.isFinite(stored.totalRuntimeMs) ? stored.totalRuntimeMs : 0,
  };
}

export function writeScheduledGoalJobState(
  jobId: string,
  value: ScheduledGoalRunState,
  options: { filePath?: string } = {},
): void {
  const filePath = options.filePath ?? resolveScheduledGoalStateFilePath();
  const store = readStore(filePath);
  store.jobs[jobId] = value;
  writeStore(filePath, store);
}

export function clearScheduledGoalJobState(
  jobId: string,
  options: { filePath?: string } = {},
): void {
  const filePath = options.filePath ?? resolveScheduledGoalStateFilePath();
  const store = readStore(filePath);
  if (!(jobId in store.jobs)) {
    return;
  }
  delete store.jobs[jobId];
  writeStore(filePath, store);
}
