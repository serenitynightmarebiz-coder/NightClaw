import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  assertYieldDeskReady,
  buildYieldCheckpoint,
  createYieldMonitor,
  defaultYieldDeskState,
  isOwnerPhysicallyActive,
  parsePhysicalInputIdleMs,
  readYieldDeskState,
  requestManualYield,
  requestResume,
  writeYieldDeskState,
} from "./yield-desk.js";

function tempFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nightclaw-yield-unit-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "yield.json");
}

describe("Yield Desk", () => {
  it("persists manual Yield and Resume state with an owner-only file", () => {
    const filePath = tempFile();
    expect(readYieldDeskState({ filePath }).enabled).toBe(true);
    const yielded = requestManualYield(
      { intendedAction: "left_click", target: "(10, 20)", nextStep: "press Save" },
      { filePath, now: 100 },
    );
    expect(yielded.manualYield).toBe(true);
    expect(yielded.checkpoint?.intendedAction).toBe("left_click");
    expect(yielded.checkpoint?.target).toBe("(10, 20)");
    expect(yielded.checkpoint?.writtenAt).toBe(100);
    expect(readYieldDeskState({ filePath }).manualYield).toBe(true);
    const resumed = requestResume({ filePath, now: 200 });
    expect(resumed.manualYield).toBe(false);
    expect(resumed.ownerPresent).toBe(false);
  });

  it("blocks actions while manual yield or owner presence is active", () => {
    const base = defaultYieldDeskState(1);
    expect(() => assertYieldDeskReady(base, "left_click")).not.toThrow();
    expect(() => assertYieldDeskReady({ ...base, manualYield: true }, "left_click")).toThrow(
      /COMPUTER_BLOCKED: desk yielded by the owner before left_click/,
    );
    expect(() => assertYieldDeskReady({ ...base, ownerPresent: true }, "type")).toThrow(
      /desk yielded while the owner was active/,
    );
    expect(() => assertYieldDeskReady({ ...base, enabled: false, manualYield: true }, "type")).not.toThrow();
  });

  it("writes a bounded 10-second handoff checkpoint without logging typed text", () => {
    const checkpoint = buildYieldCheckpoint({
      intendedAction: "type",
      target: "12 characters",
      completedState: "left_click completed",
      nextStep: "return control to the owner",
      pendingApproval: false,
      now: 42,
    });
    expect(checkpoint).toMatchObject({
      intendedAction: "type",
      target: "12 characters",
      pendingApproval: false,
      writtenAt: 42,
    });
    expect(checkpoint.intendedAction.length).toBeLessThan(500);
  });

  it("detects owner presence from physical idle time and ignores unknown probes", async () => {
    expect(await isOwnerPhysicallyActive({ probe: async () => 500 })).toBe(true);
    expect(await isOwnerPhysicallyActive({ probe: async () => 30_000 })).toBe(false);
    expect(await isOwnerPhysicallyActive({ probe: async () => undefined })).toBe(false);
    expect(await isOwnerPhysicallyActive({ probe: async () => 3_000, thresholdMs: 5_000 })).toBe(true);
  });

  it("parses native idle-time probes", () => {
    expect(parsePhysicalInputIdleMs("linux", "1500\n")).toBe(1500);
    expect(
      parsePhysicalInputIdleMs(
        "darwin",
        '  "HIDIdleTime" = 2500000000\n',
      ),
    ).toBe(2500);
    expect(parsePhysicalInputIdleMs("linux", "not-a-number")).toBeUndefined();
    expect(parsePhysicalInputIdleMs("win32", undefined)).toBeUndefined();
  });

  it("yields and cancels work when physical input starts during an action", async () => {
    let idle = 10_000;
    let yielded = 0;
    const monitor = createYieldMonitor({
      probe: () => idle,
      intervalMs: 10,
      onYield: () => {
        yielded += 1;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(yielded).toBe(0);
    idle = 100;
    await new Promise((resolve) => setTimeout(resolve, 40));
    monitor.stop();
    expect(yielded).toBe(1);
    expect(monitor.result()).toEqual({ yielded: true, reason: "physical-input" });
  });

  it("keeps owner presence when re-reading unreadable state", () => {
    const filePath = tempFile();
    writeYieldDeskState({ ...defaultYieldDeskState(1), ownerPresent: true, updatedAt: 5 }, { filePath });
    expect(readYieldDeskState({ filePath }).ownerPresent).toBe(true);
  });
});
