import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { resolveLlamaCppDataDir } from "../../extensions/llama-cpp/src/defaults.js";
import type { HealthFinding } from "../flows/health-checks.js";

function manifestPath(cwd?: string): string {
  return path.join(cwd ?? process.cwd(), "nightclaw.manifest.json");
}

function readJsonFile<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function hasLlamaServerBinary(dataDir: string): boolean {
  return (
    fs.existsSync(path.join(dataDir, "llama-server")) ||
    fs.existsSync(path.join(dataDir, "llama-server.exe"))
  );
}

export async function collectNightclawDoctorFindings(params: {
  cfg: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  now?: number;
}): Promise<HealthFinding[]> {
  const env = params.env ?? process.env;
  const findings: HealthFinding[] = [];
  const checkId = "core/doctor/nightclaw";

  const manifest = readJsonFile<{ keepExtensions?: string[] }>(manifestPath(params.cwd));
  for (const pluginId of manifest?.keepExtensions ?? []) {
    if (!fs.existsSync(path.join(params.cwd ?? process.cwd(), "extensions", pluginId))) {
      findings.push({
        checkId,
        severity: "warning",
        source: "nightclaw",
        message: `Retained plugin is missing: ${pluginId}.`,
        target: pluginId,
        fixHint: "Restore the retained plugin or update nightclaw.manifest.json.",
      });
    }
  }

  const plugins = (params.cfg.plugins as { entries?: Record<string, { enabled?: boolean }> } | undefined)?.entries;
  if (plugins?.["llama-cpp"]?.enabled !== false) {
    const dataDir = resolveLlamaCppDataDir();
    if (!hasLlamaServerBinary(dataDir)) {
      findings.push({
        checkId,
        severity: "warning",
        source: "nightclaw",
        message: "Local model runtime is missing: llama-server was not found.",
        target: "llama-cpp",
        fixHint: "Run the llama-cpp setup or install a local model runtime.",
      });
    }
    const cachePath = path.join(dataDir, "model-finder-cache.json");
    const cache = readJsonFile<{ selectedModelId?: string; unsuitableModelIds?: string[] }>(cachePath);
    if (cache && !cache.selectedModelId) {
      findings.push({
        checkId,
        severity: "warning",
        source: "nightclaw",
        message: "No local model passed the fit and smoke test.",
        target: "model-finder-cache.json",
        fixHint: "Run the NightClaw model finder or choose a smaller model.",
      });
    }
  }

  const stateDir = resolveStateDir(env);
  const cronJobsPath = path.join(stateDir, "cron", "jobs.json");
  const cronJobs = readJsonFile<{ jobs?: Array<{ enabled?: boolean; payload?: { message?: string } }> }>(
    cronJobsPath,
  );
  for (const job of cronJobs?.jobs ?? []) {
    if (job.enabled === false && job.payload?.message?.includes("[nightclaw-scheduled-goal ")) {
      findings.push({
        checkId,
        severity: "warning",
        source: "nightclaw",
        message: "A scheduled goal cannot start because its cron job is disabled.",
        target: cronJobsPath,
        fixHint: "Re-enable the schedule or clear the completed or blocked goal.",
      });
    }
  }

  if (process.platform === "linux") {
    try {
      const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
      const totalKb = Number(/^MemTotal:\s+(\d+)\s+kB$/mu.exec(meminfo)?.[1] ?? 0);
      const swapKb = Number(/^SwapTotal:\s+(\d+)\s+kB$/mu.exec(meminfo)?.[1] ?? 0);
      const totalBytes = totalKb * 1024;
      const swapBytes = swapKb * 1024;
      if (totalBytes > 0 && totalBytes <= 4.5 * 1024 ** 3 && swapBytes < 2 * 1024 ** 3) {
        findings.push({
          checkId,
          severity: "warning",
          source: "nightclaw",
          message: "Low-memory host has less than 2 GB of swap; NightClaw should use a smaller model budget.",
          target: "/proc/meminfo",
          fixHint: "Enable swap or zram, or choose a model with a lower peak memory budget.",
        });
      }
    } catch {
      // Ignore hosts without /proc/meminfo.
    }
  }

  return findings;
}
