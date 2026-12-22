import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type HumanQaStep = {
  id: string;
  action: string;
  expected: string;
};

export type HumanQaScenario = {
  id: string;
  title: string;
  steps: readonly HumanQaStep[];
};

export type HumanQaStepObservation = {
  observed: string;
  ok?: boolean;
  error?: string;
};

export type HumanQaScreenshotInput = {
  base64?: string;
  filePath?: string;
};

export type HumanQaStepResult = {
  id: string;
  action: string;
  expected: string;
  observed: string;
  ok: boolean;
  error?: string;
  beforeScreenshot?: string;
  afterScreenshot?: string;
  beforeScreenshotHash?: string;
  afterScreenshotHash?: string;
};

export type HumanQaFailure = {
  stepId: string;
  kind: "failed" | "regression";
  expected: string;
  observed: string;
  error?: string;
};

export type HumanQaComparison = {
  baselineReportId?: string;
  newFailures: string[];
  fixedFailures: string[];
  unchangedFailures: string[];
  newScreenshots: string[];
  changedScreenshots: string[];
  removedScreenshots: string[];
  regression: boolean;
};

export type HumanQaReport = {
  version: 1;
  id: string;
  scenarioId: string;
  scenarioTitle: string;
  scenario: HumanQaScenario;
  startedAt: number;
  finishedAt: number;
  status: "passed" | "failed";
  steps: HumanQaStepResult[];
  failures: HumanQaFailure[];
  comparison: HumanQaComparison;
};

export type RunHumanQaScenarioParams = {
  scenario: HumanQaScenario;
  outputDir: string;
  execute: (
    step: HumanQaStep,
    context: { index: number; scenario: HumanQaScenario },
  ) => HumanQaStepObservation | Promise<HumanQaStepObservation>;
  captureScreenshot?: (
    step: HumanQaStep,
    phase: "before" | "after",
  ) => HumanQaScreenshotInput | undefined | Promise<HumanQaScreenshotInput | undefined>;
  baseline?: HumanQaReport;
  id?: string;
  now?: () => number;
};

function safeFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 80) || "step";
}

function hashBytes(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function emptyComparison(baselineReportId?: string): HumanQaComparison {
  return {
    ...(baselineReportId ? { baselineReportId } : {}),
    newFailures: [],
    fixedFailures: [],
    unchangedFailures: [],
    newScreenshots: [],
    changedScreenshots: [],
    removedScreenshots: [],
    regression: false,
  };
}

function screenshotKey(stepId: string, phase: "before" | "after"): string {
  return `${stepId}:${phase}`;
}

export function compareHumanQaReports(
  baseline: HumanQaReport | undefined,
  current: Pick<HumanQaReport, "id" | "steps">,
): HumanQaComparison {
  const comparison = emptyComparison(baseline?.id);
  const currentFailures = new Set(current.steps.filter((step) => !step.ok).map((step) => step.id));
  if (!baseline) {
    return comparison;
  }
  const baselineFailures = new Set(baseline.failures.map((failure) => failure.stepId));
  comparison.newFailures = [...currentFailures].filter((id) => !baselineFailures.has(id));
  comparison.fixedFailures = [...baselineFailures].filter((id) => !currentFailures.has(id));
  comparison.unchangedFailures = [...currentFailures].filter((id) => baselineFailures.has(id));
  const baselineShots = new Map<string, string | undefined>();
  for (const step of baseline.steps) {
    baselineShots.set(screenshotKey(step.id, "before"), step.beforeScreenshotHash);
    baselineShots.set(screenshotKey(step.id, "after"), step.afterScreenshotHash);
  }
  const currentShots = new Map<string, string | undefined>();
  for (const step of current.steps) {
    currentShots.set(screenshotKey(step.id, "before"), step.beforeScreenshotHash);
    currentShots.set(screenshotKey(step.id, "after"), step.afterScreenshotHash);
  }
  for (const [key, hash] of currentShots) {
    if (!hash) {
      continue;
    }
    if (!baselineShots.has(key) || !baselineShots.get(key)) {
      comparison.newScreenshots.push(key);
    } else if (baselineShots.get(key) !== hash) {
      comparison.changedScreenshots.push(key);
    }
  }
  for (const [key, hash] of baselineShots) {
    if (hash && !currentShots.get(key)) {
      comparison.removedScreenshots.push(key);
    }
  }
  comparison.regression = comparison.newFailures.length > 0 || comparison.changedScreenshots.length > 0;
  return comparison;
}

async function readScreenshot(input: HumanQaScreenshotInput | undefined): Promise<Buffer | undefined> {
  if (!input) {
    return undefined;
  }
  if (input.base64) {
    return Buffer.from(input.base64, "base64");
  }
  if (input.filePath) {
    return await fs.readFile(input.filePath);
  }
  return undefined;
}

export async function runHumanQaScenario(params: RunHumanQaScenarioParams): Promise<HumanQaReport> {
  if (!params.scenario.id.trim() || !params.scenario.title.trim()) {
    throw new Error("nightclaw qa report: scenario id and title are required");
  }
  if (params.scenario.steps.length === 0) {
    throw new Error("nightclaw qa report: scenario needs at least one step");
  }
  const ids = new Set<string>();
  for (const step of params.scenario.steps) {
    if (!step.id.trim() || !step.action.trim() || !step.expected.trim()) {
      throw new Error("nightclaw qa report: each step needs id, action, and expected");
    }
    if (ids.has(step.id)) {
      throw new Error(`nightclaw qa report: duplicate step id ${step.id}`);
    }
    ids.add(step.id);
  }
  const now = params.now ?? Date.now;
  const startedAt = now();
  const reportId = params.id ?? `qa-${crypto.randomBytes(5).toString("hex")}`;
  const outputDir = path.resolve(params.outputDir);
  const screenshotDir = path.join(outputDir, "screenshots");
  await fs.mkdir(screenshotDir, { recursive: true });
  const steps: HumanQaStepResult[] = [];
  for (const [index, step] of params.scenario.steps.entries()) {
    let beforeScreenshot: string | undefined;
    let afterScreenshot: string | undefined;
    let beforeScreenshotHash: string | undefined;
    let afterScreenshotHash: string | undefined;
    const capture = async (phase: "before" | "after"): Promise<void> => {
      if (!params.captureScreenshot) {
        return;
      }
      let bytes: Buffer | undefined;
      try {
        bytes = await readScreenshot(await params.captureScreenshot(step, phase));
      } catch {
        return;
      }
      if (!bytes) {
        return;
      }
      const filename = `${safeFilePart(step.id)}-${phase}.png`;
      await fs.writeFile(path.join(screenshotDir, filename), bytes);
      const relative = path.join("screenshots", filename);
      if (phase === "before") {
        beforeScreenshot = relative;
        beforeScreenshotHash = hashBytes(bytes);
      } else {
        afterScreenshot = relative;
        afterScreenshotHash = hashBytes(bytes);
      }
    };
    await capture("before");
    let observation: HumanQaStepObservation;
    try {
      observation = await params.execute(step, { index, scenario: params.scenario });
    } catch (error) {
      observation = {
        observed: "step threw an error",
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    await capture("after");
    const ok = observation.ok === true && !observation.error;
    steps.push({
      id: step.id,
      action: step.action,
      expected: step.expected,
      observed: observation.observed,
      ok,
      ...(observation.error ? { error: observation.error } : {}),
      ...(beforeScreenshot ? { beforeScreenshot } : {}),
      ...(afterScreenshot ? { afterScreenshot } : {}),
      ...(beforeScreenshotHash ? { beforeScreenshotHash } : {}),
      ...(afterScreenshotHash ? { afterScreenshotHash } : {}),
    });
  }
  const provisional = { id: reportId, steps };
  const comparison = compareHumanQaReports(params.baseline, provisional);
  const newFailureIds = new Set(comparison.newFailures);
  const failures: HumanQaFailure[] = steps
    .filter((step) => !step.ok)
    .map((step) => ({
      stepId: step.id,
      kind: newFailureIds.has(step.id) ? "regression" : "failed",
      expected: step.expected,
      observed: step.observed,
      ...(step.error ? { error: step.error } : {}),
    }));
  const report: HumanQaReport = {
    version: 1,
    id: reportId,
    scenarioId: params.scenario.id,
    scenarioTitle: params.scenario.title,
    scenario: params.scenario,
    startedAt,
    finishedAt: now(),
    status: failures.length === 0 ? "passed" : "failed",
    steps,
    failures,
    comparison,
  };
  await fs.writeFile(path.join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

export async function readHumanQaReport(filePath: string): Promise<HumanQaReport> {
  const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) {
    throw new Error("nightclaw qa report: unsupported report file");
  }
  const report = parsed as HumanQaReport;
  if (!Array.isArray(report.steps) || !Array.isArray(report.failures)) {
    throw new Error("nightclaw qa report: invalid report file");
  }
  return report;
}

export function formatHumanQaResult(report: HumanQaReport, filePath?: string): string {
  const lines = [
    `QA ${report.status.toUpperCase()}: scenario=${report.scenarioId} report=${report.id} steps=${report.steps.length} failures=${report.failures.length}`,
  ];
  for (const failure of report.failures) {
    lines.push(
      `- [${failure.kind}] ${failure.stepId}: expected "${failure.expected}", observed "${failure.observed}"${failure.error ? ` (${failure.error})` : ""}`,
    );
  }
  if (report.comparison.baselineReportId) {
    lines.push(
      `vs ${report.comparison.baselineReportId}: newFailures=${report.comparison.newFailures.length} fixed=${report.comparison.fixedFailures.length} changedScreenshots=${report.comparison.changedScreenshots.length} regression=${report.comparison.regression}`,
    );
  }
  if (filePath) {
    lines.push(`report: ${filePath}`);
  }
  return lines.join("\n");
}
