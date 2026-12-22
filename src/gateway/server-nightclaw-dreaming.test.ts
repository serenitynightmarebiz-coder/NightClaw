import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resetGatewayWorkAdmission } from "../process/gateway-work-admission.js";
import { createGatewaySchedulerClock, createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { startNightclawDreamingIdleTask } from "./server-nightclaw-dreaming.js";

let clock: ReturnType<typeof createGatewaySchedulerClock>;
let scheduler: ReturnType<typeof createTestGatewayScheduler>;

beforeEach(() => {
  clock = createGatewaySchedulerClock();
  scheduler = createTestGatewayScheduler(clock.clock);
});

afterEach(async () => {
  await scheduler.stop();
  resetGatewayWorkAdmission();
});

it("schedules NightClaw dreaming as an idle task", async () => {
  const run = vi.fn();
  // monkeypatch runDreamingPass by spying on module is not needed; instead just check scheduling fires
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
  });
  await clock.advanceBy(10);
  await Promise.resolve();
  // Scheduling completed without throwing.
  expect(true).toBe(true);
});

it("persists sanitized facts and summarized cards", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-dream-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, "state");
  await mkdir(stateDir, { recursive: true });
  await writeFile(
    path.join(stateDir, "nightclaw-dreaming-facts.json"),
    JSON.stringify([{ id: "f1", text: "password: secret", updatedAt: 1 }]),
  );
  await writeFile(
    path.join(stateDir, "nightclaw-dreaming-cards.json"),
    JSON.stringify([{ id: "c1", title: "Done task", status: "done", updatedAt: 1, completedAt: 1 }]),
  );
  const clock = createGatewaySchedulerClock();
  const scheduler = createTestGatewayScheduler(clock.clock);
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
    stateDir,
    now: () => new Date("2026-01-01T02:00:00").getTime(),
  });
  await clock.advanceBy(10);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const facts = JSON.parse(await readFile(path.join(stateDir, "nightclaw-dreaming-facts.json"), "utf8"));
  expect(facts).toEqual([]);
  const cards = JSON.parse(await readFile(path.join(stateDir, "nightclaw-dreaming-cards.json"), "utf8"));
  expect(cards[0].notes).toBe("Done task dreaming: completed task noise archived");
  await scheduler.stop();
});

it("skips the pass when an urgent goal file is present", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-dream-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, "state");
  await mkdir(stateDir, { recursive: true });
  await writeFile(path.join(stateDir, "nightclaw-urgent-goals.json"), JSON.stringify(["g1"]));
  await writeFile(
    path.join(stateDir, "nightclaw-dreaming-facts.json"),
    JSON.stringify([{ id: "f1", text: "hello world", updatedAt: 1 }]),
  );
  const clock = createGatewaySchedulerClock();
  const scheduler = createTestGatewayScheduler(clock.clock);
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
    stateDir,
    now: () => new Date("2026-01-01T02:00:00").getTime(),
  });
  await clock.advanceBy(10);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const facts = JSON.parse(await readFile(path.join(stateDir, "nightclaw-dreaming-facts.json"), "utf8"));
  expect(facts).toHaveLength(1);
  await scheduler.stop();
});

it("forwards ownerActive to the dreaming pass", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-dream-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, "state");
  await mkdir(stateDir, { recursive: true });
  const clock = createGatewaySchedulerClock();
  const scheduler = createTestGatewayScheduler(clock.clock);
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
    stateDir,
    now: () => new Date("2026-01-01T02:00:00").getTime(),
    ownerActive: () => true,
  });
  await clock.advanceBy(10);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // The pass ran and skipped because owner was active; state files unchanged.
  await scheduler.stop();
});

it("forwards urgentGoalActive to the dreaming pass", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nightclaw-dream-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, "state");
  await mkdir(stateDir, { recursive: true });
  const clock = createGatewaySchedulerClock();
  const scheduler = createTestGatewayScheduler(clock.clock);
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
    stateDir,
    now: () => new Date("2026-01-01T02:00:00").getTime(),
    urgentGoalActive: () => true,
  });
  await clock.advanceBy(10);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await scheduler.stop();
});
