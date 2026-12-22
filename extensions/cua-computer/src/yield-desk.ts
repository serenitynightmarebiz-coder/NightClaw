import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_OWNER_ACTIVE_THRESHOLD_MS = 2_000;
export const YIELD_DESK_PROBE_INTERVAL_MS = 250;

export type YieldDeskCheckpoint = {
  intendedAction: string;
  target?: string;
  completedState?: string;
  nextStep?: string;
  pendingApproval?: boolean;
  writtenAt: number;
};

export type YieldDeskState = {
  enabled: boolean;
  manualYield: boolean;
  ownerPresent: boolean;
  activeAction?: string;
  checkpoint?: YieldDeskCheckpoint;
  updatedAt: number;
};

export function defaultYieldDeskState(now = Date.now()): YieldDeskState {
  return { enabled: true, manualYield: false, ownerPresent: false, updatedAt: now };
}

export function resolveYieldDeskStatePath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NIGHTCLAW_YIELD_DESK_FILE?.trim();
  if (override) {
    return path.resolve(override);
  }
  const stateDir = env.OPENCLAW_STATE_DIR?.trim() || path.join(os.homedir(), ".openclaw");
  return path.join(stateDir, "nightclaw-yield-desk.json");
}

function normalizeState(value: unknown, now: number): YieldDeskState {
  const base = defaultYieldDeskState(now);
  if (!value || typeof value !== "object") {
    return base;
  }
  const raw = value as Partial<YieldDeskState>;
  const checkpoint =
    raw.checkpoint && typeof raw.checkpoint === "object" && typeof raw.checkpoint.intendedAction === "string"
      ? {
          intendedAction: raw.checkpoint.intendedAction,
          ...(typeof raw.checkpoint.target === "string" ? { target: raw.checkpoint.target } : {}),
          ...(typeof raw.checkpoint.completedState === "string"
            ? { completedState: raw.checkpoint.completedState }
            : {}),
          ...(typeof raw.checkpoint.nextStep === "string" ? { nextStep: raw.checkpoint.nextStep } : {}),
          ...(typeof raw.checkpoint.pendingApproval === "boolean"
            ? { pendingApproval: raw.checkpoint.pendingApproval }
            : {}),
          writtenAt: Number.isFinite(raw.checkpoint.writtenAt) ? raw.checkpoint.writtenAt : now,
        }
      : undefined;
  return {
    enabled: raw.enabled !== false,
    manualYield: raw.manualYield === true,
    ownerPresent: raw.ownerPresent === true,
    ...(typeof raw.activeAction === "string" ? { activeAction: raw.activeAction } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    updatedAt: Number.isFinite(raw.updatedAt) ? (raw.updatedAt as number) : now,
  };
}

export function readYieldDeskState(options: {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
} = {}): YieldDeskState {
  const filePath = options.filePath ?? resolveYieldDeskStatePath(options.env);
  const now = options.now ?? Date.now();
  try {
    return normalizeState(JSON.parse(fs.readFileSync(filePath, "utf8")), now);
  } catch {
    return defaultYieldDeskState(now);
  }
}

export function writeYieldDeskState(
  state: YieldDeskState,
  options: { filePath?: string; env?: NodeJS.ProcessEnv } = {},
): YieldDeskState {
  const filePath = options.filePath ?? resolveYieldDeskStatePath(options.env);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(temp, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, filePath);
  return state;
}

export function buildYieldCheckpoint(input: {
  intendedAction: string;
  target?: string;
  completedState?: string;
  nextStep?: string;
  pendingApproval?: boolean;
  now?: number;
}): YieldDeskCheckpoint {
  return {
    intendedAction: input.intendedAction.slice(0, 500),
    ...(input.target !== undefined ? { target: input.target.slice(0, 500) } : {}),
    ...(input.completedState !== undefined ? { completedState: input.completedState.slice(0, 500) } : {}),
    ...(input.nextStep !== undefined ? { nextStep: input.nextStep.slice(0, 500) } : {}),
    ...(input.pendingApproval !== undefined ? { pendingApproval: input.pendingApproval } : {}),
    writtenAt: input.now ?? Date.now(),
  };
}

export function requestManualYield(checkpoint?: Partial<YieldDeskCheckpoint>, options: {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
} = {}): YieldDeskState {
  const now = options.now ?? Date.now();
  const current = readYieldDeskState(options);
  return writeYieldDeskState(
    {
      ...current,
      manualYield: true,
      ownerPresent: true,
      updatedAt: now,
      ...(checkpoint
        ? {
            checkpoint: buildYieldCheckpoint({
              intendedAction: checkpoint.intendedAction ?? current.activeAction ?? "manual yield",
              ...(checkpoint.target !== undefined ? { target: checkpoint.target } : {}),
              ...(checkpoint.completedState !== undefined
                ? { completedState: checkpoint.completedState }
                : {}),
              ...(checkpoint.nextStep !== undefined ? { nextStep: checkpoint.nextStep } : {}),
              ...(checkpoint.pendingApproval !== undefined
                ? { pendingApproval: checkpoint.pendingApproval }
                : {}),
              now,
            }),
          }
        : current.checkpoint
          ? { checkpoint: current.checkpoint }
          : {}),
    },
    options,
  );
}

export function requestResume(options: {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
} = {}): YieldDeskState {
  const current = readYieldDeskState(options);
  return writeYieldDeskState(
    { ...current, manualYield: false, ownerPresent: false, updatedAt: options.now ?? Date.now() },
    options,
  );
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<{ stdout: string } | undefined>;

const defaultRunner: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    try {
      execFile(
        command,
        [...args],
        { timeout: 1_500, windowsHide: true, maxBuffer: 256 * 1024 },
        (error, stdout) => resolve(error ? undefined : { stdout: String(stdout ?? "") }),
      );
    } catch {
      resolve(undefined);
    }
  });

export function parsePhysicalInputIdleMs(
  platform: NodeJS.Platform,
  output: string | undefined,
): number | undefined {
  if (output === undefined) {
    return undefined;
  }
  if (platform === "darwin") {
    const match = /"HIDIdleTime"\s*=\s*(\d+)/u.exec(output);
    if (!match) {
      return undefined;
    }
    return Math.round(Number(match[1]) / 1_000_000);
  }
  const value = Number(output.trim());
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export async function probePhysicalInputIdleMs(options: {
  platform?: NodeJS.Platform;
  run?: CommandRunner;
} = {}): Promise<number | undefined> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultRunner;
  if (platform === "linux") {
    const result = await run("xprintidle", []);
    return parsePhysicalInputIdleMs("linux", result?.stdout);
  }
  if (platform === "darwin") {
    const result = await run("ioreg", ["-c", "IOHIDSystem", "-d", "4"]);
    return parsePhysicalInputIdleMs("darwin", result?.stdout);
  }
  if (platform === "win32") {
    const result = await run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class IdleProbe { [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO lii); }'; $l = New-Object IdleProbe+LASTINPUTINFO; $l.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($l); [void][IdleProbe]::GetLastInputInfo([ref]$l); [Environment]::TickCount - $l.dwTime",
    ]);
    return parsePhysicalInputIdleMs("win32", result?.stdout);
  }
  return undefined;
}

export type PhysicalInputProbe = () => Promise<number | undefined> | number | undefined;

export async function isOwnerPhysicallyActive(params: {
  probe?: PhysicalInputProbe;
  thresholdMs?: number;
} = {}): Promise<boolean> {
  const probe = params.probe ?? (() => probePhysicalInputIdleMs());
  const threshold = Math.max(1, params.thresholdMs ?? DEFAULT_OWNER_ACTIVE_THRESHOLD_MS);
  let idleMs: number | undefined;
  try {
    idleMs = await probe();
  } catch {
    idleMs = undefined;
  }
  return idleMs !== undefined && idleMs < threshold;
}

export type YieldMonitorResult =
  | { yielded: false }
  | { yielded: true; reason: "manual" | "physical-input" };

export function createYieldMonitor(params: {
  probe?: PhysicalInputProbe;
  thresholdMs?: number;
  intervalMs?: number;
  onYield: () => void;
  now?: () => number;
}): { stop: () => void; result: () => YieldMonitorResult } {
  const threshold = Math.max(1, params.thresholdMs ?? DEFAULT_OWNER_ACTIVE_THRESHOLD_MS);
  const intervalMs = Math.max(10, params.intervalMs ?? YIELD_DESK_PROBE_INTERVAL_MS);
  let stopped = false;
  let result: YieldMonitorResult = { yielded: false };
  let probing = false;
  let baselineActive: boolean | undefined;
  const tick = async () => {
    if (stopped || probing) {
      return;
    }
    probing = true;
    try {
      const active = await isOwnerPhysicallyActive({
        ...(params.probe ? { probe: params.probe } : {}),
        thresholdMs: threshold,
      });
      if (baselineActive === undefined) {
        baselineActive = active;
        return;
      }
      if (active && !baselineActive && !stopped) {
        stopped = true;
        result = { yielded: true, reason: "physical-input" };
        params.onYield();
      } else if (!active) {
        baselineActive = false;
      }
    } finally {
      probing = false;
    }
  };
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    result: () => result,
  };
}

export function assertYieldDeskReady(state: YieldDeskState, action: string): void {
  if (!state.enabled) {
    return;
  }
  if (state.manualYield) {
    throw new Error(
      `COMPUTER_BLOCKED: desk yielded by the owner before ${action}; wait for the owner to press Resume`,
    );
  }
  if (state.ownerPresent) {
    throw new Error(
      `COMPUTER_BLOCKED: desk yielded while the owner was active before ${action}; wait for the owner to become idle`,
    );
  }
}
