import { describe, expect, it, vi } from "vitest";

const runExec = vi.hoisted(() => vi.fn(async () => ({ stdout: "ok", stderr: "" })));

vi.mock("../../process/exec.js", () => ({
  runExec,
}));

import { createNightclawTool } from "./nightclaw-tools.js";

describe("nightclaw tool", () => {
  it("runs the nightclaw CLI with action and args", async () => {
    runExec.mockClear();
    const tool = createNightclawTool();
    const result = await tool.execute("call-1", { action: "copywriting", args: ["summary"] });
    expect(runExec).toHaveBeenCalledWith("nightclaw", ["copywriting", "summary"], expect.any(Object));
    expect(result).toBeTruthy();
  });

  it("requires an action or args", async () => {
    const tool = createNightclawTool();
    await expect(tool.execute("call-2", {})).rejects.toThrow(/action or args are required/);
  });
});