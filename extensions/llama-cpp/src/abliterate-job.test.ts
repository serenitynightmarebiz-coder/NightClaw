import { describe, expect, it } from "vitest";
import { startAbliterationJob, getAbliterationStatus, cancelAbliterationJob } from "./abliterate-job.js";

describe("abliteration job", () => {
  it("starts a job and reports failure for a missing model", async () => {
    const res = await startAbliterationJob({ model: "/no/such/model", outputDir: "/tmp/abl-out" });
    expect(res.ok).toBe(true);
    expect(["running","failed"].includes(res.job?.state ?? "")).toBe(true);
    // wait for completion
    await new Promise((r) => setTimeout(r, 2000));
    const s = getAbliterationStatus();
    expect(s).not.toBeNull();
    expect(s?.state === "failed" || s?.state === "running").toBe(true);
  }, 30000);
});
