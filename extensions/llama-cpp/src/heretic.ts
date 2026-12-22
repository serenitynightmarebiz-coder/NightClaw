import type { LlamaCppHardware } from "./hardware.js";
import { LLAMA_CPP_MODEL_RECIPES } from "./model-catalog.js";

const GIB = 1024 ** 3;
const LOW_MEMORY_CEILING = 4.5 * GIB;
const HERETIC_MIN_AVAILABLE_MEMORY = 6 * GIB;
const DEFAULT_MODEL_SIZE_BYTES = 4 * GIB;

export type HereticPreflightResult =
  | { allowed: true; command: string; args: string[] }
  | { allowed: false; code: string; reason: string };

export type HereticProgress = {
  trial: number;
  total: number;
  percent: number;
};

export function parseHereticProgress(line: string): HereticProgress | null {
  const match = line.match(/Running trial\s+(\d+)\s+of\s+(\d+)/i);
  if (!match) return null;
  const trial = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(trial) || !Number.isFinite(total) || total <= 0) return null;
  return { trial, total, percent: Math.round((trial / total) * 100) };
}

export function checkHereticAvailable(hereticAvailable: boolean): { ok: boolean; reason?: string } {
  if (!hereticAvailable) {
    return { ok: false, reason: "Heretic is not installed. Install heretic-llm (pip install heretic-llm) and ensure 'heretic' is on PATH." };
  }
  return { ok: true };
}

function estimateModelBytes(baseModelUrl: string): number {
  const recipe = LLAMA_CPP_MODEL_RECIPES.find((r) => r.artifact.url === baseModelUrl);
  return recipe?.sizeBytes ?? DEFAULT_MODEL_SIZE_BYTES;
}

export function preflightLocalHeretic(params: {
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
}): HereticPreflightResult {
  if (!params.ownerOptIn) {
    return { allowed: false, code: "owner-opt-in-required", reason: "Local Heretic needs explicit owner opt-in." };
  }
  if (params.hardware.totalMemoryBytes <= LOW_MEMORY_CEILING) {
    return { allowed: false, code: "low-memory-host", reason: "Local Heretic never runs on a 4 GB machine. Use the ready-made uncensored GGUF entry instead." };
  }
  if (params.hardware.availableMemoryBytes < HERETIC_MIN_AVAILABLE_MEMORY) {
    return { allowed: false, code: "insufficient-memory", reason: "Local Heretic needs at least 6 GiB available memory after headroom for the base model." };
  }
  const freeDisk = Math.min(
    params.hardware.availableDiskBytes ?? 0,
    params.hardware.availableRuntimeDiskBytes ?? params.hardware.availableDiskBytes ?? 0,
  );
  const modelBytes = estimateModelBytes(params.baseModelUrl);
  const requiredDisk = modelBytes * 3;
  if (freeDisk < requiredDisk) {
    return {
      allowed: false,
      code: "insufficient-disk",
      reason: `Local Heretic needs about ${Math.round(requiredDisk / (1024 ** 3))} GiB free disk (3x model size) for weights plus export; only ${Math.round(freeDisk / (1024 ** 3))} GiB available.`,
    };
  }
  if (!params.pythonAvailable) {
    return { allowed: false, code: "python-missing", reason: "Local Heretic needs Python 3 in an isolated tool folder." };
  }
  const avail = checkHereticAvailable(params.hereticAvailable);
  if (!avail.ok) {
    return { allowed: false, code: "heretic-missing", reason: avail.reason ?? "Heretic missing." };
  }
  const allowedUrls = new Set(LLAMA_CPP_MODEL_RECIPES.map((recipe) => recipe.artifact.url));
  if (!allowedUrls.has(params.baseModelUrl)) {
    return { allowed: false, code: "uncatalogued-download", reason: "Local Heretic may download only pinned catalog artifacts." };
  }
  if (
    !params.outputPath.trim() ||
    !params.tempDir.trim() ||
    params.outputPath.includes("\0") ||
    params.tempDir.includes("\0")
  ) {
    return { allowed: false, code: "invalid-paths", reason: "Local Heretic needs an output path and an isolated temporary directory." };
  }
  // Flags passed to heretic 2.1.0:
  // --model: base model id/path
  // --save-directory: where the decensored model is written
  // --n-trials: number of abliteration trials
  // --checkpoint-action: continue/restart when a study checkpoint exists
  // --trial-index: which trial to use for the saved model
  // --model-action save: write the model instead of prompting
  const command = "heretic";
  const args = ["--model", params.baseModelUrl, "--save-directory", params.outputPath];
  if (typeof params.nTrials === "number" && params.nTrials > 0) {
    args.push("--n-trials", String(params.nTrials));
  }
  const checkpointAction = params.checkpointAction ?? "continue";
  args.push("--checkpoint-action", checkpointAction);
  if (typeof params.trialIndex === "number") {
    args.push("--trial-index", String(params.trialIndex));
  }
  args.push("--model-action", "save");
  // Heretic auto-determines refusal directions; refusalLayers is recorded for callers.
  void params.refusalLayers;
  return { allowed: true, command, args };
}

export function buildHereticCommand(params: {
  model: string;
  saveDirectory: string;
  nTrials?: number;
  trialIndex?: number;
  checkpointAction?: "continue" | "restart";
  hereticBin?: string;
}): { command: string; args: string[] } {
  const command = params.hereticBin ?? "heretic";
  const args = ["--model", params.model, "--save-directory", params.saveDirectory];
  if (typeof params.nTrials === "number" && params.nTrials > 0) {
    args.push("--n-trials", String(params.nTrials));
  }
  args.push("--checkpoint-action", params.checkpointAction ?? "continue");
  if (typeof params.trialIndex === "number") {
    args.push("--trial-index", String(params.trialIndex));
  }
  args.push("--model-action", "save");
  return { command, args };
}