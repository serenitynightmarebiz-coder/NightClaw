import { afterEach, expect, test } from "vitest";
import { isOwnerActiveWithin, recordOwnerMessage, resetOwnerActivityForTest } from "./owner-activity.js";

afterEach(() => resetOwnerActivityForTest());

test("owner active when owner messaged last", () => {
  const now = 1000;
  recordOwnerMessage(now);
  expect(isOwnerActiveWithin(5 * 60 * 1000, now + 1000)).toBe(true);
});

test("owner not active when no recent owner message", () => {
  expect(isOwnerActiveWithin(5 * 60 * 1000, 1000)).toBe(false);
});
