export type NightclawOwnedProcess = {
  pid: number;
  name: string;
  commandLine: string;
  ownedByNightclaw: boolean;
  orphaned: boolean;
};

export type PlannedFileCleanup = {
  path: string;
  reason: "stale-temp" | "oversized-log";
  sizeBytes?: number;
};

export type SelfHygieneInput = {
  processes: readonly NightclawOwnedProcess[];
  tempFiles: readonly { path: string; ageMs: number; ownedByNightclaw: boolean }[];
  logs: readonly { path: string; sizeBytes: number }[];
  now?: number;
  ownerEnabledCleanup: boolean;
  maxLogBytes?: number;
  staleTempAgeMs?: number;
};

export type SelfHygienePlan = {
  warnings: string[];
  orphanProcessesToStop: number[];
  filesToRemove: PlannedFileCleanup[];
  logsToRotate: string[];
  ownerApprovalRequired: boolean;
};

const PROTECTED_PATH_PATTERN = /(?:\.openclaw|\/state\/|\/sessions?\/|\/goals?\/|workboard|backups?|secrets?|\.env)/iu;

export function isNightclawIdentifiedProcess(process: NightclawOwnedProcess): boolean {
  if (process.ownedByNightclaw) {
    return true;
  }
  const text = `${process.name} ${process.commandLine}`.toLowerCase();
  return /nightclaw|\.openclaw|openclaw/.test(text);
}

export function planSelfHygiene(input: SelfHygieneInput): SelfHygienePlan {
  const maxLogBytes = input.maxLogBytes ?? 10 * 1024 * 1024;
  const staleTempAgeMs = input.staleTempAgeMs ?? 24 * 60 * 60 * 1000;
  const warnings: string[] = [];
  const ownerApprovalRequired = !input.ownerEnabledCleanup;
  const orphanProcessesToStop: number[] = [];
  const filesToRemove: PlannedFileCleanup[] = [];
  const logsToRotate: string[] = [];

  for (const process of input.processes) {
    if (!process.orphaned) {
      continue;
    }
    if (!isNightclawIdentifiedProcess(process)) {
      warnings.push(
        `kept unrelated orphan process ${process.pid} (${process.name}); cleanup never kills processes NightClaw cannot identify`,
      );
      continue;
    }
    if (input.ownerEnabledCleanup) {
      orphanProcessesToStop.push(process.pid);
    } else {
      warnings.push(`orphan NightClaw process ${process.pid} (${process.name}) needs owner approval to stop`);
    }
  }

  for (const file of input.tempFiles) {
    if (file.ageMs < staleTempAgeMs || !file.ownedByNightclaw) {
      continue;
    }
    if (PROTECTED_PATH_PATTERN.test(file.path)) {
      continue;
    }
    if (input.ownerEnabledCleanup) {
      filesToRemove.push({ path: file.path, reason: "stale-temp" });
    } else {
      warnings.push(`stale temp file ${file.path} needs owner approval to remove`);
    }
  }

  for (const log of input.logs) {
    if (log.sizeBytes <= maxLogBytes) {
      continue;
    }
    if (PROTECTED_PATH_PATTERN.test(log.path)) {
      continue;
    }
    if (input.ownerEnabledCleanup) {
      logsToRotate.push(log.path);
      filesToRemove.push({ path: log.path, reason: "oversized-log", sizeBytes: log.sizeBytes });
    } else {
      warnings.push(`oversized log ${log.path} needs owner approval to rotate`);
    }
  }

  return { warnings, orphanProcessesToStop, filesToRemove, logsToRotate, ownerApprovalRequired };
}

export async function applySelfHygiene(
  plan: SelfHygienePlan,
  ops: {
    stopProcess?: (pid: number) => Promise<void>;
    removeFile?: (path: string) => Promise<void>;
    rotateLog?: (path: string) => Promise<void>;
  },
): Promise<{ stoppedProcesses: number[]; removedFiles: string[]; rotatedLogs: string[]; errors: string[] }> {
  const stoppedProcesses: number[] = [];
  const removedFiles: string[] = [];
  const rotatedLogs: string[] = [];
  const errors: string[] = [];
  for (const pid of plan.orphanProcessesToStop) {
    if (!ops.stopProcess) {
      break;
    }
    try {
      await ops.stopProcess(pid);
      stoppedProcesses.push(pid);
    } catch (error) {
      errors.push(`stop ${pid}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const file of plan.filesToRemove) {
    try {
      if (file.reason === "oversized-log") {
        if (!ops.rotateLog) {
          continue;
        }
        await ops.rotateLog(file.path);
        rotatedLogs.push(file.path);
      } else {
        if (!ops.removeFile) {
          continue;
        }
        await ops.removeFile(file.path);
      }
      removedFiles.push(file.path);
    } catch (error) {
      errors.push(`cleanup ${file.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { stoppedProcesses, removedFiles, rotatedLogs, errors };
}
