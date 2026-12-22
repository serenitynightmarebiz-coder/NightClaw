import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createNightclawCheckpoint,
  readNightclawCheckpoint,
  resolveNightclawResume,
  validateNightclawCheckpoint,
  writeNightclawCheckpoint,
} from "./nightclaw-checkpoint.js";

describe("NightClaw resume contracts", () => {
  it("creates, validates, writes, and reads one structured checkpoint format", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-checkpoint-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "checkpoint.json");
    const checkpoint = createNightclawCheckpoint({
      objective: "Fix the login button",
      completedWork: ["Reproduced the defect"],
      nextAction: { description: "Run the login test", actionId: "act-1" },
      blockers: [],
      filesChanged: ["src/login.ts"],
      verification: { checks: [{ name: "repro", status: "passed", detail: "button is inert" }] },
      now: 100,
    });
    await writeNightclawCheckpoint(file, checkpoint);
    const loaded = await readNightclawCheckpoint(file);
    expect(loaded).toEqual(checkpoint);
    await expect(readNightclawCheckpoint(path.join(dir, "missing.json"))).resolves.toBeUndefined();
  });

  it("rejects malformed checkpoints instead of guessing", () => {
    expect(() => validateNightclawCheckpoint({ version: 2 })).toThrow(/unsupported version/);
    const base = createNightclawCheckpoint({ objective: "x", now: 1 });
    expect(() =>
      validateNightclawCheckpoint({ ...base, nextAction: { description: "   " } }),
    ).toThrow(/nextAction.description/);
    expect(() =>
      validateNightclawCheckpoint({
        ...base,
        inFlight: { actionId: "a", description: "d", startedAt: 1, state: "weird" },
      }),
    ).toThrow(/inFlight/);
  });

  it("verifies state before continuing and does not replay an uncertain action", async () => {
    const checkpoint = {
      ...createNightclawCheckpoint({
        objective: "Submit the form",
        completedWork: ["Filled the fields"],
        nextAction: { description: "Read the confirmation" },
        now: 10,
      }),
      inFlight: { actionId: "click-save", description: "Click Save", startedAt: 11, state: "uncertain" as const },
    };
    const result = await resolveNightclawResume({
      checkpoint,
      verify: () => ({ stateOk: true }),
      now: 20,
    });
    expect(result.canResume).toBe(false);
    expect(result.reason).toMatch(/uncertain in-flight action/);
    expect(result.checkpoint.status).toBe("blocked");
    expect(result.checkpoint.completedWork).toEqual(["Filled the fields"]);
  });

  it("marks a verified in-flight action as completed and resumes", async () => {
    const checkpoint = {
      ...createNightclawCheckpoint({
        objective: "Submit the form",
        nextAction: { description: "Read the confirmation" },
        now: 10,
      }),
      inFlight: { actionId: "click-save", description: "Click Save", startedAt: 11, state: "pending" as const },
    };
    const result = await resolveNightclawResume({
      checkpoint,
      verify: () => ({
        stateOk: true,
        inFlightOutcome: "completed" as const,
        filesChanged: ["form.json"],
        verification: [{ name: "disk-check", status: "passed" }],
      }),
      now: 20,
    });
    expect(result.canResume).toBe(true);
    expect(result.checkpoint.inFlight).toBeUndefined();
    expect(result.checkpoint.completedWork).toEqual(["Click Save (click-save)"]);
    expect(result.checkpoint.filesChanged).toEqual(["form.json"]);
    expect(result.checkpoint.status).toBe("active");
    expect(result.checkpoint.verification.verifiedAt).toBe(20);
  });

  it("blocks resume when host state verification fails or a check fails", async () => {
    const checkpoint = createNightclawCheckpoint({
      objective: "Apply the migration",
      nextAction: { description: "Run the next migration" },
      now: 10,
    });
    const failed = await resolveNightclawResume({
      checkpoint,
      verify: () => ({ stateOk: false, detail: "database is missing" }),
      now: 20,
    });
    expect(failed.canResume).toBe(false);
    expect(failed.reason).toMatch(/state verification failed/);
    expect(failed.checkpoint.blockers[0]).toMatch(/state verification failed: database is missing/);
    const failedCheck = await resolveNightclawResume({
      checkpoint,
      verify: () => ({ stateOk: true, verification: [{ name: "tests", status: "failed" as const }] }),
      now: 20,
    });
    expect(failedCheck.canResume).toBe(false);
    expect(failedCheck.reason).toMatch(/verification check failed: tests/);
  });

  it("refuses to resume unresolved blockers or completed checkpoints", async () => {
    const blocked = createNightclawCheckpoint({
      objective: "x",
      nextAction: { description: "y" },
      blockers: ["owner approval pending"],
      now: 1,
    });
    const blockedResult = await resolveNightclawResume({
      checkpoint: blocked,
      verify: () => ({ stateOk: true }),
    });
    expect(blockedResult.canResume).toBe(false);
    expect(blockedResult.reason).toMatch(/unresolved blockers/);
    const done = createNightclawCheckpoint({
      objective: "x",
      status: "done",
      nextAction: { description: "y" },
      now: 1,
    });
    const doneResult = await resolveNightclawResume({ checkpoint: done, verify: () => ({ stateOk: true }) });
    expect(doneResult.canResume).toBe(false);
    expect(doneResult.reason).toBe("checkpoint is done");
  });
});
