import { execSync } from "node:child_process";
import path from "node:path";
import { runNightclawExperiment } from "./nightclaw-experiment.js";

export type NightclawRuntimeEntryOptions = {
  repoDir?: string;
  baseRef?: string;
  apply?: string;
  test?: string;
  experimentId?: string;
};

export async function execGit(
  args: readonly string[],
  options: { cwd: string },
): Promise<{ stdout: string; stderr?: string; exitCode: number }> {
  try {
    const stdout = execSync(`git ${args.map((arg) => JSON.stringify(arg)).join(" ")}`, {
      cwd: options.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { stdout, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? String(error),
      exitCode: failure.status ?? 1,
    };
  }
}

export async function runNightclawRuntimeEntry(
  options: NightclawRuntimeEntryOptions = {},
): Promise<Awaited<ReturnType<typeof runNightclawExperiment>>> {
  const applyCommand = options.apply?.trim();
  const testCommand = options.test?.trim();
  if (!applyCommand) {
    throw new Error("nightclaw runtime entry: --apply command is required");
  }
  if (!testCommand) {
    throw new Error("nightclaw runtime entry: --test command is required");
  }
  return await runNightclawExperiment({
    repoDir: path.resolve(options.repoDir ?? process.cwd()),
    ...(options.baseRef ? { baseRef: options.baseRef } : {}),
    git: execGit,
    apply: async (worktreeDir) => {
      execSync(applyCommand, { cwd: worktreeDir, stdio: "inherit" });
      return undefined;
    },
    test: async (worktreeDir) => {
      try {
        execSync(testCommand, { cwd: worktreeDir, stdio: "pipe" });
        return [{ name: testCommand, ok: true }];
      } catch (error) {
        return [{ name: testCommand, ok: false, detail: String(error) }];
      }
    },
    ...(options.experimentId ? { experimentId: options.experimentId } : {}),
  });
}
