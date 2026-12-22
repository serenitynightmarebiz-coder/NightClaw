import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { isDisplayLocked } from "./action-pacing.js";

const hasXvfb = (() => {
  try {
    for (const entry of fs.readdirSync("/proc")) {
      if (!/^\d+$/u.test(entry)) {
        continue;
      }
      const commandLine = fs
        .readFileSync(`/proc/${entry}/cmdline`, "utf8")
        .replace(/\u0000/gu, " ");
      if (/\bXvfb\b/u.test(commandLine)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
})();

describe.skipIf(!hasXvfb)("Xvfb host validation", () => {
  it("treats an Xvfb display as unlocked", () => {
    expect(isDisplayLocked({ desktopUnlocked: false })).toBe(false);
  });
});