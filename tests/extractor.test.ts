import test from "node:test";
import assert from "node:assert/strict";
import { extractLearning } from "../src/core/extractor.js";
import { Thread } from "../src/core/domain.js";

const thread: Thread = {
  threadId: "t_oauth_callback",
  title: "How to fix OAuth callback in Next.js",
  createdAt: "2026-04-03T10:30:00+08:00",
  date: "2026-04-03",
  source: "codex-export",
  messages: [
    {
      role: "user",
      content: "How should I handle OAuth callback state validation in Next.js so I do not leak tokens?"
    },
    {
      role: "assistant",
      content:
        "Resolution: Validate the state value inside the callback route, bind it to the initiating session, and avoid long-lived token storage in localStorage.\nLearned:\n- OAuth callback state validation protects the authorization flow from CSRF.\n- Short-lived session storage is safer than long-lived localStorage for sensitive tokens.\nReview:\nQ: Why must an OAuth callback validate the state parameter?\nA: It confirms the callback belongs to the same auth flow and helps prevent CSRF.\nTags: oauth, nextjs, security"
    }
  ]
};

test("extractLearning returns structured learning signals", () => {
  const extraction = extractLearning(thread);

  assert.equal(extraction.threadId, "t_oauth_callback");
  assert.equal(extraction.worthRecording, true);
  assert.equal(extraction.reviewWorthyPoints.length, 1);
  assert.deepEqual(extraction.tags, ["oauth", "nextjs", "security"]);
  assert.match(extraction.resolution, /Validate the state value/);
});

test("extractLearning suppresses low-value transactional threads", () => {
  const transactional = extractLearning({
    threadId: "t_trivial_rename",
    title: "Rename a local variable",
    createdAt: "2026-04-03T18:15:00+08:00",
    date: "2026-04-03",
    source: "codex-export",
    messages: [
      { role: "user", content: "Can you rename temp to messageCount?" },
      { role: "assistant", content: "Resolution: Renamed the variable to messageCount." }
    ]
  });

  assert.equal(transactional.worthRecording, false);
});

test("extractLearning parses numbered learned sections", () => {
  const extraction = extractLearning({
    threadId: "t_numbered",
    title: "Numbered learned list",
    createdAt: "2026-04-03T18:15:00+08:00",
    date: "2026-04-03",
    source: "codex-export",
    messages: [
      { role: "user", content: "What did we learn?" },
      {
        role: "assistant",
        content:
          "Resolution: Learned a few auth lessons.\nLearned:\n1. 2FA reduces account takeover risk.\n2. 401 means the caller is unauthorized.\nReview:\nQ: What does 401 mean?\nA: The caller is unauthorized."
      }
    ]
  });

  assert.deepEqual(extraction.learnedPoints, [
    "2FA reduces account takeover risk.",
    "401 means the caller is unauthorized."
  ]);
});

test("extractLearning derives resolution from earlier assistant turns", () => {
  const extraction = extractLearning({
    threadId: "t_resolution",
    title: "Multi-turn resolution",
    createdAt: "2026-04-03T18:15:00+08:00",
    date: "2026-04-03",
    source: "codex-export",
    messages: [
      { role: "user", content: "How do I fix this?" },
      { role: "assistant", content: "Resolution: Reset the OAuth state and retry the callback flow." },
      { role: "assistant", content: "Glad that helped." }
    ]
  });

  assert.match(extraction.resolution, /Reset the OAuth state/);
});

test("extractLearning parses section bodies that begin on the next line", () => {
  const extraction = extractLearning({
    threadId: "t_multiline_section",
    title: "Multiline section",
    createdAt: "2026-04-03T18:15:00+08:00",
    date: "2026-04-03",
    source: "codex-export",
    messages: [
      { role: "user", content: "What changed?" },
      {
        role: "assistant",
        content:
          "Resolution:\nReset the OAuth state and retry the callback flow.\nTags:\noauth, security"
      }
    ]
  });

  assert.match(extraction.resolution, /Reset the OAuth state/);
  assert.deepEqual(extraction.tags, ["oauth", "security"]);
});
