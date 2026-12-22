import { describe, expect, it, vi } from "vitest";
import {
  assertActionCheckChanged,
  checkScreenChange,
  hashScreenImage,
  screenObservationFromPng,
} from "./action-check.js";

describe("action check", () => {
  it("reports changed when the observation hash differs", async () => {
    const before = hashScreenImage(Buffer.from("before"));
    const outcome = await checkScreenChange({
      beforeHash: before,
      observe: async () => ({ hash: hashScreenImage(Buffer.from("after")) }),
    });
    expect(outcome.status).toBe("changed");
    expect(() => assertActionCheckChanged(outcome)).not.toThrow();
  });

  it("polls until a delayed screen change appears", async () => {
    let calls = 0;
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    const outcome = await checkScreenChange({
      beforeHash: "a",
      observe: async () => {
        calls += 1;
        return { hash: calls < 3 ? "a" : "b" };
      },
      now: () => now,
      sleep,
      pollMs: 50,
      maxMs: 500,
    });
    expect(outcome).toMatchObject({ status: "changed", afterHash: "b", waitedMs: 100 });
    expect(calls).toBe(3);
  });

  it("stops with a blocker when the screen stays unchanged", async () => {
    const now = { value: 0 };
    const outcome = await checkScreenChange({
      beforeHash: "same",
      observe: async () => ({ hash: "same" }),
      now: () => now.value,
      sleep: async (ms) => {
        now.value += ms;
      },
      pollMs: 25,
      maxMs: 50,
    });
    expect(outcome.status).toBe("unchanged");
    expect(() => assertActionCheckChanged(outcome)).toThrow(
      /COMPUTER_BLOCKED: action check failed: the screen did not change; stopped instead of retrying blind/,
    );
  });

  it("reports ambiguous when no screen observation is available", async () => {
    const outcome = await checkScreenChange({
      beforeHash: "same",
      observe: async () => undefined,
      maxMs: 0,
    });
    expect(outcome).toMatchObject({ status: "ambiguous" });
    expect(() => assertActionCheckChanged(outcome)).toThrow(/ambiguous/);
  });

  it("aborts promptly during polling", async () => {
    const controller = new AbortController();
    const sleep = vi.fn(async () => {
      controller.abort(new Error("COMPUTER_ABORTED: stopped"));
    });
    await expect(
      checkScreenChange({
        beforeHash: "same",
        observe: async () => ({ hash: "same" }),
        signal: controller.signal,
        sleep,
        pollMs: 10,
        maxMs: 1_000,
      }),
    ).rejects.toThrow("COMPUTER_ABORTED: stopped");
  });

  it("hashes PNG bytes into a stable observation", () => {
    const png = Buffer.from("png-bytes");
    const first = screenObservationFromPng(png);
    const second = screenObservationFromPng(png);
    expect(first.hash).toBe(second.hash);
    expect(first.hash).toBe(hashScreenImage(png));
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
