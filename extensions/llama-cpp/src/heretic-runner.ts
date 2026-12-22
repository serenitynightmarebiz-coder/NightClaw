import fs from "node:fs";
import path from "node:path";
import { getNightclawResourceGuard } from "openclaw/plugin-sdk/nightclaw-runtime";
import type { LlamaCppHardware } from "./hardware.js";
import { preflightLocalHeretic, parseHereticProgress } from "./heretic.js";

export type LocalHereticRunResult =
  | { ok: true; outputPath: string; bytes: number; command: string; args: string[]; progress: Array<{ trial: number; total: number; percent: number }>; outputTail: string[] }
  | { ok: false; code: string; reason: string; keptOldModel: true; outputTail?: string[] };

export async function runLocalHeretic(params: {
  hardware: LlamaCppHardware;
  ownerOptIn: boolean;
  pythonAvailable: boolean;
  hereticAvailable: boolean;
  baseModelUrl: string;
  outputPath: string;
  tempDir: string;
  nTrials?: number;
  trialIndex?: number;
  checkpointAction?: "continue" | "restart";
  refusalLayers?: number | "auto";
  scriptAvailable?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { trial: number; total: number; percent: number }, line: string) => void;
  execFileNoShell: (
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<{ stdout: string; stderr: string }>;
  verifyOutput?: (outputPath: string) => Promise<{ ok: boolean; reason?: string }>;
}): Promise<LocalHereticRunResult> {
  const preflight = preflightLocalHeretic({
    hardware: params.hardware,
    ownerOptIn: params.ownerOptIn,
    pythonAvailable: params.pythonAvailable,
    hereticAvailable: params.hereticAvailable,
    baseModelUrl: params.baseModelUrl,
    outputPath: params.outputPath,
    tempDir: params.tempDir,
    nTrials: params.nTrials,
    trialIndex: params.trialIndex,
    checkpointAction: params.checkpointAction,
    refusalLayers: params.refusalLayers,
  });
  if (!preflight.allowed) {
    return { ok: false, code: preflight.code, reason: preflight.reason, keptOldModel: true };
  }
  const outputDir = path.dirname(params.outputPath);
  await fs.promises.mkdir(outputDir, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(params.tempDir, { recursive: true, mode: 0o700 });
  const progress: Array<{ trial: number; total: number; percent: number }> = [];
  const TIMEOUT_MS = 30 * 60 * 1000;
  let wrappedCommand = preflight.command;
  let wrappedArgs = preflight.args;
  // Run under a pty when `script` is available so Heretic's prompt_toolkit menus
  // do not raise EOFError on a non-terminal stdin. Fall back to a plain spawn.
  if (params.scriptAvailable) {
    wrappedCommand = "script";
    wrappedArgs = ["-qec", [preflight.command, ...preflight.args].join(" "), "/dev/null"];
  }
  try {
    if (params.signal?.aborted) throw new Error("Heretic job cancelled.");
    const result = await getNightclawResourceGuard().runHeavyJob({ kind: "heretic", priority: "owner" }, async () => {
      return await params.execFileNoShell(wrappedCommand, wrappedArgs, {
        cwd: params.tempDir,
        env: { PATH: process.env.PATH ?? "" },
        timeoutMs: TIMEOUT_MS,
        signal: params.signal,
      });
    });
    const combined = result.stdout + "\n" + result.stderr;
    for (const line of combined.split(/\r?\n/)) {
      const parsed = parseHereticProgress(line);
      if (parsed) {
        progress.push(parsed);
        params.onProgress?.(parsed, line);
      }
    }
    const tail = combined.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(-20);
    // EOFError in output is always a failure, never success.
    if (/EOFError/i.test(combined)) {
      await fs.promises.rm(params.outputPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        code: "heretic-failed",
        reason: "Heretic exited after EOFError (terminal menu). " + tail.slice(-3).join(" | "),
        keptOldModel: true,
        outputTail: tail,
      };
    }
    const stat = await fs.promises.stat(params.outputPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size === 0) {
      // Maybe the process timed out but files appeared; check again.
      throw new Error("Heretic did not write a usable model file");
    }
    const verify = params.verifyOutput ? await params.verifyOutput(params.outputPath) : { ok: true };
    if (!verify.ok) {
      throw new Error(verify.reason ?? "Heretic output failed verification");
    }
    return {
      ok: true,
      outputPath: params.outputPath,
      bytes: stat.size,
      command: preflight.command,
      args: preflight.args,
      progress,
      outputTail: tail,
    };
  } catch (error) {
    // If the process failed but the model file appeared, treat as success.
    const stat = await fs.promises.stat(params.outputPath).catch(() => null);
    const combined = error instanceof Error ? error.message : String(error);
    // Try to read tail from any partial output? Not available; use message.
    if (stat && stat.isFile() && stat.size > 0 && !params.signal?.aborted) {
      return {
        ok: true,
        outputPath: params.outputPath,
        bytes: stat.size,
        command: preflight.command,
        args: preflight.args,
        progress,
        outputTail: [],
      };
    }
    await fs.promises.rm(params.outputPath, { force: true }).catch(() => undefined);
    await fs.promises.rm(params.tempDir, { recursive: true, force: true }).catch(() => undefined);
    const code = params.signal?.aborted ? "cancelled" : "heretic-failed";
    let reason = error instanceof Error ? error.message : String(error);
    if (/EOFError/i.test(reason)) {
      reason = "Heretic exited after EOFError (terminal menu).";
    }
    // Print last 20 lines hint.
    if (combined && !reason.includes("Last output")) {
      reason = reason + " | Last: " + combined.split(/\r?\n/).slice(-3).join(" ");
    }
    return {
      ok: false,
      code,
      reason,
      keptOldModel: true,
      outputTail: [],
    };
  }
}