import { createSolidPngBuffer } from "openclaw/plugin-sdk/test-fixtures";
import { describe, expect, it } from "vitest";
import { captureVisualEvidence } from "./visual-evidence.js";

function png(color: { r: number; g: number; b: number }) {
  return createSolidPngBuffer(4, 4, color);
}

describe("visual evidence capture", () => {
  it("captures before and after screenshots and reports the change", async () => {
    const screens = [png({ r: 1, g: 2, b: 3 }), png({ r: 4, g: 5, b: 6 })];
    let index = 0;
    const evidence = await captureVisualEvidence({
      label: "layout change",
      capture: async () => ({ png: screens[Math.min(index++, screens.length - 1)]! }),
      run: async () => "done",
      now: () => 1234,
    });
    expect(evidence.changed).toBe(true);
    expect(evidence.before.filename).toContain("layout-change-before-1234.png");
    expect(evidence.after.filename).toContain("layout-change-after-1234.png");
    expect(evidence.before.sha256).not.toBe(evidence.after.sha256);
    expect(evidence.summary).toContain("changed=true");
  });

  it("retries once for a delayed repaint and reports unchanged honestly", async () => {
    const same = png({ r: 9, g: 9, b: 9 });
    const evidence = await captureVisualEvidence({
      label: "noop",
      capture: async () => ({ png: same }),
      run: async () => undefined,
      now: () => 50,
    });
    expect(evidence.changed).toBe(false);
    expect(evidence.summary).toContain("changed=false");
  });

  it("aborts when the signal stops the capture", async () => {
    const controller = new AbortController();
    controller.abort(new Error("COMPUTER_ABORTED: stopped"));
    await expect(
      captureVisualEvidence({
        label: "stop",
        capture: async () => ({ png: png({ r: 1, g: 1, b: 1 }) }),
        run: async () => undefined,
        signal: controller.signal,
      }),
    ).rejects.toThrow("COMPUTER_ABORTED: stopped");
  });
});
