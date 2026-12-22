import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const scriptPath = fileURLToPath(new URL("../../scripts/nightclaw-trim.mjs", import.meta.url));
const root = () => mkdtempSync(join(tmpdir(), "nightclaw-trim-"));
const tempRoots: string[] = [];

function makeRoot(): string {
  const dir = root();
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function write(rootDir: string, relativePath: string, content: string): void {
  const target = join(rootDir, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function git(rootDir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
    cwd: rootDir,
    encoding: "utf8",
  });
}

function createRepo(manifestOverrides: Record<string, unknown> = {}): string {
  const rootDir = makeRoot();
  git(rootDir, "init", "-q");
  write(rootDir, "extensions/keep/index.ts", "export const keep = true;\n");
  write(rootDir, "extensions/keep/package.json", '{"name":"keep"}\n');
  write(rootDir, "extensions/remove-me/index.ts", "export const removed = true;\n");
  write(rootDir, "extensions/remove-me/package.json", '{"name":"remove-me"}\n');
  write(rootDir, "skills/keep-me/SKILL.md", "# keep\n");
  write(rootDir, "skills/drop-me/SKILL.md", "# drop\n");
  write(rootDir, "skills/not-a-skill/README.md", "# notes\n");
  write(rootDir, "docs/channels/page.md", "# channel\n");
  write(rootDir, "dist/app.js", "generated\n");
  const manifest = {
    schemaVersion: 1,
    keepExtensions: ["keep"],
    keepSkills: ["keep-me"],
    removePaths: ["docs/channels"],
    generatedPaths: ["dist"],
    ...manifestOverrides,
  };
  write(rootDir, "nightclaw.manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  git(rootDir, "add", ".");
  git(rootDir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
  return rootDir;
}

function runCli(rootDir: string, args: string[] = []) {
  return spawnSync(process.execPath, [scriptPath, "--root", rootDir, ...args], {
    cwd: rootDir,
    encoding: "utf8",
  });
}

function planPaths(rootDir: string, args: string[] = []): string[] {
  const result = runCli(rootDir, ["--json", ...args]);
  expect(result.status, result.stderr).toBe(0);
  return (JSON.parse(result.stdout) as { remove: Array<{ path: string }> }).remove.map((entry) => entry.path);
}

describe("nightclaw trim CLI", () => {
  it("dry run lists an unkept extension, an explicit path, and an unkept skill without deleting them", () => {
    const rootDir = createRepo();

    const paths = planPaths(rootDir);

    expect(paths).toContain("extensions/remove-me");
    expect(paths).toContain("docs/channels");
    expect(paths).toContain("skills/drop-me");
    expect(paths).not.toContain("extensions/keep");
    expect(paths).not.toContain("skills/keep-me");
    expect(paths).not.toContain("skills/not-a-skill");
    expect(paths).not.toContain("dist");
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
    expect(existsSync(join(rootDir, "docs/channels/page.md"))).toBe(true);
  });

  it("apply removes tracked paths and keeps generated paths", () => {
    const rootDir = createRepo();

    const result = runCli(rootDir, ["--apply"]);

    expect(result.status, result.stderr).toBe(0);
    expect(git(rootDir, "status", "--porcelain")).toContain("D  extensions/remove-me/index.ts");
    expect(existsSync(join(rootDir, "extensions/keep/index.ts"))).toBe(true);
    expect(existsSync(join(rootDir, "dist/app.js"))).toBe(true);
    expect(existsSync(join(rootDir, "skills/drop-me"))).toBe(false);
  });

  it("apply refuses an untracked file under a removal path before removing anything", () => {
    const rootDir = createRepo();
    write(rootDir, "extensions/remove-me/new.ts", "export const extra = true;\n");

    const result = runCli(rootDir, ["--apply"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("untracked-files:extensions/remove-me");
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
    expect(existsSync(join(rootDir, "docs/channels/page.md"))).toBe(true);
  });

  it("apply refuses a modified file under a removal path before removing anything", () => {
    const rootDir = createRepo();
    write(rootDir, "docs/channels/page.md", "# changed\n");

    const result = runCli(rootDir, ["--apply"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dirty-path:docs/channels");
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
  });

  it("rejects parent traversal and absolute paths", () => {
    const traversalRoot = createRepo({ removePaths: ["../outside"] });
    const outside = join(dirname(traversalRoot), "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "keep\n");

    const traversal = runCli(traversalRoot, ["--apply"]);

    expect(traversal.status).toBe(1);
    expect(traversal.stderr).toContain("unsafe-path:../outside");
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    rmSync(outside, { force: true, recursive: true });

    const absoluteRoot = createRepo({ removePaths: [resolve("docs/channels")] });
    const absolute = runCli(absoluteRoot, ["--apply"]);
    expect(absolute.status).toBe(1);
    expect(absolute.stderr).toContain("unsafe-path");
  });

  it("rejects a symlink removal path without changing its target", () => {
    const rootDir = createRepo();
    const target = makeRoot();
    write(target, "keep.txt", "keep\n");
    symlinkSync(target, join(rootDir, "docs", "link"));
    const manifest = JSON.parse(readFileSync(join(rootDir, "nightclaw.manifest.json"), "utf8"));
    manifest.removePaths = [...manifest.removePaths, "docs/link"];
    write(rootDir, "nightclaw.manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
    git(rootDir, "add", ".");
    git(rootDir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "symlink");

    const result = runCli(rootDir, ["--apply"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("symlink-not-allowed:docs/link");
    expect(existsSync(join(target, "keep.txt"))).toBe(true);
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
  });

  it("rejects a missing keep extension before removing anything", () => {
    const rootDir = createRepo({ keepExtensions: ["keep", "missing"] });

    const result = runCli(rootDir, ["--apply"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing-keep-extension:missing");
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
  });

  it("treats a directory with only an openclaw.plugin.json as an extension", () => {
    const rootDir = createRepo();
    write(rootDir, "extensions/manifest-only/openclaw.plugin.json", '{"id":"manifest-only"}\n');
    git(rootDir, "add", "extensions/manifest-only/openclaw.plugin.json");
    git(rootDir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "manifest-only extension");

    const paths = planPaths(rootDir);
    expect(paths).toContain("extensions/manifest-only");

    const result = runCli(rootDir, ["--apply"]);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(rootDir, "extensions/manifest-only"))).toBe(false);
    expect(existsSync(join(rootDir, "extensions/keep/index.ts"))).toBe(true);
  });

  it("with --generated removes generated paths and keeps retained tracked files", () => {
    const rootDir = createRepo();

    const result = runCli(rootDir, ["--apply", "--generated"]);

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(rootDir, "dist"))).toBe(false);
    expect(existsSync(join(rootDir, "extensions/keep/index.ts"))).toBe(true);
  });

  it("apply with --generated removes ignored node_modules artifacts inside a removed extension", () => {
    const rootDir = createRepo();
    write(rootDir, ".gitignore", "node_modules/\n");
    write(rootDir, "extensions/remove-me/node_modules/pkg/index.js", "generated\n");
    git(rootDir, "add", ".gitignore");
    git(rootDir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "ignore deps");

    const refused = runCli(rootDir, ["--apply"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("untracked-files:extensions/remove-me");
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);

    const applied = runCli(rootDir, ["--apply", "--generated"]);
    expect(applied.status, applied.stderr).toBe(0);
    expect(existsSync(join(rootDir, "extensions/remove-me"))).toBe(false);
    expect(existsSync(join(rootDir, "extensions/keep/index.ts"))).toBe(true);
  });

  it("apply with --generated still refuses an ignored file that is not a safe artifact", () => {
    const rootDir = createRepo();
    write(rootDir, ".gitignore", "local.secret\n");
    write(rootDir, "extensions/remove-me/local.secret", "not generated\n");
    git(rootDir, "add", ".gitignore");
    git(rootDir, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "ignore secret");

    const result = runCli(rootDir, ["--apply", "--generated"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("untracked-files:extensions/remove-me");
    expect(existsSync(join(rootDir, "extensions/remove-me/local.secret"))).toBe(true);
    expect(existsSync(join(rootDir, "extensions/remove-me/index.ts"))).toBe(true);
  });
});
