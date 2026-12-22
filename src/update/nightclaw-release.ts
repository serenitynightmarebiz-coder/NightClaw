import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export class NightclawProtectedPathError extends Error {
  override name = "NightclawProtectedPathError";
  readonly paths: string[];
  constructor(paths: string[]) {
    super(
      `Protected safety paths need owner approval before the bot can change or ship them: ${paths.join(", ")}`,
    );
    this.paths = paths;
  }
}

const PROTECTED_PATTERNS = [
  /^src\/gateway\/auth(?:\.|\/)/u,
  /^src\/gateway\/server-tailscale/u,
  /^src\/gateway\/pairing/u,
  /^src\/gateway\/credentials/u,
  /^src\/gateway\/http-auth-plugin-cookie/u,
  /^src\/infra\/nightclaw-remote/u,
  /^src\/infra\/tailscale/u,
  /^src\/agents\/tool-policy/u,
  /^src\/agents\/exec-approvals/u,
  /^src\/gateway\/exec-approvals/u,
  /^src\/sandbox\//u,
  /^src\/update\/nightclaw-release/u,
  /^scripts\/nightclaw-/u,
  /^nightclaw\.manifest\.json$/u,
  /^src\/secrets\//u,
  /^src\/config\/redact/u,
  /^src\/security\//u,
  /^src\/audit\//u,
];

export function checkNightclawChangePaths(paths: readonly string[]): {
  allowed: boolean;
  protectedPaths: string[];
  invalidPaths: string[];
} {
  const protectedPaths: string[] = [];
  const invalidPaths: string[] = [];
  for (const raw of paths) {
    const normalized = raw.replaceAll("\\", "/").replace(/^\.\//u, "");
    if (
      !normalized ||
      path.isAbsolute(raw) ||
      /^[A-Za-z]:\//u.test(normalized) ||
      normalized.split("/").includes("..")
    ) {
      invalidPaths.push(raw);
      continue;
    }
    if (PROTECTED_PATTERNS.some((pattern) => pattern.test(normalized))) {
      protectedPaths.push(normalized);
    }
  }
  return {
    allowed: invalidPaths.length === 0 && protectedPaths.length === 0,
    protectedPaths,
    invalidPaths,
  };
}

export function assertNightclawChangeAllowed(
  paths: readonly string[],
  options: { ownerApproved?: boolean } = {},
): void {
  const result = checkNightclawChangePaths(paths);
  if (result.invalidPaths.length > 0) {
    throw new Error(`Invalid change paths: ${result.invalidPaths.join(", ")}`);
  }
  if (result.protectedPaths.length > 0 && !options.ownerApproved) {
    throw new NightclawProtectedPathError(result.protectedPaths);
  }
}

export type NightclawReleaseRecord = {
  id: string;
  dir: string;
  createdAt: number;
};

const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function assertReleaseId(releaseId: string): void {
  if (!RELEASE_ID_PATTERN.test(releaseId) || releaseId.includes("..")) {
    throw new Error("Invalid release id");
  }
}

function releasesRoot(installRoot: string): string {
  return path.join(installRoot, "releases");
}

function currentLink(installRoot: string): string {
  return path.join(installRoot, "current");
}

function releaseStatePath(installRoot: string): string {
  return path.join(installRoot, ".nightclaw-release.json");
}

function bootPendingPath(installRoot: string): string {
  return path.join(installRoot, ".nightclaw-boot-pending.json");
}

type ReleaseState = { current?: string; previous?: string; updatedAt: number };
type BootPending = {
  releaseId: string;
  previousReleaseId?: string;
  startedAt: number;
  healthyAfterMs: number;
};

async function readJsonFile<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temp, file);
}

export async function readNightclawCurrentRelease(installRoot: string): Promise<string | undefined> {
  try {
    const target = await fs.readlink(currentLink(installRoot));
    return path.basename(target);
  } catch {
    return (await readJsonFile<ReleaseState>(releaseStatePath(installRoot)))?.current;
  }
}

export async function stageNightclawRelease(params: {
  installRoot: string;
  buildDir: string;
  releaseId: string;
  now?: number;
}): Promise<NightclawReleaseRecord> {
  assertReleaseId(params.releaseId);
  const releaseDir = path.join(releasesRoot(params.installRoot), params.releaseId);
  const stageDir = `${releaseDir}.staging-${crypto.randomBytes(4).toString("hex")}`;
  const existing = await fs
    .stat(releaseDir)
    .then(() => true)
    .catch(() => false);
  if (existing) {
    throw new Error(`Release already exists: ${params.releaseId}`);
  }
  await fs.mkdir(stageDir, { recursive: true });
  try {
    await fs.cp(params.buildDir, stageDir, { recursive: true });
    await writeJsonAtomic(path.join(stageDir, "nightclaw-release.json"), {
      id: params.releaseId,
      createdAt: params.now ?? Date.now(),
    });
    await fs.rename(stageDir, releaseDir);
  } catch (error) {
    await fs.rm(stageDir, { recursive: true, force: true });
    throw error;
  }
  return { id: params.releaseId, dir: releaseDir, createdAt: params.now ?? Date.now() };
}

export async function atomicSwitchCurrent(installRoot: string, releaseId: string): Promise<void> {
  assertReleaseId(releaseId);
  const releaseDir = path.join(releasesRoot(installRoot), releaseId);
  await fs.stat(releaseDir);
  const link = currentLink(installRoot);
  try {
    const stat = await fs.lstat(link);
    if (!stat.isSymbolicLink()) {
      throw new Error("current is not a managed release link; refusing to overwrite the live install");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("refusing to overwrite")) {
      throw error;
    }
  }
  const temp = `${link}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  await fs.symlink(path.join("releases", releaseId), temp);
  await fs.rename(temp, link);
}

export async function snapshotNightclawState(params: {
  installRoot: string;
  releaseId: string;
  sources: readonly string[];
  now?: number;
}): Promise<{ dir: string; copied: string[] }> {
  const stamp = params.now ?? Date.now();
  const dir = path.join(params.installRoot, "backups", `${stamp}-before-${params.releaseId}`);
  await fs.mkdir(dir, { recursive: true });
  const copied: string[] = [];
  for (const [index, source] of params.sources.entries()) {
    try {
      await fs.stat(source);
    } catch {
      continue;
    }
    const name = `${index}-${path.basename(source)}`;
    await fs.cp(source, path.join(dir, name), { recursive: true });
    copied.push(name);
  }
  return { dir, copied };
}

export async function runNightclawReleaseHealthCheck(params: {
  releaseDir: string;
  port: number;
  stateDir: string;
  healthCheck: (context: {
    releaseDir: string;
    port: number;
    stateDir: string;
    signal: AbortSignal;
  }) => Promise<{ ok: boolean; error?: string }>;
  timeoutMs?: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65_535) {
    throw new Error("health check port must be between 1 and 65535");
  }
  const controller = new AbortController();
  const timeoutMs = params.timeoutMs ?? 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      params.healthCheck({
        releaseDir: params.releaseDir,
        port: params.port,
        stateDir: params.stateDir,
        signal: controller.signal,
      }),
      new Promise<{ ok: false; error: string }>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ ok: false, error: `health check timed out after ${timeoutMs}ms` });
        }, timeoutMs);
      }),
    ]);
    return result.ok ? { ok: true } : { ok: false, error: result.error ?? "health check failed" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export type NightclawSupervisor = {
  restart: (releaseId: string) => Promise<void>;
};

export type NightclawReleaseReport = {
  oldReleaseId?: string;
  newReleaseId: string;
  checks: string[];
  startupDurationMs?: number;
  rollback?: { attempted: boolean; restoredReleaseId?: string; result: "not-needed" | "rolled-back" | "failed" };
};

export async function publishNightclawRelease(params: {
  installRoot: string;
  buildDir: string;
  releaseId: string;
  livePort: number;
  healthPort?: number;
  healthCheck: (context: {
    releaseDir: string;
    port: number;
    stateDir: string;
    signal: AbortSignal;
  }) => Promise<{ ok: boolean; error?: string }>;
  supervisor: NightclawSupervisor;
  snapshotSources?: readonly string[];
  now?: number;
  timeoutMs?: number;
}): Promise<
  | {
      ok: true;
      releaseId: string;
      previousReleaseId?: string;
      healthPort: number;
      backupDir?: string;
      report: NightclawReleaseReport;
    }
  | {
      ok: false;
      stage: "health" | "startup";
      error: string;
      releaseId: string;
      rolledBack: boolean;
      backupDir?: string;
      report: NightclawReleaseReport;
    }
> {
  const checks: string[] = [];
  const now = params.now ?? Date.now();
  const release = await stageNightclawRelease({
    installRoot: params.installRoot,
    buildDir: params.buildDir,
    releaseId: params.releaseId,
    now,
  });
  const healthPort =
    params.healthPort ?? (params.livePort >= 65_535 ? 1 : params.livePort + 1);
  if (healthPort === params.livePort) {
    throw new Error("health check port must differ from the live Gateway port");
  }
  const health = await runNightclawReleaseHealthCheck({
    releaseDir: release.dir,
    port: healthPort,
    stateDir: path.join(params.installRoot, ".nightclaw-health", params.releaseId),
    healthCheck: params.healthCheck,
    timeoutMs: params.timeoutMs,
  });
  checks.push(`isolated-health:${health.ok ? "passed" : "failed"}`);
  if (!health.ok) {
    await fs.rm(release.dir, { recursive: true, force: true });
    return {
      ok: false,
      stage: "health",
      error: health.error,
      releaseId: params.releaseId,
      rolledBack: false,
      report: {
        newReleaseId: params.releaseId,
        checks,
        rollback: { attempted: false, result: "not-needed" },
      },
    };
  }
  const backup = params.snapshotSources
    ? await snapshotNightclawState({
        installRoot: params.installRoot,
        releaseId: params.releaseId,
        sources: params.snapshotSources,
        now,
      })
    : undefined;
  if (backup) {
    checks.push(`pre-update-snapshot:${backup.copied.length}-files`);
  }
  const previousReleaseId = await readNightclawCurrentRelease(params.installRoot);
  await atomicSwitchCurrent(params.installRoot, params.releaseId);
  checks.push("atomic-current-switch");
  await writeJsonAtomic(releaseStatePath(params.installRoot), {
    current: params.releaseId,
    previous: previousReleaseId,
    updatedAt: now,
  } satisfies ReleaseState);
  await writeJsonAtomic(bootPendingPath(params.installRoot), {
    releaseId: params.releaseId,
    previousReleaseId,
    startedAt: now,
    healthyAfterMs: 60_000,
  } satisfies BootPending);
  checks.push("boot-pending-written");

  const startupStartedAt = Date.now();
  try {
    await params.supervisor.restart(params.releaseId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let rolledBack = false;
    if (previousReleaseId) {
      await atomicSwitchCurrent(params.installRoot, previousReleaseId);
      await writeJsonAtomic(releaseStatePath(params.installRoot), {
        current: previousReleaseId,
        previous: params.releaseId,
        updatedAt: Date.now(),
      } satisfies ReleaseState);
      await fs.rm(bootPendingPath(params.installRoot), { force: true });
      await params.supervisor.restart(previousReleaseId).catch(() => undefined);
      rolledBack = true;
    }
    checks.push(rolledBack ? `startup-rollback:${previousReleaseId}` : "startup-rollback:failed");
    return {
      ok: false,
      stage: "startup",
      error: message,
      releaseId: params.releaseId,
      rolledBack,
      ...(backup ? { backupDir: backup.dir } : {}),
      report: {
        ...(previousReleaseId ? { oldReleaseId: previousReleaseId } : {}),
        newReleaseId: params.releaseId,
        checks,
        startupDurationMs: Math.max(0, Date.now() - startupStartedAt),
        rollback: {
          attempted: true,
          ...(rolledBack && previousReleaseId ? { restoredReleaseId: previousReleaseId } : {}),
          result: rolledBack ? "rolled-back" : "failed",
        },
      },
    };
  }
  return {
    ok: true,
    releaseId: params.releaseId,
    ...(previousReleaseId ? { previousReleaseId } : {}),
    healthPort,
    ...(backup ? { backupDir: backup.dir } : {}),
    report: {
      ...(previousReleaseId ? { oldReleaseId: previousReleaseId } : {}),
      newReleaseId: params.releaseId,
      checks: [...checks, "supervisor-restart"],
      startupDurationMs: Math.max(0, Date.now() - startupStartedAt),
      rollback: { attempted: false, result: "not-needed" },
    },
  };
}

export async function confirmNightclawBootHealthy(params: {
  installRoot: string;
  now?: number;
  healthyForMs?: number;
}): Promise<{ cleared: boolean }> {
  const pending = await readJsonFile<BootPending>(bootPendingPath(params.installRoot));
  if (!pending) {
    return { cleared: false };
  }
  const now = params.now ?? Date.now();
  const required = params.healthyForMs ?? pending.healthyAfterMs ?? 60_000;
  if (now - pending.startedAt < required) {
    return { cleared: false };
  }
  await fs.rm(bootPendingPath(params.installRoot), { force: true });
  return { cleared: true };
}

export async function recoverNightclawBootLoop(params: {
  installRoot: string;
  processExited: boolean;
  supervisor: NightclawSupervisor;
}): Promise<
  | { recovered: true; restoredReleaseId: string }
  | { recovered: false; reason: string }
> {
  if (!params.processExited) {
    return { recovered: false, reason: "process is still running" };
  }
  const pending = await readJsonFile<BootPending>(bootPendingPath(params.installRoot));
  if (!pending) {
    return { recovered: false, reason: "no boot-pending release" };
  }
  if (!pending.previousReleaseId) {
    return { recovered: false, reason: "no previous release to restore" };
  }
  await atomicSwitchCurrent(params.installRoot, pending.previousReleaseId);
  await writeJsonAtomic(releaseStatePath(params.installRoot), {
    current: pending.previousReleaseId,
    previous: pending.releaseId,
    updatedAt: Date.now(),
  } satisfies ReleaseState);
  await fs.rm(bootPendingPath(params.installRoot), { force: true });
  await params.supervisor.restart(pending.previousReleaseId);
  return { recovered: true, restoredReleaseId: pending.previousReleaseId };
}

export async function rollbackNightclawRelease(params: {
  installRoot: string;
  supervisor: NightclawSupervisor;
}): Promise<{ rolledBack: true; activeReleaseId: string } | { rolledBack: false; reason: string }> {
  const pending = await readJsonFile<BootPending>(bootPendingPath(params.installRoot));
  const state = await readJsonFile<ReleaseState>(releaseStatePath(params.installRoot));
  const previous = pending?.previousReleaseId ?? state?.previous;
  if (!previous) {
    return { rolledBack: false, reason: "no previous release to restore" };
  }
  await atomicSwitchCurrent(params.installRoot, previous);
  await writeJsonAtomic(releaseStatePath(params.installRoot), {
    current: previous,
    previous: state?.current,
    updatedAt: Date.now(),
  } satisfies ReleaseState);
  await fs.rm(bootPendingPath(params.installRoot), { force: true });
  await params.supervisor.restart(previous);
  return { rolledBack: true, activeReleaseId: previous };
}
