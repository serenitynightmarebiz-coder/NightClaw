import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryNoteTool } from "./memory-note-tool.js";

let root: string;
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("memory_note tool", () => {
  it("appends a timestamped note to memory/progress.md", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "memory-note-"));
    const tool = createMemoryNoteTool(root);
    await tool.execute("1", { note: "did step 1; left step 2" });
    const content = await fs.readFile(path.join(root, "memory", "progress.md"), "utf-8");
    expect(content).toContain("did step 1; left step 2");
  });
});
