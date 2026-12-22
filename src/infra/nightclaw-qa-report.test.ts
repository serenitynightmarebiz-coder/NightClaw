import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  formatHumanQaResult,
  readHumanQaReport,
  runHumanQaScenario,
  type HumanQaReport,
} from "./nightclaw-qa-report.js";

const scenario = {
  id: "checkout-click",
  title: "Checkout button responds to a human click",
  steps: [
    { id: "open-cart", action: "Open the cart", expected: "Cart shows one item" },
    { id: "click-pay", action: "Click Pay", expected: "Confirmation screen appears" },
  ],
};

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-qa-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("NightClaw human-style QA reports", () => {
  it("saves scenario, screenshots, observations, failures, and before/after comparison", async () => {
    const dir = await tempDir();
    let tick = 100;
    const baseline = await runHumanQaScenario({
      scenario,
      outputDir: path.join(dir, "baseline"),
      id: "run-1",
      now: () => (tick += 10),
      captureScreenshot: (_step, phase) => ({ base64: Buffer.from(`${phase}-v1`).toString("base64") }),
      execute: () => ({ observed: "Cart shows one item", ok: true }),
    });
    expect(baseline.status).toBe("passed");
    const saved = await readHumanQaReport(path.join(dir, "baseline", "report.json"));
    expect(saved).toEqual(baseline);
    await expect(stat(path.join(dir, "baseline", "screenshots", "open-cart-before.png"))).resolves.toBeTruthy();
    await expect(stat(path.join(dir, "baseline", "screenshots", "click-pay-after.png"))).resolves.toBeTruthy();

    const current = await runHumanQaScenario({
      scenario,
      outputDir: path.join(dir, "current"),
      id: "run-2",
      baseline,
      now: () => (tick += 10),
      captureScreenshot: (step, phase) => ({
        base64: Buffer.from(step.id === "click-pay" && phase === "after" ? "after-v2" : `${phase}-v1`).toString(
          "base64",
        ),
      }),
      execute: (step) =>
        step.id === "click-pay"
          ? { observed: "Cart total changed but no confirmation", ok: false }
          : { observed: "Cart shows one item", ok: true },
    });
    expect(current.status).toBe("failed");
    expect(current.failures).toEqual([
      {
        stepId: "click-pay",
        kind: "regression",
        expected: "Confirmation screen appears",
        observed: "Cart total changed but no confirmation",
      },
    ]);
    expect(current.comparison).toMatchObject({
      baselineReportId: "run-1",
      newFailures: ["click-pay"],
      fixedFailures: [],
      unchangedFailures: [],
      changedScreenshots: ["click-pay:after"],
      regression: true,
    });
    expect(current.steps[1]?.afterScreenshot).toBe(path.join("screenshots", "click-pay-after.png"));
    const png = await readFile(path.join(dir, "current", "screenshots", "click-pay-after.png"));
    expect(png.toString()).toBe("after-v2");
    expect(formatHumanQaResult(current)).toMatch(/QA FAILED: scenario=checkout-click/);
    expect(formatHumanQaResult(current)).toMatch(/regression=true/);
  });

  it("records thrown steps as failures and continues, and fixes resolved regressions on the next run", async () => {
    const dir = await tempDir();
    const first = await runHumanQaScenario({
      scenario,
      outputDir: path.join(dir, "first"),
      id: "run-1",
      execute: (step) => {
        if (step.id === "click-pay") {
          throw new Error("window closed");
        }
        return { observed: "Cart shows one item", ok: true };
      },
    });
    expect(first.failures).toEqual([
      {
        stepId: "click-pay",
        kind: "failed",
        expected: "Confirmation screen appears",
        observed: "step threw an error",
        error: "window closed",
      },
    ]);
    const second = await runHumanQaScenario({
      scenario,
      outputDir: path.join(dir, "second"),
      id: "run-2",
      baseline: first,
      execute: () => ({ observed: "ok", ok: true }),
    });
    expect(second.status).toBe("passed");
    expect(second.comparison.fixedFailures).toEqual(["click-pay"]);
    expect(second.comparison.newFailures).toEqual([]);
    expect(second.comparison.regression).toBe(false);
  });

  it("validates scenario input before running", async () => {
    const dir = await tempDir();
    await expect(
      runHumanQaScenario({ scenario: { id: "x", title: "x", steps: [] }, outputDir: dir, execute: () => ({ observed: "" }) }),
    ).rejects.toThrow(/at least one step/);
    await expect(
      runHumanQaScenario({
        scenario: { id: "x", title: "x", steps: [scenario.steps[0]!, scenario.steps[0]!] },
        outputDir: dir,
        execute: () => ({ observed: "ok", ok: true }),
      }),
    ).rejects.toThrow(/duplicate step id/);
  });

  it("flags a changed screenshot as a visual regression even when steps pass", async () => {
    const dir = await tempDir();
    const baseline: HumanQaReport = {
      version: 1,
      id: "base",
      scenarioId: scenario.id,
      scenarioTitle: scenario.title,
      scenario,
      startedAt: 1,
      finishedAt: 2,
      status: "passed",
      failures: [],
      comparison: {
        baselineReportId: undefined,
        newFailures: [],
        fixedFailures: [],
        unchangedFailures: [],
        newScreenshots: [],
        changedScreenshots: [],
        removedScreenshots: [],
        regression: false,
      } as HumanQaReport["comparison"],
      steps: [
        {
          id: "open-cart",
          action: "Open the cart",
          expected: "Cart shows one item",
          observed: "Cart shows one item",
          ok: true,
          afterScreenshot: "screenshots/open-cart-after.png",
          afterScreenshotHash: "old-hash",
        },
        {
          id: "click-pay",
          action: "Click Pay",
          expected: "Confirmation screen appears",
          observed: "ok",
          ok: true,
        },
      ],
    };
    const current = await runHumanQaScenario({
      scenario,
      outputDir: path.join(dir, "run"),
      id: "next",
      baseline,
      captureScreenshot: (step, phase) =>
        step.id === "open-cart" && phase === "after" ? { base64: Buffer.from("new-pixels").toString("base64") } : undefined,
      execute: () => ({ observed: "ok", ok: true }),
    });
    expect(current.status).toBe("passed");
    expect(current.comparison.changedScreenshots).toEqual(["open-cart:after"]);
    expect(current.comparison.regression).toBe(true);
  });
});
