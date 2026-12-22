import { describe, expect, it } from "vitest";
import type { LlamaCppHardware } from "./hardware.js";
import { runLocalHeretic } from "./heretic-runner.js";

const GIB = 1024 ** 3;
function host(): LlamaCppHardware {
  return {
    platform: "linux",
    arch: "x64",
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 16 * GIB,
    availableDiskBytes: 100 * GIB,
    availableRuntimeDiskBytes: 100 * GIB,
    sharedDisk: true,
    accelerator: { kind: "cpu", reason: "test" },
  };
}

const CATALOG_URL =
  "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf?download=true";

describe("heretic runner eof handling", () => {
  it("reports EOFError output as failure", async () => {
    const result = await runLocalHeretic({
      hardware: host(),
      ownerOptIn: true,
      pythonAvailable: true,
      hereticAvailable: true,
      baseModelUrl: CATALOG_URL,
      outputPath: "/tmp/out.gguf",
      tempDir: "/tmp/heretic-work",
      execFileNoShell: async () => ({
        stdout: "",
        stderr: "EOFError: EOF when reading a line",
      }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.reason).toMatch(/EOFError/i);
  });
});
