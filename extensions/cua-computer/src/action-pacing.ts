import fs from "node:fs";
import { execFileSync } from "node:child_process";

export type CuaSessionStateLike = {
  desktopUnlocked?: boolean;
  display?: string;
};

function hasXvfbProcess(): boolean {
  if (process.env.NIGHTCLAW_ALLOW_LOCKED_DISPLAY === "1") {
    return true;
  }
  try {
    for (const entry of fs.readdirSync("/proc")) {
      if (!/^\d+$/u.test(entry)) {
        continue;
      }
      const commandLine = fs
        .readFileSync(`/proc/${entry}/cmdline`, "utf8")
        .replace(/\u0000/gu, " ");
      if (/\bXvfb\b/u.test(commandLine)) {
        return true;
      }
    }
  } catch {
    // Process inspection is unavailable.
  }
  return false;
}

function runLockTool(command: string, args: string[]): string | undefined {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2_000 });
  } catch {
    return undefined;
  }
}

function realDisplayLocked(): boolean | undefined {
  const xset = runLockTool("xset", ["q"]);
  if (xset !== undefined) {
    if (/DPMS is (Disabled|Enabled)/iu.test(xset) && /Monitor is Off/iu.test(xset)) {
      return true;
    }
  }
  const screensaver = runLockTool("xdg-screensaver", ["status"]);
  if (screensaver !== undefined) {
    if (/locked/iu.test(screensaver.trim())) {
      return true;
    }
    if (/running|active/iu.test(screensaver.trim())) {
      return false;
    }
  }
  const sessions = runLockTool("loginctl", ["show-session", "self", "-p", "LockedHint"]);
  if (sessions !== undefined) {
    if (/LockedHint=yes/iu.test(sessions)) {
      return true;
    }
    if (/LockedHint=no/iu.test(sessions)) {
      return false;
    }
  }
  return undefined;
}

export type ActionPacingOptions = {
  enabled?: boolean;
  wordsPerMinute?: number;
  maxMs?: number;
};

export const DEFAULT_READING_WPM = 250;
export const MAX_READING_DWELL_MS = 4_000;
export const VISUAL_CHANGE_DWELL_MS = 250;

export type DisplayLockProbe = {
  lockProbe?: () => boolean | undefined;
  hasXvfb?: () => boolean;
};

export function isDisplayLocked(
  state: CuaSessionStateLike | undefined,
  probe: DisplayLockProbe = {},
): boolean {
  if (state?.desktopUnlocked === false) {
    const lockProbe = probe.lockProbe ?? realDisplayLocked;
    const hasXvfb = probe.hasXvfb ?? hasXvfbProcess;
    const locked = lockProbe();
    if (locked !== undefined) {
      return locked;
    }
    if (hasXvfb()) {
      console.warn("action-pacing: no lock tool available; treating virtual Xvfb display as unlocked");
      return false;
    }
    return true;
  }
  return /lock|sleep|off/i.test(state?.display ?? "");
}

export function assertDisplayUnlocked(
  state: CuaSessionStateLike | undefined,
  probe: DisplayLockProbe = {},
): void {
  if (isDisplayLocked(state, probe)) {
    throw new Error("COMPUTER_BLOCKED: blocked: display locked");
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("COMPUTER_ABORTED: action pacing was stopped");
}

export function computeReadingDwellMs(
  previousText: string | undefined,
  currentText: string | undefined,
  options: ActionPacingOptions = {},
): number {
  if (options.enabled === false) {
    return 0;
  }
  const previous = previousText?.trim() ?? "";
  const current = currentText?.trim() ?? "";
  if (previous === current) {
    return 0;
  }
  const words = current.split(/\s+/u).filter(Boolean).length;
  const wordsPerMinute = Math.max(60, options.wordsPerMinute ?? DEFAULT_READING_WPM);
  const milliseconds = Math.round((words / wordsPerMinute) * 60_000);
  return Math.min(options.maxMs ?? MAX_READING_DWELL_MS, Math.max(0, milliseconds));
}

export type ActionDwellInput = {
  mode?: "auto" | "off" | "explicit";
  explicitMs?: number;
  skip?: boolean;
  previousText?: string;
  currentText?: string;
  previousFrameHash?: string;
  currentFrameHash?: string;
  wordsPerMinute?: number;
  maxMs?: number;
  visualChangeMs?: number;
};

export function planActionDwell(input: ActionDwellInput): number {
  if (input.mode === "off" || input.skip) {
    return 0;
  }
  if (input.mode === "explicit") {
    return Math.max(0, Math.min(30_000, Math.round(input.explicitMs ?? 0)));
  }
  const maxMs = input.maxMs ?? MAX_READING_DWELL_MS;
  if (input.previousText !== undefined || input.currentText !== undefined) {
    return computeReadingDwellMs(input.previousText, input.currentText, {
      enabled: true,
      ...(input.wordsPerMinute !== undefined ? { wordsPerMinute: input.wordsPerMinute } : {}),
      maxMs,
    });
  }
  if (
    input.previousFrameHash !== undefined &&
    input.currentFrameHash !== undefined &&
    input.previousFrameHash !== input.currentFrameHash
  ) {
    return Math.min(maxMs, Math.max(0, input.visualChangeMs ?? VISUAL_CHANGE_DWELL_MS));
  }
  return 0;
}

export async function dwellBeforeAction(
  milliseconds: number,
  signal?: AbortSignal,
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<void> {
  if (signal?.aborted) {
    throw abortError(signal);
  }
  if (milliseconds <= 0) {
    return;
  }
  if (sleep) {
    await sleep(milliseconds, signal);
    if (signal?.aborted) {
      throw abortError(signal);
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  if (signal?.aborted) {
    throw abortError(signal);
  }
}
