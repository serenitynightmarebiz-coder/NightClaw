import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runNightclawExperiment, type NightclawGitRunner } from "./nightclaw-experiment.js";

function worktreeRoot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nightclaw-exp-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeGit(log: string[][], options: { failTest?: boolean } = {}): NightclawGitRunner {
  return async (args, { cwd }) => {
    log.push([...args]);
    const [command] = args;
    if (command === "rev-parse") {
      return { stdout: args[1] === "main" ? "target-sha\n" : "source-sha\n", exitCode: 0 };
    }
    if (command === "worktree" && args[1] === "add") {
      mkdirSync(args[3]!, { recursive: true });
      writeFileSync(path.join(args[3]!, "file.txt"), "original\n");
      return { stdout: "", exitCode: 0 };
    }
    if (command === "diff") {
      return { stdout: "diff --git a/file.txt b/file.txt\n+changed\n", exitCode: 0 };
    }
    if (command === "worktree" && args[1] === "remove") {
      rmSync(args[3]!, { recursive: true, force: true });
      return { stdout: "", exitCode: 0 };
    }
    if (command === "worktree" && args[1] === "prune") {
      return { stdout: "", exitCode: 0 };
    }
    void cwd;
    return { stdout: "", exitCode: 0 };
  };
}

describe("nightclaw shadow workspace", () => {
  it("runs an experiment in a temporary worktree and returns an owner-reviewable diff", async () => {
    const log: string[][] = [];
    const root = worktreeRoot();
    let appliedIn: string | undefined;
    const result = await runNightclawExperiment({
      repoDir: "/repo",
      experimentId: "refactor-1",
      baseRef: "main",
      worktreeRoot: root,
      git: fakeGit(log),
      apply: async (worktreeDir) => {
        appliedIn = worktreeDir;
        writeFileSync(path.join(worktreeDir, "file.txt"), "changed\n");
        return undefined;
      },
      test: async () => [{ name: "unit", ok: true }],
    });
    expect(result.ok).toBe(true);
    expect(result.result).toBe("ready-for-owner-review");
    expect(result.sourceCommit).toBe("source-sha");
    expect(result.targetCommit).toBe("target-sha");
    expect(result.diff).toContain("+changed");
    expect(result.tests).toEqual([{ name: "unit", ok: true }]);
    expect(appliedIn).toContain("nightclaw-experiment-refactor-1-");
    expect(result.worktreeDir).toBe(appliedIn);
    expect(appliedIn).not.toContain("/repo");
    expect(result.worktreeRemoved).toBe(true);
    expect(existsSync(result.worktreeDir)).toBe(false);
    expect(log.some(([command, action]) => command === "worktree" && action === "remove")).toBe(true);
    expect(result.workboardNote).toContain("source commit: source-sha");
    expect(result.workboardNote).toContain("tests: unit=pass");
  });

  it("removes a messy or failing worktree and keeps only a short lesson", async () => {
    const root = worktreeRoot();
    const result = await runNightclawExperiment({
      repoDir: "/repo",
      experimentId: "messy",
      worktreeRoot: root,
      git: fakeGit([]),
      apply: async () => ({ messy: true, note: "too many files changed" }),
      test: async () => [],
    });
    expect(result.ok).toBe(false);
    expect(result.result).toBe("discarded");
    expect(result.diff).toBe("");
    expect(result.lesson?.split("\n").length).toBeLessThanOrEqual(3);
    expect(result.lesson).toContain("messy");
    expect(result.worktreeRemoved).toBe(true);
    expect(result.workboardNote).toContain("result: discarded");
  });

  it("records failing tests in the lesson and never returns the diff", async () => {
    const root = worktreeRoot();
    const result = await runNightclawExperiment({
      repoDir: "/repo",
      experimentId: "fails",
      worktreeRoot: root,
      git: fakeGit([]),
      apply: async () => undefined,
      test: async () => [{ name: "typecheck", ok: false, detail: "TS2322" }],
    });
    expect(result.ok).toBe(false);
    expect(result.diff).toBe("");
    expect(result.lesson).toContain("typecheck: TS2322");
    expect(result.worktreeRemoved).toBe(true);
  });

  it("cleans up and reports a failed experiment when apply throws", async () => {
    const root = worktreeRoot();
    const result = await runNightclawExperiment({
      repoDir: "/repo",
      experimentId: "throws",
      worktreeRoot: root,
      git: fakeGit([]),
      apply: async () => {
        throw new Error("patch conflict");
      },
      test: async () => [],
    });
    expect(result.ok).toBe(false);
    expect(result.lesson).toContain("patch conflict");
    expect(result.worktreeRemoved).toBe(true);
    // The caller's directory for the experiment root still exists, but the worktree is gone.
    expect(() => mkdirSync(path.join(root, "still-writable"))).not.toThrow();
  });
});
