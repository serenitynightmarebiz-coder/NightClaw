import { describe, expect, it } from "vitest";
import {
  MAX_READING_DWELL_MS,
  VISUAL_CHANGE_DWELL_MS,
  assertDisplayUnlocked,
  computeReadingDwellMs,
  dwellBeforeAction,
  isDisplayLocked,
  planActionDwell,
} from "./action-pacing.js";

describe("reading dwell and display lock", () => {
  it("computes dwell at 200-300 words per minute and caps it", () => {
    const short = computeReadingDwellMs("", "one two three four five");
    expect(short).toBe(Math.round((5 / 250) * 60_000));
    const medium = computeReadingDwellMs("", Array.from({ length: 10 }, () => "word").join(" "));
    expect(medium).toBe(Math.round((10 / 250) * 60_000));
    const large = computeReadingDwellMs("", Array.from({ length: 500 }, () => "word").join(" "));
    expect(large).toBe(MAX_READING_DWELL_MS);
  });

  it("returns no dwell when text is unchanged, disabled, or owner opted out", () => {
    expect(computeReadingDwellMs("same text", "same text")).toBe(0);
    expect(computeReadingDwellMs("old", "new words", { enabled: false })).toBe(0);
    expect(planActionDwell({ mode: "off", currentText: "new words" })).toBe(0);
  });

  it("uses bounded visual-change dwell for canvas-only screens", () => {
    expect(
      planActionDwell({ previousFrameHash: "a", currentFrameHash: "b" }),
    ).toBe(VISUAL_CHANGE_DWELL_MS);
    expect(planActionDwell({ previousFrameHash: "a", currentFrameHash: "a" })).toBe(0);
  });

  it("skips dwell for teleport or instant operations and honors explicit ms", () => {
    expect(
      planActionDwell({
        skip: true,
        previousFrameHash: "a",
        currentFrameHash: "b",
      }),
    ).toBe(0);
    expect(planActionDwell({ mode: "explicit", explicitMs: 1234, skip: false })).toBe(1234);
    expect(planActionDwell({ mode: "explicit", explicitMs: 99_999 })).toBe(30_000);
  });

  it("aborts dwell cleanly without waiting for the full timer", async () => {
    const controller = new AbortController();
    const started = Date.now();
    controller.abort(new Error("COMPUTER_ABORTED: typing was stopped"));
    await expect(dwellBeforeAction(5_000, controller.signal)).rejects.toThrow(
      "COMPUTER_ABORTED: typing was stopped",
    );
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("lets a pending dwell abort early", async () => {
    const controller = new AbortController();
    const pending = dwellBeforeAction(10_000, controller.signal);
    setTimeout(() => controller.abort(new Error("stopped")), 10);
    await expect(pending).rejects.toThrow("stopped");
  });

  it("blocks locked, sleeping, or off displays and allows unlocked ones", () => {
    expect(isDisplayLocked({ desktopUnlocked: false }, { lockProbe: () => true, hasXvfb: () => false })).toBe(true);
    expect(isDisplayLocked({ desktopUnlocked: false }, { lockProbe: () => false, hasXvfb: () => false })).toBe(false);
    expect(isDisplayLocked({ desktopUnlocked: false }, { lockProbe: () => undefined, hasXvfb: () => false })).toBe(true);
    expect(isDisplayLocked({ desktopUnlocked: false }, { lockProbe: () => undefined, hasXvfb: () => true })).toBe(false);
    expect(isDisplayLocked({ display: "locked" })).toBe(true);
    expect(isDisplayLocked({ display: "asleep" })).toBe(true);
    expect(isDisplayLocked({ display: "off" })).toBe(true);
    expect(isDisplayLocked({ desktopUnlocked: true, display: "primary" })).toBe(false);
    expect(() => assertDisplayUnlocked({ desktopUnlocked: true })).not.toThrow();
    expect(() => assertDisplayUnlocked({ desktopUnlocked: false }, { lockProbe: () => true, hasXvfb: () => false })).toThrow(
      "COMPUTER_BLOCKED: blocked: display locked",
    );
  });
});
