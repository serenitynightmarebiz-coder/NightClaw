import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appendDreamingQuirk, readDreamingQuirks } from "./nightclaw-dreaming-state.js";
import {
  isQuietHour,
  runDreamingPass,
  sanitizeDreamingFact,
  type DreamingCard,
  type DreamingFact,
} from "./nightclaw-dreaming.js";

const NIGHT = new Date(2026, 11, 21, 3, 0, 0).getTime();
const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();

function facts(): DreamingFact[] {
  return [
    { id: "f1", text: "Tests run with pnpm test", updatedAt: 1 },
    { id: "f2", text: "tests   run with   pnpm test", updatedAt: 2 },
    { id: "f3", text: "api_key=sk-abcdefgh12345678", updatedAt: 3 },
    { id: "f4", text: "stdout: huge tool output line", updatedAt: 4 },
    { id: "f5", text: `Favorite editor is vim. ${"x".repeat(500)}`, updatedAt: 5 },
  ];
}

function cards(): DreamingCard[] {
  const old = NIGHT - 30 * 24 * 60 * 60 * 1000;
  return [
    { id: "c1", title: "Fix build", status: "done", updatedAt: old, completedAt: old },
    { id: "c2", title: "Goal linked work", status: "completed", goalId: "g1", updatedAt: old, completedAt: old },
    { id: "c3", title: "Still active", status: "in_progress", updatedAt: old },
    { id: "c4", title: "Recent done", status: "done", updatedAt: NIGHT, completedAt: NIGHT },
  ];
}

describe("idle dreaming", () => {
  it("recognizes quiet hours including ranges across midnight", () => {
    expect(isQuietHour(NIGHT, { startHour: 1, endHour: 5 })).toBe(true);
    expect(isQuietHour(NOON, { startHour: 1, endHour: 5 })).toBe(false);
    expect(isQuietHour(new Date(2026, 11, 21, 23, 30).getTime(), { startHour: 22, endHour: 6 })).toBe(true);
    expect(isQuietHour(new Date(2026, 11, 21, 2, 0).getTime(), { startHour: 22, endHour: 6 })).toBe(true);
  });

  it("refuses to run outside quiet hours or while an urgent goal is active", async () => {
    const base = {
      quietHours: { startHour: 1, endHour: 5 },
      ownerActive: () => false,
      urgentGoalActive: () => false,
      facts: facts(),
      completedCards: cards(),
    };
    const day = await runDreamingPass({ ...base, now: NOON });
    expect(day).toMatchObject({ status: "skipped", reason: "outside configured quiet hours" });
    const urgent = await runDreamingPass({
      ...base,
      now: NIGHT,
      urgentGoalActive: () => true,
    });
    expect(urgent).toMatchObject({ status: "skipped", reason: "urgent goal became active" });
  });

  it("deduplicates facts, drops secrets and tool output, summarizes and archives completed cards", async () => {
    const deletedFacts: string[] = [];
    const writtenFacts: string[] = [];
    const archived: string[] = [];
    const summarized: string[] = [];
    const result = await runDreamingPass({
      now: NIGHT,
      quietHours: { startHour: 1, endHour: 5 },
      ownerActive: () => false,
      urgentGoalActive: () => false,
      facts: facts(),
      completedCards: cards(),
      activeGoalIds: new Set(["g1"]),
      writeFact: (fact) => {
        writtenFacts.push(fact.text);
      },
      deleteFact: (id) => {
        deletedFacts.push(id);
      },
      summarizeCard: (card, summary) => {
        summarized.push(`${card.id}:${summary}`);
      },
      archiveCard: (id) => {
        archived.push(id);
      },
    });
    expect(result.status).toBe("completed");
    expect(result.factsKept).toBe(2);
    expect(result.factsDeduplicated).toBe(1);
    expect(result.factsDroppedUnsafe).toBe(2);
    expect(deletedFacts).toEqual(["f2", "f3", "f4", "f5"]);
    expect(writtenFacts.join("\n")).toContain("Favorite editor is vim.");
    expect(writtenFacts.join("\n").length).toBeLessThanOrEqual(2 * 240);
    expect(summarized).toEqual(["c1:Fix build", "c2:Goal linked work", "c4:Recent done"]);
    expect(archived).toEqual(["c1"]);
    self_no_secret: {
      expect(JSON.stringify(result)).not.toContain("sk-abcdefgh");
    }
  });

  it("stops immediately when owner input arrives mid-pass", async () => {
    let checks = 0;
    const archived: string[] = [];
    const result = await runDreamingPass({
      now: NIGHT,
      quietHours: { startHour: 1, endHour: 5 },
      ownerActive: () => {
        checks += 1;
        return checks > 1;
      },
      urgentGoalActive: () => false,
      facts: facts(),
      completedCards: cards(),
      archiveCard: (id) => {
        archived.push(id);
      },
    });
    expect(result).toMatchObject({ status: "skipped", reason: "owner input arrived" });
    expect(archived).toEqual([]);
  });

  it("bounds a pass and runs under the resource guard", async () => {
    const manyFacts = Array.from({ length: 20 }, (_, index) => ({
      id: `f${index}`,
      text: `unique fact ${index}`,
      updatedAt: index,
    }));
    let guarded = false;
    const result = await runDreamingPass({
      now: NIGHT,
      quietHours: { startHour: 1, endHour: 5 },
      ownerActive: () => false,
      urgentGoalActive: () => false,
      facts: manyFacts,
      completedCards: [],
      maxFactsPerPass: 5,
      withResourceGuard: async (run) => {
        guarded = true;
        return await run();
      },
    });
    expect(guarded).toBe(true);
    expect(result.factsKept).toBe(5);
    expect(result.bounded).toBe(true);
  });

  it("sanitizes fact text", () => {
    expect(sanitizeDreamingFact("  hello   world  ")).toBe("hello world");
    expect(sanitizeDreamingFact("password: hunter2")).toBeUndefined();
    expect(sanitizeDreamingFact("")).toBeUndefined();
  });
});


describe("dreaming quirks", () => {
  it("writes quirks and dedupes on a second pass", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "nightclaw-quirk-"));
    try {
      const written: string[] = [];
      const result = await runDreamingPass({
        now: NIGHT,
        quietHours: { startHour: 1, endHour: 5 },
        ownerActive: () => false,
        urgentGoalActive: () => false,
        facts: [
          { id: "q1", text: "Tests run with pnpm test", updatedAt: 1 },
          { id: "q2", text: "Favorite editor is vim", updatedAt: 2 },
        ],
        completedCards: [],
        writeQuirk: async (line) => {
          written.push(line);
          await appendDreamingQuirk(stateDir, line);
        },
        readQuirks: () => readDreamingQuirks(stateDir),
      });
      expect(result.quirks.length).toBeGreaterThanOrEqual(1);
      expect(written.length).toBe(result.quirks.length);
      const file = await readDreamingQuirks(stateDir);
      for (const line of written) {
        expect(file).toContain(line);
      }
      // second pass
      const result2 = await runDreamingPass({
        now: NIGHT,
        quietHours: { startHour: 1, endHour: 5 },
        ownerActive: () => false,
        urgentGoalActive: () => false,
        facts: [
          { id: "q1", text: "Tests run with pnpm test", updatedAt: 1 },
          { id: "q2", text: "Favorite editor is vim", updatedAt: 2 },
        ],
        completedCards: [],
        writeQuirk: async (line) => {
          written.push(line);
          await appendDreamingQuirk(stateDir, line);
        },
        readQuirks: () => readDreamingQuirks(stateDir),
      });
      // no duplicate added
      const file2 = await readDreamingQuirks(stateDir);
      expect(file2.length).toBe(file.length);
      expect(result2.quirks.length).toBe(0);
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true });
    }
  });
});
