import { describe, expect, it } from "vitest";
import type { LlamaCppHardware } from "./hardware.js";
import { preflightLocalHeretic, parseHereticProgress, buildHereticCommand } from "./heretic.js";

const GIB = 1024 ** 3;
const CATALOG_URL =
  "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf?download=true";

function host(memoryGiB: number): LlamaCppHardware {
  const bytes = memoryGiB * GIB;
  return {
    platform: "linux",
    arch: "x64",
    totalMemoryBytes: bytes,
    availableMemoryBytes: bytes,
    availableDiskBytes: 100 * GIB,
    availableRuntimeDiskBytes: 100 * GIB,
    sharedDisk: true,
    accelerator: { kind: "cpu", reason: "test" },
  };
}

const base = {
  hardware: host(16),
  ownerOptIn: true,
  pythonAvailable: true,
  hereticAvailable: true,
  baseModelUrl: CATALOG_URL,
  outputPath: "/tmp/out.gguf",
  tempDir: "/tmp/heretic-work",
};

describe("gated local Heretic", () => {
  it("never runs on a 4 GB host even with opt-in", () => {
    expect(preflightLocalHeretic({ ...base, hardware: host(4) })).toMatchObject({
      allowed: false,
      code: "low-memory-host",
    });
  });

  it("requires owner opt-in, Python, memory, and disk", () => {
    expect(preflightLocalHeretic({ ...base, ownerOptIn: false })).toMatchObject({
      allowed: false,
      code: "owner-opt-in-required",
    });
    expect(preflightLocalHeretic({ ...base, pythonAvailable: false })).toMatchObject({
      allowed: false,
      code: "python-missing",
    });
    expect(
      preflightLocalHeretic({ ...base, hardware: { ...host(16), availableMemoryBytes: 5 * GIB } }),
    ).toMatchObject({ allowed: false, code: "insufficient-memory" });
    expect(
      preflightLocalHeretic({ ...base, hardware: { ...host(16), availableDiskBytes: 4 * GIB } }),
    ).toMatchObject({ allowed: false, code: "insufficient-disk" });
  });

  it("allows only catalog downloads and uses an argument array without a shell", () => {
    expect(
      preflightLocalHeretic({ ...base, baseModelUrl: "https://example.com/model.gguf" }),
    ).toMatchObject({ allowed: false, code: "uncatalogued-download" });
    const result = preflightLocalHeretic(base);
    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error("expected allowed");
    }
    expect(result.command).toBe("heretic");
    expect(result.args).toContain("--model");
    expect(result.args).toContain("--save-directory");
    expect(result.args).toContain("--checkpoint-action");
    expect(result.args).toContain("--model-action");
    expect(result.args).toContain("save");
  });
});


describe("heretic adapter helpers", () => {
  it("parses progress lines", () => {
    expect(parseHereticProgress("[magenta]Running trial 3 of 10...[/]")).toEqual({
      trial: 3,
      total: 10,
      percent: 30,
    });
    expect(parseHereticProgress("no progress here")).toBeNull();
  });

  it("builds a heretic command with correct flags", () => {
    const cmd = buildHereticCommand({ model: "org/model", saveDirectory: "/tmp/out", nTrials: 5, hereticBin: "heretic" });
    expect(cmd.command).toBe("heretic");
    expect(cmd.args).toEqual(["--model", "org/model", "--save-directory", "/tmp/out", "--n-trials", "5", "--checkpoint-action", "continue", "--model-action", "save"]);
  });

  it("reports missing heretic clearly", () => {
    const result = preflightLocalHeretic({ ...base, hereticAvailable: false });
    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error("expected blocked");
    expect(result.code).toBe("heretic-missing");
  });
});

describe("heretic command and eof handling", () => {
  it("includes trial-index when set", () => {
    const cmd = buildHereticCommand({ model: "org/model", saveDirectory: "/tmp/out", nTrials: 3, trialIndex: 0 });
    expect(cmd.args).toContain("--trial-index");
    expect(cmd.args).toContain("0");
    expect(cmd.args).toContain("--save-directory");
    expect(cmd.args).toContain("--model-action");
  });
});
