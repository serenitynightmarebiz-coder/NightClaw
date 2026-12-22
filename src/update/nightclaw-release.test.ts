import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  atomicSwitchCurrent,
  checkNightclawChangePaths,
  confirmNightclawBootHealthy,
  NightclawProtectedPathError,
  publishNightclawRelease,
  readNightclawCurrentRelease,
  recoverNightclawBootLoop,
  rollbackNightclawRelease,
  snapshotNightclawState,
  stageNightclawRelease,
  assertNightclawChangeAllowed,
} from "./nightclaw-release.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function tempInstall() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nightclaw-release-"));
  roots.push(root);
  const build = path.join(root, "build-new");
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(path.join(build, "server.js"), "console.log('new');\n");
  const oldBuild = path.join(root, "build-old");
  await fs.mkdir(oldBuild, { recursive: true });
  await fs.writeFile(path.join(oldBuild, "server.js"), "console.log('old');\n");
  return { root, installRoot: path.join(root, "install"), build, oldBuild };
}

describe("nightclaw self-code release helper", () => {
  it("refuses protected safety paths without owner approval", () => {
    expect(checkNightclawChangePaths(["src/gateway/auth.ts", "src/agents/foo.ts"])).toEqual({
      allowed: false,
      protectedPaths: ["src/gateway/auth.ts"],
      invalidPaths: [],
    });
    expect(() => assertNightclawChangeAllowed(["src/gateway/auth.ts"])).toThrow(
      NightclawProtectedPathError,
    );
    expect(() =>
      assertNightclawChangeAllowed(["src/gateway/auth.ts"], { ownerApproved: true }),
    ).not.toThrow();
    expect(checkNightclawChangePaths(["src/agents/foo.ts"]).allowed).toBe(true);
    expect(checkNightclawChangePaths(["../outside.ts", "/etc/passwd"]).invalidPaths).toEqual([
      "../outside.ts",
      "/etc/passwd",
    ]);
    expect(() => assertNightclawChangeAllowed(["nightclaw.manifest.json"])).toThrow(
      NightclawProtectedPathError,
    );
    expect(() => assertNightclawChangeAllowed(["scripts/nightclaw-trim.mjs"])).toThrow(
      NightclawProtectedPathError,
    );
  });

  it("stages a release in a new directory and rejects traversal ids", async () => {
    const { installRoot, build } = await tempInstall();
    const release = await stageNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "2026.12.20-1",
      now: 100,
    });
    expect(await fs.readFile(path.join(release.dir, "server.js"), "utf8")).toContain("new");
    expect(JSON.parse(await fs.readFile(path.join(release.dir, "nightclaw-release.json"), "utf8"))).toEqual({
      id: "2026.12.20-1",
      createdAt: 100,
    });
    await expect(
      stageNightclawRelease({ installRoot, buildDir: build, releaseId: "../escape" }),
    ).rejects.toThrow("Invalid release id");
    await expect(
      stageNightclawRelease({ installRoot, buildDir: build, releaseId: "2026.12.20-1" }),
    ).rejects.toThrow("already exists");
  });

  it("refuses to replace a non-managed live current directory", async () => {
    const { installRoot, build } = await tempInstall();
    await stageNightclawRelease({ installRoot, buildDir: build, releaseId: "r1" });
    await fs.mkdir(path.join(installRoot, "current"), { recursive: true });
    await expect(atomicSwitchCurrent(installRoot, "r1")).rejects.toThrow("refusing to overwrite");
  });

  it("switches current only after the isolated health check passes", async () => {
    const { installRoot, build, oldBuild } = await tempInstall();
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");
    const restart = vi.fn(async () => {});
    const contexts: Array<{ releaseDir: string; port: number; stateDir: string }> = [];

    const failed = await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async (context) => {
        contexts.push({ releaseDir: context.releaseDir, port: context.port, stateDir: context.stateDir });
        return { ok: false, error: "port closed" };
      },
      supervisor: { restart },
    });

    expect(failed).toMatchObject({ ok: false, stage: "health", error: "port closed" });
    expect(await readNightclawCurrentRelease(installRoot)).toBe("r1");
    expect(restart).not.toHaveBeenCalled();
    expect(contexts[0]).toEqual({
      releaseDir: path.join(installRoot, "releases", "r2"),
      port: 18790,
      stateDir: path.join(installRoot, ".nightclaw-health", "r2"),
    });

    const ok = await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart },
      now: 5_000,
    });
    expect(ok).toMatchObject({ ok: true, releaseId: "r2", previousReleaseId: "r1", healthPort: 18790 });
    expect(await readNightclawCurrentRelease(installRoot)).toBe("r2");
    expect(restart).toHaveBeenCalledWith("r2");
    expect(
      JSON.parse(await fs.readFile(path.join(installRoot, ".nightclaw-boot-pending.json"), "utf8")),
    ).toMatchObject({ releaseId: "r2", previousReleaseId: "r1", startedAt: 5_000 });
    expect(await confirmNightclawBootHealthy({ installRoot, now: 5_000 + 59_999 })).toEqual({
      cleared: false,
    });
    expect(await confirmNightclawBootHealthy({ installRoot, now: 5_000 + 60_000 })).toEqual({
      cleared: true,
    });
  });

  it("rolls back current and restarts the previous release when startup fails", async () => {
    const { installRoot, build, oldBuild } = await tempInstall();
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");
    const restart = vi.fn(async (releaseId: string) => {
      if (releaseId === "r2") {
        throw new Error("startup crashed");
      }
    });

    const result = await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart },
    });

    expect(result).toMatchObject({ ok: false, stage: "startup", rolledBack: true });
    expect(await readNightclawCurrentRelease(installRoot)).toBe("r1");
    expect(restart.mock.calls.map((call) => call[0])).toEqual(["r2", "r1"]);
    await expect(
      fs.stat(path.join(installRoot, ".nightclaw-boot-pending.json")),
    ).rejects.toThrow();
  });

  it("snapshots state before the switch and cites the backup folder", async () => {
    const { root, installRoot, build, oldBuild } = await tempInstall();
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");
    const db = path.join(root, "workboard.sqlite");
    await fs.writeFile(db, "cards-v1");

    const result = await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart: async () => {} },
      snapshotSources: [db],
      now: 42,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected ok");
    }
    expect(result.backupDir).toBe(path.join(installRoot, "backups", "42-before-r2"));
    const copied = await fs.readdir(result.backupDir!);
    expect(copied).toEqual(["0-workboard.sqlite"]);
    expect(await fs.readFile(path.join(result.backupDir!, copied[0]!), "utf8")).toBe("cards-v1");
  });

  it("recovers from a boot loop when the process exits while boot-pending exists", async () => {
    const { installRoot, build, oldBuild } = await tempInstall();
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");
    await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart: async () => {} },
      now: 100,
    });
    const restart = vi.fn(async () => {});

    expect(
      await recoverNightclawBootLoop({
        installRoot,
        processExited: false,
        supervisor: { restart },
      }),
    ).toEqual({ recovered: false, reason: "process is still running" });
    expect(
      await recoverNightclawBootLoop({
        installRoot,
        processExited: true,
        supervisor: { restart },
      }),
    ).toEqual({ recovered: true, restoredReleaseId: "r1" });
    expect(await readNightclawCurrentRelease(installRoot)).toBe("r1");
    expect(restart).toHaveBeenCalledWith("r1");
  });

  it("supports an explicit rollback and reports when none is possible", async () => {
    const { installRoot, build, oldBuild } = await tempInstall();
    expect(await rollbackNightclawRelease({ installRoot, supervisor: { restart: async () => {} } })).toEqual({
      rolledBack: false,
      reason: "no previous release to restore",
    });
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");
    await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart: async () => {} },
      now: 1,
    });
    const restart = vi.fn(async () => {});
    const result = await rollbackNightclawRelease({ installRoot, supervisor: { restart } });
    expect(result).toEqual({ rolledBack: true, activeReleaseId: "r1" });
    expect(restart).toHaveBeenCalledWith("r1");
  });

  it("snapshot helper skips missing sources", async () => {
    const { root } = await tempInstall();
    const result = await snapshotNightclawState({
      installRoot: path.join(root, "snap"),
      releaseId: "r1",
      sources: [path.join(root, "missing.json")],
      now: 1,
    });
    expect(result.copied).toEqual([]);
  });
});
