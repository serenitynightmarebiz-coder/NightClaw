import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { detectLlamaCppHardware } from "./hardware.js";
import { runLocalHeretic } from "./heretic-runner.js";

const execFileAsync = promisify(execFile);

export type AbliterationJobStatus = {
  id: string;
  state: "running" | "done" | "failed" | "cancelled";
  model: string;
  outputDir: string;
  nTrials?: number;
  progress: Array<{ trial: number; total: number; percent: number }>;
  currentPercent: number;
  outputTail: string[];
  outputPath?: string;
  bytes?: number;
  error?: string;
  startedAt: number;
  finishedAt?: number;
};

type Job = {
  id: string;
  status: AbliterationJobStatus;
  controller: AbortController;
};

let currentJob: Job | null = null;

function makeId(): string {
  return `abl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function isOnPath(name: string): Promise<boolean> {
  try {
    await execFileAsync(process.platform === "win32" ? "where" : "which", [name]);
    return true;
  } catch {
    return false;
  }
}

export async function startAbliterationJob(params: {
  model: string;
  outputDir: string;
  nTrials?: number;
  trialIndex?: number;
  checkpointAction?: "continue" | "restart";
  refusalLayers?: number | "auto";
}): Promise<{ ok: boolean; job?: AbliterationJobStatus; error?: string }> {
  if (currentJob && currentJob.status.state === "running") {
    return { ok: false, error: "An abliteration job is already running." };
  }
  const pythonAvailable = await isOnPath("python3");
  const hereticAvailable = await isOnPath("heretic");
  const scriptAvailable = await isOnPath("script");
  const hardware = await detectLlamaCppHardware({ cacheDir: os.tmpdir() });
  const controller = new AbortController();
  const id = makeId();
  const status: AbliterationJobStatus = {
    id,
    state: "running",
    model: params.model,
    outputDir: params.outputDir,
    nTrials: params.nTrials,
    progress: [],
    currentPercent: 0,
    outputTail: [],
    startedAt: Date.now(),
  };
  const job: Job = { id, status, controller };
  currentJob = job;

  const outputPath = path.join(params.outputDir, "model");
  const tempDir = path.join(os.tmpdir(), "heretic-" + id);
  void runLocalHeretic({
    hardware,
    ownerOptIn: true,
    pythonAvailable,
    hereticAvailable,
    baseModelUrl: params.model,
    outputPath,
    tempDir,
    nTrials: params.nTrials,
    trialIndex: params.trialIndex,
    checkpointAction: params.checkpointAction,
    refusalLayers: params.refusalLayers,
    scriptAvailable,
    signal: controller.signal,
    onProgress: (p) => {
      status.progress.push(p);
      status.currentPercent = p.percent;
    },
    execFileNoShell: async (command, args, options) => {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        signal: options.signal,
        maxBuffer: 1024 * 1024 * 50,
      });
      return { stdout: stdout ?? "", stderr: stderr ?? "" };
    },
  }).then((result) => {
    status.finishedAt = Date.now();
    if (result.ok) {
      status.state = "done";
      status.outputPath = result.outputPath;
      status.bytes = result.bytes;
      status.outputTail = result.outputTail ?? [];
    } else if (result.code === "cancelled") {
      status.state = "cancelled";
      status.error = result.reason;
    } else {
      status.state = "failed";
      status.error = result.reason;
      status.outputTail = result.outputTail ?? [];
    }
  });

  return { ok: true, job: status };
}

export function getAbliterationStatus(): AbliterationJobStatus | null {
  return currentJob?.status ?? null;
}

export function cancelAbliterationJob(): { ok: boolean; error?: string } {
  if (!currentJob || currentJob.status.state !== "running") {
    return { ok: false, error: "No running abliteration job." };
  }
  currentJob.controller.abort();
  return { ok: true };
}
