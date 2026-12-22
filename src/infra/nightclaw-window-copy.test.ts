import { describe, expect, it } from "vitest";
import {
  copyTextBetweenWindows,
  extractTextFromWindowState,
  splitIntoWords,
  typingDelayMs,
} from "./nightclaw-window-copy.js";

describe("window copy typing", () => {
  it("extracts readable text from a window state object", () => {
    const text = extractTextFromWindowState({
      title: "Source",
      children: [{ text: "Hello world." }, { value: "Second line" }],
    });
    expect(text).toBe("Source Hello world. Second line");
  });

  it("splits text into words and computes a bounded typing delay", () => {
    expect(splitIntoWords("one two three")).toEqual(["one", "two", "three"]);
    expect(typingDelayMs(40)).toBeGreaterThan(0);
    expect(typingDelayMs(10)).toBeGreaterThanOrEqual(typingDelayMs(40));
  });

  it("types each source word into the target with delays", async () => {
    const typed: string[] = [];
    const sleeps: number[] = [];
    const result = await copyTextBetweenWindows({
      from: "source",
      to: "target",
      wordsPerMinute: 60,
      driver: {
        readText: async () => JSON.stringify({ text: "alpha beta" }),
        typeText: async (_windowId, text) => {
          typed.push(text);
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });
    expect(result.text).toBe("alpha beta");
    expect(result.words).toBe(2);
    expect(result.typedWords).toBe(2);
    expect(typed).toEqual(["alpha ", "beta "]);
    expect(sleeps).toHaveLength(2);
  });
});