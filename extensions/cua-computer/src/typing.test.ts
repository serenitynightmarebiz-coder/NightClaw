import { describe, expect, it, vi } from "vitest";
import {
  resolveTyping,
  splitGraphemes,
  typeWithProfile,
  type ComputerTypingOptions,
} from "./typing.js";

function fakeDriver() {
  const typed: string[] = [];
  const keys: string[] = [];
  const driver = {
    typeText: vi.fn(async (text: string) => {
      typed.push(text);
      return { ok: true };
    }),
    pressKey: vi.fn(async (key: string) => {
      keys.push(key);
      return { ok: true };
    }),
  };
  return { driver, typed, keys };
}

function sequence(values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length]!;
}

async function run(
  text: string,
  typing: ComputerTypingOptions | undefined,
  options: { random?: () => number; signal?: AbortSignal } = {},
) {
  const { driver, typed, keys } = fakeDriver();
  const delays: number[] = [];
  const sleep = vi.fn(async (ms: number) => {
    delays.push(ms);
  });
  await typeWithProfile({
    driver,
    text,
    typing,
    sleep,
    ...(options.random ? { random: options.random } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return { driver, typed, keys, delays };
}

describe("human-like computer typing", () => {
  it("defaults to natural pacing and sends one grapheme at a time", async () => {
    const { typed, keys, delays } = await run("hello", undefined, {
      random: sequence([0.5]),
    });
    expect(typed).toEqual(["h", "e", "l", "l", "o"]);
    expect(keys).toEqual([]);
    // natural center is 50 wpm: 5 characters = 1 word => 240ms per character.
    expect(delays.slice(0, -1)).toEqual([240, 240, 240, 240]);
  });

  it.each([
    ["natural", 50, [40, 60]],
    ["fast", 80, [70, 90]],
    ["programmer", 70, [60, 80]],
    ["slow", 30, [25, 35]],
  ] as const)("%s profile stays inside its WPM range", async (profile, center, [min, max]) => {
    const fastestDelay = Math.round(60_000 / (max * 5));
    const slowestDelay = Math.round(60_000 / (min * 5));
    for (const random of [() => 0, () => 0.5, () => 1]) {
      const resolved = resolveTyping({ profile, jitter: false }, random);
      const delay = resolved.charDelayMs();
      expect(delay).toBeGreaterThanOrEqual(fastestDelay);
      expect(delay).toBeLessThanOrEqual(slowestDelay);
    }
    expect(resolveTyping({ profile, jitter: false }, () => 0.5).charDelayMs()).toBe(
      Math.round(60_000 / (center * 5)),
    );
  });

  it("adds punctuation, newline, and indentation pauses that fit the profile", async () => {
    const natural = await run("a, b\n  c", { profile: "natural" }, { random: () => 0.5 });
    const programmer = await run("a, b\n  c", { profile: "programmer" }, {
      random: () => 0.5,
    });
    const naturalBase = 60_000 / (55 * 5);
    const programmerBase = 60_000 / (75 * 5);
    const naturalTotal = natural.delays.reduce((sum, value) => sum + value, 0);
    const programmerExtra =
      programmer.delays.reduce((sum, value) => sum + value, 0) -
      programmerBase * 7;
    expect(naturalTotal).toBeGreaterThan(naturalBase * 7);
    // Programmer pauses on the comma, the newline, and the two indentation spaces.
    expect(programmerExtra).toBeGreaterThan(naturalTotal - naturalBase * 7);
    expect(programmer.delays.length).toBeGreaterThan(0);
  });

  it("accepts custom bounds and rejects out-of-range values", async () => {
    expect(resolveTyping({ profile: "custom", wpm: 10, jitter: false }).charDelayMs()).toBe(
      1200,
    );
    expect(resolveTyping({ profile: "custom", wpm: 200, jitter: false }).charDelayMs()).toBe(60);
    expect(() => resolveTyping({ profile: "custom" })).toThrow("typing.wpm is required");
    expect(() => resolveTyping({ profile: "custom", wpm: 9 })).toThrow("between 10 and 200");
    expect(() => resolveTyping({ profile: "custom", wpm: 201 })).toThrow(
      "between 10 and 200",
    );
    const custom = await run("a.b", { profile: "custom", wpm: 100, pauseMs: 500 }, {
      random: () => 0.5,
    });
    expect(custom.delays[1]).toBeGreaterThanOrEqual(1000);
  });

  it("uses one send and no delays for instant", async () => {
    const { driver, typed, delays } = await run("hello world", { profile: "instant" });
    expect(driver.typeText).toHaveBeenCalledOnce();
    expect(driver.typeText).toHaveBeenCalledWith("hello world", undefined);
    expect(typed).toEqual(["hello world"]);
    expect(delays).toEqual([]);
  });

  it("checks the abort signal before every character and delay", async () => {
    const aborted = new AbortController();
    aborted.abort(new Error("stop typing"));
    const stopped = fakeDriver();
    const sleep = vi.fn(async () => {});
    await expect(
      typeWithProfile({
        driver: stopped.driver,
        text: "hello",
        typing: { profile: "natural" },
        signal: aborted.signal,
        sleep,
      }),
    ).rejects.toThrow("stop typing");
    expect(stopped.driver.typeText).not.toHaveBeenCalled();

    const controller = new AbortController();
    const typed: string[] = [];
    const driver = {
      typeText: vi.fn(async (text: string) => {
        typed.push(text);
        if (typed.length === 2) {
          controller.abort(new Error("stop mid typing"));
        }
        return { ok: true };
      }),
      pressKey: vi.fn(async () => ({ ok: true })),
    };
    await expect(
      typeWithProfile({
        driver,
        text: "hello",
        typing: { profile: "fast" },
        signal: controller.signal,
        sleep: async () => {},
      }),
    ).rejects.toThrow("stop mid typing");
    expect(typed).toEqual(["h", "e"]);
  });

  it("never simulates mistakes unless the caller opts in", async () => {
    const off = await run("abc", { profile: "fast" }, { random: () => 0 });
    expect(off.keys).toEqual([]);
    expect(off.typed).toEqual(["a", "b", "c"]);

    const on = await run("abc", { profile: "fast", mistakes: true }, {
      random: () => 0,
    });
    expect(on.keys.length).toBeGreaterThan(0);
    expect(on.keys.every((key) => key === "backspace")).toBe(true);
    expect(on.typed[0]).toBe("b");
    expect(on.typed[1]).toBe("a");
  });

  it("splits text into user-perceived characters", async () => {
    expect(splitGraphemes("a👨‍👩‍👧‍👦b")).toEqual(["a", "👨‍👩‍👧‍👦", "b"]);
    const { typed } = await run("a👨‍👩‍👧‍👦b", { profile: "instant" });
    expect(typed).toEqual(["a👨‍👩‍👧‍👦b"]);
  });
});
