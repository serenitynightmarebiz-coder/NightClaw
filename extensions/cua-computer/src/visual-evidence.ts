import { hashScreenImage } from "./action-check.js";

export type CapturedScreen = {
  png: Buffer;
  capturedAt?: number;
};

export type VisualEvidencePair = {
  before: { pngBase64: string; filename: string; sha256: string; capturedAt?: number };
  after: { pngBase64: string; filename: string; sha256: string; capturedAt?: number };
  changed: boolean;
  summary: string;
};

export async function captureVisualEvidence(params: {
  label: string;
  capture: () => Promise<CapturedScreen>;
  run: () => Promise<unknown>;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<VisualEvidencePair> {
  const now = params.now ?? Date.now;
  const abortError = () =>
    params.signal?.reason instanceof Error
      ? params.signal.reason
      : new Error("COMPUTER_ABORTED: visual evidence capture was stopped");
  if (params.signal?.aborted) {
    throw abortError();
  }
  const before = await params.capture();
  const beforeHash = hashScreenImage(before.png);
  const result = await params.run();
  if (params.signal?.aborted) {
    throw abortError();
  }
  const capturedAfter = await params.capture();
  let after = capturedAfter;
  let afterHash = hashScreenImage(after.png);
  if (afterHash === beforeHash) {
    // Give a UI one bounded retry to paint the result before we report no visual change.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const retried = await params.capture();
    const retriedHash = hashScreenImage(retried.png);
    if (retriedHash !== beforeHash) {
      after = retried;
      afterHash = retriedHash;
    }
  }
  void result;
  const slug = params.label.replace(/[^A-Za-z0-9_-]+/gu, "-").slice(0, 40) || "visual";
  const stamp = now();
  return {
    before: {
      pngBase64: before.png.toString("base64"),
      filename: `${slug}-before-${stamp}.png`,
      sha256: beforeHash,
      ...(before.capturedAt !== undefined ? { capturedAt: before.capturedAt } : {}),
    },
    after: {
      pngBase64: after.png.toString("base64"),
      filename: `${slug}-after-${stamp}.png`,
      sha256: afterHash,
      ...(after.capturedAt !== undefined ? { capturedAt: after.capturedAt } : {}),
    },
    changed: afterHash !== beforeHash,
    summary: `${slug}: before sha256 ${beforeHash.slice(0, 12)}, after sha256 ${afterHash.slice(0, 12)}, changed=${afterHash !== beforeHash}`,
  };
}
