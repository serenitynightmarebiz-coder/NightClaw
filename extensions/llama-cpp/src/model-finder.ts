import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveLlamaCppDataDir } from "./defaults.js";
import type { LlamaCppHardware } from "./hardware.js";
import {
  recommendLlamaCppModel,
  resolveLlamaCppModelCandidates,
  type LlamaCppFinderOptions,
  type LlamaCppModelRecipe,
} from "./model-catalog.js";

export type LlamaCppModelFingerprintCache = {
  hardwareFingerprint: string;
  catalogFingerprint: string;
  selectedModelId?: string;
  selectedReason?: string;
  unsuitableModelIds: string[];
  updatedAt: number;
};

export type LlamaCppSmokeTestResult =
  | {
      ok: true;
      modelId: string;
      contextSize: number;
      measuredPeakBytes: number;
      tokensPerSec?: number;
    }
  | {
      ok: false;
      modelId: string;
      contextSize: number;
      error: string;
      measuredPeakBytes?: number;
    };

export function computeLlamaCppHardwareFingerprint(
  hardware: LlamaCppHardware,
  backend: "cpu" | "metal" | "cuda",
): string {
  const accelerator =
    hardware.accelerator.kind === "cuda"
      ? hardware.accelerator.devices
          .map((device) => `${device.name}:${Math.round(device.totalMemoryBytes / 1024 ** 3)}`)
          .join(",")
      : hardware.accelerator.kind;
  const value = [
    hardware.platform,
    hardware.arch,
    Math.round(hardware.totalMemoryBytes / 1024 ** 3),
    backend,
    accelerator,
  ].join("|");
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function computeLlamaCppCatalogFingerprint(
  recipes: readonly LlamaCppModelRecipe[],
): string {
  const value = recipes
    .map((recipe) => `${recipe.model.id}:${recipe.artifact.expectedSha256}`)
    .toSorted()
    .join("|");
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function resolveLlamaCppFinderCachePath(options: { dataDir?: string } = {}): string {
  return path.join(options.dataDir ?? resolveLlamaCppDataDir(), "model-finder-cache.json");
}

export function readLlamaCppFinderCache(
  options: { dataDir?: string; fingerprint: string } = { fingerprint: "" },
): LlamaCppModelFingerprintCache | undefined {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(resolveLlamaCppFinderCachePath(options), "utf8"),
    ) as Partial<LlamaCppModelFingerprintCache>;
    if (parsed.hardwareFingerprint !== options.fingerprint) {
      return undefined;
    }
    return {
      hardwareFingerprint: options.fingerprint,
      catalogFingerprint: String(parsed.catalogFingerprint ?? ""),
      ...(typeof parsed.selectedModelId === "string"
        ? { selectedModelId: parsed.selectedModelId }
        : {}),
      ...(typeof parsed.selectedReason === "string"
        ? { selectedReason: parsed.selectedReason }
        : {}),
      unsuitableModelIds: Array.isArray(parsed.unsuitableModelIds)
        ? parsed.unsuitableModelIds.filter((entry): entry is string => typeof entry === "string")
        : [],
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return undefined;
  }
}

export function writeLlamaCppFinderCache(
  cache: LlamaCppModelFingerprintCache,
  options: { dataDir?: string } = {},
): void {
  const file = resolveLlamaCppFinderCachePath(options);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(temp, JSON.stringify(cache), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, file);
}

export function isLlamaCppCacheCurrent(
  cache: LlamaCppModelFingerprintCache,
  fingerprints: { hardwareFingerprint: string; catalogFingerprint: string },
): boolean {
  return (
    cache.hardwareFingerprint === fingerprints.hardwareFingerprint &&
    cache.catalogFingerprint === fingerprints.catalogFingerprint
  );
}

export async function runLlamaCppSmokeTest(params: {
  recipe: LlamaCppModelRecipe;
  contextSize: number;
  memoryBudgetBytes: number;
  loadAndProbe: (context: {
    modelPath: string;
    contextSize: number;
    acceptsAbort: boolean;
  }) => Promise<{ ok: boolean; toolCallOk?: boolean; error?: string; tokensPerSec?: number }>;
  readProcessMemoryBytes: () => Promise<number>;
}): Promise<LlamaCppSmokeTestResult> {
  let peak = 0;
  try {
    const result = await params.loadAndProbe({
      modelPath: params.recipe.artifact.fileName,
      contextSize: params.contextSize,
      acceptsAbort: true,
    });
    const sample = async () => {
      const bytes = await params.readProcessMemoryBytes().catch(() => 0);
      peak = Math.max(peak, bytes);
      return bytes;
    };
    await sample();
    if (!result || !result.ok || result.toolCallOk === false) {
      return {
        ok: false,
        modelId: params.recipe.model.id,
        contextSize: params.contextSize,
        error: result?.error ?? "model load or tool-call smoke test failed",
        measuredPeakBytes: peak,
      };
    }
    if (peak > params.memoryBudgetBytes) {
      return {
        ok: false,
        modelId: params.recipe.model.id,
        contextSize: params.contextSize,
        error: `smoke test used ${Math.round(peak / 1024 ** 2)} MiB, above the ${Math.round(params.memoryBudgetBytes / 1024 ** 2)} MiB budget`,
        measuredPeakBytes: peak,
      };
    }
    return {
      ok: true,
      modelId: params.recipe.model.id,
      contextSize: params.contextSize,
      measuredPeakBytes: peak,
      ...(result.tokensPerSec !== undefined ? { tokensPerSec: result.tokensPerSec } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      modelId: params.recipe.model.id,
      contextSize: params.contextSize,
      error: error instanceof Error ? error.message : String(error),
      measuredPeakBytes: peak,
    };
  }
}

export async function selectVerifiedLlamaCppModel(params: {
  hardware: LlamaCppHardware;
  backend: "cpu" | "metal" | "cuda";
  options?: LlamaCppFinderOptions;
  recipes: readonly LlamaCppModelRecipe[];
  dataDir?: string;
  contextSize?: number;
  now?: number;
  loadAndProbe: Parameters<typeof runLlamaCppSmokeTest>[0]["loadAndProbe"];
  readProcessMemoryBytes: () => Promise<number>;
  memoryBudgetBytes?: number;
}): Promise<
  | { ok: true; recipe: LlamaCppModelRecipe; reason: string; cache: LlamaCppModelFingerprintCache }
  | { ok: false; reason: string; rejected: Array<{ id: string; reason: string }> }
> {
  const now = params.now ?? Date.now();
  const hardwareFingerprint = computeLlamaCppHardwareFingerprint(params.hardware, params.backend);
  const catalogFingerprint = computeLlamaCppCatalogFingerprint(params.recipes);
  const existing = readLlamaCppFinderCache({ dataDir: params.dataDir, fingerprint: hardwareFingerprint });
  const cache: LlamaCppModelFingerprintCache =
    existing && isLlamaCppCacheCurrent(existing, { hardwareFingerprint, catalogFingerprint })
      ? existing
      : {
          hardwareFingerprint,
          catalogFingerprint,
          unsuitableModelIds: [],
          updatedAt: now,
        };
  const rejected: Array<{ id: string; reason: string }> = [];
  const { recipes, memoryBudgetBytes } = resolveLlamaCppModelCandidates(
    params.hardware,
    params.backend,
    params.options ?? {},
  );
  const budget = params.memoryBudgetBytes ?? memoryBudgetBytes;
  const contextSize = params.contextSize ?? 8192;
  for (const recipe of recipes) {
    if (cache.unsuitableModelIds.includes(recipe.model.id)) {
      rejected.push({ id: recipe.model.id, reason: "marked unsuitable for this hardware" });
      continue;
    }
    const smoke = await runLlamaCppSmokeTest({
      recipe,
      contextSize,
      memoryBudgetBytes: budget,
      loadAndProbe: params.loadAndProbe,
      readProcessMemoryBytes: params.readProcessMemoryBytes,
    });
    if (!smoke.ok) {
      cache.unsuitableModelIds = [...new Set([...cache.unsuitableModelIds, recipe.model.id])];
      rejected.push({ id: recipe.model.id, reason: smoke.error });
      writeLlamaCppFinderCache({ ...cache, updatedAt: now }, { dataDir: params.dataDir });
      continue;
    }
    const recommendation = recommendLlamaCppModel(
      params.hardware,
      params.backend,
      {},
      params.options ?? {},
    );
    const next: LlamaCppModelFingerprintCache = {
      ...cache,
      selectedModelId: recipe.model.id,
      selectedReason:
        recommendation.kind === "recommended" && recommendation.recipe.model.id === recipe.model.id
          ? recommendation.reason
          : `${recipe.model.name} passed the load and tool-call smoke test on this hardware.`,
      updatedAt: now,
    };
    writeLlamaCppFinderCache(next, { dataDir: params.dataDir });
    return { ok: true, recipe, reason: next.selectedReason ?? "", cache: next };
  }
  return {
    ok: false,
    reason:
      recipes.length === 0
        ? "no catalog model fits this hardware"
        : "every fitting model failed the load or memory smoke test",
    rejected,
  };
}

const LOW_MEMORY_HOST_CEILING = 4.5 * 1024 ** 3;

export function shouldLoadLlamaCppModelOnDemand(hardware: LlamaCppHardware): boolean {
  return hardware.totalMemoryBytes <= LOW_MEMORY_HOST_CEILING;
}

export function shouldUnloadIdleLlamaCppModel(params: {
  hardware: LlamaCppHardware;
  lastUsedAt: number;
  now: number;
  idleTimeoutMs?: number;
}): boolean {
  if (!shouldLoadLlamaCppModelOnDemand(params.hardware)) {
    return false;
  }
  const timeout = params.idleTimeoutMs ?? 10 * 60_000;
  return params.now - params.lastUsedAt >= timeout;
}
