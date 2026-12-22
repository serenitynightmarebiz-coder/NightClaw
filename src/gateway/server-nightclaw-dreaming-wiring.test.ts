import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGatewaySchedulerClock, createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { resetGatewayWorkAdmission } from "../process/gateway-work-admission.js";

const runDreamingPass = vi.hoisted(() => vi.fn(async () => ({
  status: "completed" as const,
  factsKept: 0,
  factsDeduplicated: 0,
  factsDroppedUnsafe: 0,
  cardsSummarized: 0,
  cardsArchived: 0,
  quirks: [],
  bounded: true,
})));

vi.mock("../infra/nightclaw-dreaming.js", () => ({
  runDreamingPass,
}));

import { startNightclawDreamingIdleTask } from "./server-nightclaw-dreaming.js";

let clock: ReturnType<typeof createGatewaySchedulerClock>;
let scheduler: ReturnType<typeof createTestGatewayScheduler>;

beforeEach(() => {
  clock = createGatewaySchedulerClock();
  scheduler = createTestGatewayScheduler(clock.clock);
  runDreamingPass.mockClear();
});

afterEach(async () => {
  await scheduler.stop();
  resetGatewayWorkAdmission();
});

describe("nightclaw dreaming wiring", () => {
  it("passes ownerActive and urgentGoalActive through to runDreamingPass", async () => {
    const ownerActive = vi.fn(() => true);
    const urgentGoalActive = vi.fn(() => false);
    startNightclawDreamingIdleTask({
      scheduler,
      delayMs: 10,
      isBusy: () => false,
      isClosing: () => false,
      log: { warn: vi.fn() },
      now: () => new Date("2026-01-01T02:00:00").getTime(),
      ownerActive,
      urgentGoalActive,
    });
    await clock.advanceBy(10);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runDreamingPass).toHaveBeenCalled();
    const input = runDreamingPass.mock.calls[0]?.[0];
    expect(input.ownerActive).toBe(ownerActive);
    expect(input.urgentGoalActive).toBe(urgentGoalActive);
    await scheduler.stop();
  });
});