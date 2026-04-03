import test from "node:test";
import assert from "node:assert/strict";
import { advanceStage, scheduleNextReview } from "../src/core/scheduler.js";

test("scheduleNextReview uses the fixed MVP interval ladder", () => {
  assert.equal(scheduleNextReview("2026-04-03", 0), "2026-04-04");
  assert.equal(scheduleNextReview("2026-04-03", 1), "2026-04-05");
  assert.equal(scheduleNextReview("2026-04-03", 5), "2026-05-03");
});

test("advanceStage respects grade semantics", () => {
  assert.equal(advanceStage(0, "good"), 1);
  assert.equal(advanceStage(2, "easy"), 4);
  assert.equal(advanceStage(3, "hard"), 3);
  assert.equal(advanceStage(4, "forgot"), 0);
});
