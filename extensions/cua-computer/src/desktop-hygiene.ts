export const DEFAULT_SCROLL_STEP = 5;
export const DEFAULT_SCROLL_STEP_WAIT_MS = 120;

export type ScrollWheelPlanStep = {
  amount: number;
  waitBeforeMs: number;
};

export function planScrollWheelSteps(
  amount: number,
  options: { step?: number; waitMs?: number } = {},
): ScrollWheelPlanStep[] {
  const total = Math.max(1, Math.trunc(Number.isFinite(amount) ? amount : 1));
  const step = Math.max(1, Math.trunc(options.step ?? DEFAULT_SCROLL_STEP));
  const waitMs = Math.max(0, Math.trunc(options.waitMs ?? DEFAULT_SCROLL_STEP_WAIT_MS));
  const steps: ScrollWheelPlanStep[] = [];
  let remaining = total;
  while (remaining > 0) {
    const next = Math.min(step, remaining);
    steps.push({ amount: next, waitBeforeMs: steps.length === 0 ? 0 : waitMs });
    remaining -= next;
  }
  return steps;
}

export type OwnedWindow = {
  id: string;
  owner: "nightclaw" | "owner" | "unknown";
  finished: boolean;
};

export function planOwnedWindowCleanup(windows: readonly OwnedWindow[]): string[] {
  return windows
    .filter((window) => window.owner === "nightclaw" && window.finished)
    .map((window) => window.id);
}

export type ClipboardTransferPlan = {
  strategy: "clipboard" | "type";
  keys: readonly string[];
  reason: string;
};

export function planLocalTextTransfer(params: {
  text: string;
  fromApp: string;
  toApp: string;
  sameApp?: boolean;
  clipboardAvailable: boolean;
  textLength?: number;
}): ClipboardTransferPlan {
  const length = params.textLength ?? params.text.length;
  if (params.sameApp === false || !params.clipboardAvailable) {
    return {
      strategy: "type",
      keys: [],
      reason:
        params.sameApp === false
          ? "copy/paste applies to text transfer between local apps on the same desktop"
          : "clipboard is not available",
    };
  }
  if (length < 12) {
    return { strategy: "type", keys: [], reason: "short text is cheaper to type" };
  }
  return {
    strategy: "clipboard",
    keys: [params.sameApp ? "ctrl+c" : "ctrl+c", "ctrl+v"],
    reason: "copy locally, then paste; never persist clipboard contents",
  };
}
