import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type GitRunResult = { stdout: string; stderr?: string; exitCode: number };

export type NightclawGitRunner = (
  args: readonly string[],
  options: { cwd: string },
) => Promise<GitRunResult>;

export type ExperimentTestResult = {
  name: string;
  ok: boolean;
  detail?: string;
};

export type NightclawExperimentResult = {
  ok: boolean;
  experimentId: string;
  sourceCommit: string;
  targetCommit: string;
  worktreeDir: string;
  worktreeRemoved: boolean;
  diff: string;
  tests: ExperimentTestResult[];
  lesson?: string;
  result: "ready-for-owner-review" | "discarded";
  workboardNote: string;
};

export type NightclawExperimentParams = {
  repoDir: string;
  experimentId?: string;
  baseRef?: string;
  worktreeRoot?: string;
  git: NightclawGitRunner;
  apply: (worktreeDir: string) => Promise<{ messy?: boolean; note?: string } | void>;
  test: (worktreeDir: string) => Promise<ExperimentTestResult[]>;
  signal?: AbortSignal;
};

function shortLesson(lines: Array<string | undefined>): string {
  return lines
    .filter((line): line is string => typeof line === "string")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join("\n");
}

function assertCleanContext(value: string, label: string): void {
  if (!value.trim() || value.includes("\0")) {
    throw new Error(`nightclaw experiment: invalid ${label}`);
  }
}

export async function runNightclawExperiment(
  params: NightclawExperimentParams,
): Promise<NightclawExperimentResult> {
  assertCleanContext(params.repoDir, "repoDir");
  const experimentId =
    params.experimentId?.replace(/[^A-Za-z0-9._-]/gu, "-") ?? `exp-${crypto.randomBytes(4).toString("hex")}`;
  const repoDir = path.resolve(params.repoDir);
  const git = async (args: readonly string[], cwd = repoDir): Promise<GitRunResult> => {
    if (params.signal?.aborted) {
      throw new Error("nightclaw experiment: aborted");
    }
    return await params.git(args, { cwd });
  };
  const mustGit = async (args: readonly string[], cwd = repoDir): Promise<string> => {
    const result = await git(args, cwd);
    if (result.exitCode !== 0) {
      throw new Error(`nightclaw experiment: git ${args[0] ?? ""} failed: ${result.stderr ?? result.stdout}`);
    }
    return result.stdout.trim();
  };
  const sourceCommit = await mustGit(["rev-parse", "HEAD"]);
  const targetRef = params.baseRef ?? "HEAD";
  const targetCommit = await mustGit(["rev-parse", targetRef]);
  const worktreeDir = path.join(
    params.worktreeRoot ?? os.tmpdir(),
    `nightclaw-experiment-${experimentId}-${crypto.randomBytes(3).toString("hex")}`,
  );
  await fs.mkdir(path.dirname(worktreeDir), { recursive: true });
  await mustGit(["worktree", "add", "--detach", worktreeDir, targetCommit]);

  let tests: ExperimentTestResult[] = [];
  let lesson: string | undefined;
  let messy = false;
  let diff = "";
  let ok = false;
  try {
    const applied = await params.apply(worktreeDir);
    messy = applied !== undefined && applied.messy === true;
    const applyNote = applied && applied.note ? applied.note : undefined;
    if (!messy) {
      tests = await params.test(worktreeDir);
    }
    diff = (await git(["diff", "--no-color"], worktreeDir)).stdout;
    const failed = tests.filter((entry) => !entry.ok);
    ok = !messy && failed.length === 0;
    if (!ok) {
      lesson = shortLesson([
        messy ? "approach became messy; discarded the worktree" : "tests failed in the shadow worktree",
        ...failed.slice(0, 2).map((entry) => `${entry.name}: ${entry.detail ?? "failed"}`),
        applyNote,
      ]);
    }
  } catch (error) {
    ok = false;
    lesson = shortLesson([
      `experiment failed: ${error instanceof Error ? error.message : String(error)}`,
      "worktree removed without touching the source checkout",
    ]);
    try {
      diff = (await git(["diff", "--no-color"], worktreeDir)).stdout;
    } catch {
      diff = "";
    }
  } finally {
    await git(["worktree", "remove", "--force", worktreeDir]).catch(() => undefined);
    await git(["worktree", "prune"]).catch(() => undefined);
    await fs.rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const worktreeRemoved = !(await fs
    .stat(worktreeDir)
    .then(() => true)
    .catch(() => false));
  const workboardNote = [
    `experiment ${experimentId}`,
    `source commit: ${sourceCommit}`,
    `target commit: ${targetCommit}`,
    `tests: ${tests.length === 0 ? "none" : tests.map((entry) => `${entry.name}=${entry.ok ? "pass" : "fail"}`).join(", ")}`,
    `result: ${ok ? "ready for owner review (worktree removed, diff kept)" : "discarded"}`,
    ...(lesson ? [`lesson: ${lesson}`] : []),
  ].join("\n");

  return {
    ok,
    experimentId,
    sourceCommit,
    targetCommit,
    worktreeDir,
    worktreeRemoved,
    diff: ok ? diff : "",
    tests,
    ...(lesson ? { lesson } : {}),
    result: ok ? "ready-for-owner-review" : "discarded",
    workboardNote,
  };
}
