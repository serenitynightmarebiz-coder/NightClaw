import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runNightclawRuntimeEntry } from "./nightclaw-runtime-entry.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("nightclaw runtime entry", () => {
  it("runs an experiment through the real runtime entry", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightclaw-runtime-"));
    tempDirs.push(dir);
    execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "pipe" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "pipe" });
    fs.writeFileSync(path.join(dir, "hello.txt"), "hello\n", "utf8");
    execFileSync("git", ["add", "hello.txt"], { cwd: dir, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "pipe" });

    const result = await runNightclawRuntimeEntry({
      repoDir: dir,
      apply: "printf 'changed' > hello.txt",
      test: "test -f hello.txt",
    });

    expect(result.ok).toBe(true);
    expect(result.worktreeRemoved).toBe(true);
  });
});

describe("nightclaw runtime entry validation", () => {
  it("requires an apply command", async () => {
    await expect(runNightclawRuntimeEntry({ test: "true" })).rejects.toThrow(
      /apply command is required/,
    );
  });

  it("requires a test command", async () => {
    await expect(runNightclawRuntimeEntry({ apply: "true" })).rejects.toThrow(
      /test command is required/,
    );
  });
});
