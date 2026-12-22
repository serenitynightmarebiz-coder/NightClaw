import { describe, expect, it } from "vitest";
import {
  planLocalTextTransfer,
  planOwnedWindowCleanup,
  planScrollWheelSteps,
} from "./desktop-hygiene.js";

describe("desktop hygiene", () => {
  it("splits large scrolls into small wheel increments with bounded waits", () => {
    expect(planScrollWheelSteps(12)).toEqual([
      { amount: 5, waitBeforeMs: 0 },
      { amount: 5, waitBeforeMs: 120 },
      { amount: 2, waitBeforeMs: 120 },
    ]);
    expect(planScrollWheelSteps(3)).toEqual([{ amount: 3, waitBeforeMs: 0 }]);
    expect(planScrollWheelSteps(7, { step: 2, waitMs: 30 })).toEqual([
      { amount: 2, waitBeforeMs: 0 },
      { amount: 2, waitBeforeMs: 30 },
      { amount: 2, waitBeforeMs: 30 },
      { amount: 1, waitBeforeMs: 30 },
    ]);
  });

  it("closes only finished windows that NightClaw owns", () => {
    expect(
      planOwnedWindowCleanup([
        { id: "w1", owner: "nightclaw", finished: true },
        { id: "w2", owner: "nightclaw", finished: false },
        { id: "w3", owner: "owner", finished: true },
        { id: "w4", owner: "unknown", finished: true },
      ]),
    ).toEqual(["w1"]);
  });

  it("prefers local clipboard transfer for longer text and types short text", () => {
    expect(
      planLocalTextTransfer({
        text: "this is a longer piece of text",
        fromApp: "editor",
        toApp: "terminal",
        sameApp: true,
        clipboardAvailable: true,
      }),
    ).toMatchObject({ strategy: "clipboard" });
    expect(
      planLocalTextTransfer({
        text: "hi",
        fromApp: "editor",
        toApp: "terminal",
        sameApp: true,
        clipboardAvailable: true,
      }).strategy,
    ).toBe("type");
    expect(
      planLocalTextTransfer({
        text: "this is a longer piece of text",
        fromApp: "editor",
        toApp: "browser",
        sameApp: false,
        clipboardAvailable: true,
      }).strategy,
    ).toBe("type");
  });
});
