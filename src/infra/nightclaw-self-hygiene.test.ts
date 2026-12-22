import { describe, expect, it } from "vitest";
import { applySelfHygiene, planSelfHygiene } from "./nightclaw-self-hygiene.js";

const processes = [
  { pid: 10, name: "chrome", commandLine: "chrome --user-data-dir=/home/u/.openclaw/browser", ownedByNightclaw: true, orphaned: true },
  { pid: 11, name: "node", commandLine: "node unrelated-app.js", ownedByNightclaw: false, orphaned: true },
  { pid: 12, name: "llama-server", commandLine: "llama-server --model m.gguf", ownedByNightclaw: true, orphaned: false },
];

const tempFiles = [
  { path: "/tmp/nightclaw-build-1", ageMs: 2 * 24 * 60 * 60 * 1000, ownedByNightclaw: true },
  { path: "/tmp/nightclaw-fresh", ageMs: 1000, ownedByNightclaw: true },
  { path: "/home/u/.openclaw/state/db.sqlite", ageMs: 9 * 24 * 60 * 60 * 1000, ownedByNightclaw: true },
];

const logs = [
  { path: "/tmp/nightclaw.log", sizeBytes: 20 * 1024 * 1024 },
  { path: "/home/u/.openclaw/audit/audit.log", sizeBytes: 50 * 1024 * 1024 },
];

describe("nightclaw self hygiene", () => {
  it("does nothing destructive without owner-enabled cleanup and reports approval needs", async () => {
    const plan = planSelfHygiene({
      processes,
      tempFiles,
      logs,
      ownerEnabledCleanup: false,
    });
    expect(plan.ownerApprovalRequired).toBe(true);
    expect(plan.orphanProcessesToStop).toEqual([]);
    expect(plan.filesToRemove).toEqual([]);
    expect(plan.warnings.join("\n")).toContain("needs owner approval");
    expect(plan.warnings.join("\n")).toContain("kept unrelated orphan process 11");
  });

  it("cleans only NightClaw-owned stale caches, stray processes, and oversized logs", async () => {
    const plan = planSelfHygiene({
      processes,
      tempFiles,
      logs,
      ownerEnabledCleanup: true,
    });
    expect(plan.orphanProcessesToStop).toEqual([10]);
    expect(plan.filesToRemove).toEqual([
      { path: "/tmp/nightclaw-build-1", reason: "stale-temp" },
      { path: "/tmp/nightclaw.log", reason: "oversized-log", sizeBytes: 20 * 1024 * 1024 },
    ]);
    expect(plan.logsToRotate).toEqual(["/tmp/nightclaw.log"]);
    const stopped: number[] = [];
    const removed: string[] = [];
    const rotated: string[] = [];
    const applied = await applySelfHygiene(plan, {
      stopProcess: async (pid) => {
        stopped.push(pid);
      },
      removeFile: async (path) => {
        removed.push(path);
      },
      rotateLog: async (path) => {
        rotated.push(path);
      },
    });
    expect(applied.errors).toEqual([]);
    expect(stopped).toEqual([10]);
    expect(removed).toEqual(["/tmp/nightclaw-build-1"]);
    expect(rotated).toEqual(["/tmp/nightclaw.log"]);
  });

  it("keeps protected state, audit records, and unrelated processes out of cleanup", () => {
    const plan = planSelfHygiene({
      processes: [{ ...processes[1]! }],
      tempFiles,
      logs,
      ownerEnabledCleanup: true,
    });
    expect(plan.filesToRemove.some((entry) => entry.path.includes(".openclaw/state"))).toBe(false);
    expect(plan.filesToRemove.some((entry) => entry.path.includes("audit"))).toBe(false);
    expect(plan.orphanProcessesToStop).toEqual([]);
  });
});
