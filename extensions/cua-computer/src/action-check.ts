import { createHash } from "node:crypto";

export const DEFAULT_ACTION_CHECK_POLL_MS = 75;
export const DEFAULT_ACTION_CHECK_MAX_MS = 1_500;

export type ScreenObservation = {
  hash: string;
  text?: string;
};

export type ActionCheckOutcome =
  | { status: "changed"; beforeHash: string; afterHash: string; waitedMs: number }
  | { status: "unchanged"; beforeHash: string; afterHash: string; waitedMs: number }
  | { status: "ambiguous"; beforeHash: string; afterHash?: string; waitedMs: number; reason: string };

export function hashScreenImage(png: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(png).digest("hex");
}

export function screenObservationFromPng(png: Buffer | Uint8Array, text?: string): ScreenObservation {
  return { hash: hashScreenImage(png), ...(text !== undefined ? { text } : {}) };
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("COMPUTER_ABORTED: action check was stopped");
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  if (signal?.aborted) {
    throw abortError(signal);
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function checkScreenChange(params: {
  beforeHash: string;
  observe: () => Promise<ScreenObservation | undefined>;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollMs?: number;
  maxMs?: number;
}): Promise<ActionCheckOutcome> {
  const now = params.now ?? Date.now;
  const sleep = params.sleep ?? defaultSleep;
  const pollMs = Math.max(1, params.pollMs ?? DEFAULT_ACTION_CHECK_POLL_MS);
  const maxMs = Math.max(0, params.maxMs ?? DEFAULT_ACTION_CHECK_MAX_MS);
  const startedAt = now();
  let afterHash: string | undefined;
  let sawObservation = false;
  for (;;) {
    if (params.signal?.aborted) {
      throw abortError(params.signal);
    }
    let observation: ScreenObservation | undefined;
    try {
      observation = await params.observe();
    } catch {
      observation = undefined;
    }
    if (observation) {
      sawObservation = true;
      afterHash = observation.hash;
      if (observation.hash !== params.beforeHash) {
        return {
          status: "changed",
          beforeHash: params.beforeHash,
          afterHash: observation.hash,
          waitedMs: Math.max(0, now() - startedAt),
        };
      }
    }
    const elapsed = Math.max(0, now() - startedAt);
    if (elapsed >= maxMs) {
      break;
    }
    await sleep(Math.min(pollMs, maxMs - elapsed), params.signal);
  }
  if (!sawObservation) {
    return {
      status: "ambiguous",
      beforeHash: params.beforeHash,
      waitedMs: Math.max(0, now() - startedAt),
      reason: "no screen observation was available after the action",
    };
  }
  return {
    status: "unchanged",
    beforeHash: params.beforeHash,
    afterHash: afterHash ?? params.beforeHash,
    waitedMs: Math.max(0, now() - startedAt),
  };
}

export function assertActionCheckChanged(outcome: ActionCheckOutcome): void {
  if (outcome.status === "changed") {
    return;
  }
  const detail =
    outcome.status === "unchanged"
      ? "the screen did not change"
      : `the result is ambiguous: ${outcome.reason}`;
  throw new Error(`COMPUTER_BLOCKED: action check failed: ${detail}; stopped instead of retrying blind`);
}
