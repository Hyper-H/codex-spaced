import test from "node:test";
import assert from "node:assert/strict";
import { generateCards } from "../src/core/cards.js";
import { LearningExtraction } from "../src/core/domain.js";

test("generateCards dedupes the same knowledge point across threads", () => {
  const base: LearningExtraction = {
    threadId: "t1",
    date: "2026-04-03",
    problem: "Problem A",
    resolution: "Resolution A",
    learnedPoints: ["SQLite is better for workflow state."],
    reviewWorthyPoints: [
      {
        question: "Why is SQLite a better system of record than plain JSON for this workflow?",
        answer: "It handles dedupe and retries safely."
      }
    ],
    worthRecording: true,
    tags: ["sqlite"]
  };

  const cards = generateCards([
    base,
    {
      ...base,
      threadId: "t2"
    }
  ]);

  assert.equal(cards.length, 1);
});

test("generateCards rejects context-dependent prompts", () => {
  const cards = generateCards([
    {
      threadId: "t-context",
      date: "2026-04-03",
      problem: "Problem",
      resolution: "Resolution",
      learnedPoints: ["Point"],
      reviewWorthyPoints: [
        {
          question: "This is about what?",
          answer: "A context-dependent answer."
        }
      ],
      worthRecording: true,
      tags: ["bad-card"]
    }
  ]);

  assert.equal(cards.length, 0);
});
