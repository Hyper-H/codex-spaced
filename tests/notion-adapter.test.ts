import test from "node:test";
import assert from "node:assert/strict";
import { NotionAdapter } from "../src/adapters/notion/client.js";

function okJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

test("NotionAdapter validates required schemas", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const adapter = new NotionAdapter({
    apiKey: "test",
    dailyDatabaseId: "daily-db",
    cardsDatabaseId: "cards-db",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("daily-db")) {
        return okJson({
          properties: {
            Title: { type: "title" },
            Date: { type: "date" },
            Summary: { type: "rich_text" },
            Topics: { type: "multi_select" },
            "Key Learnings": { type: "rich_text" },
            "Threads Count": { type: "number" },
            "Generated At": { type: "date" }
          }
        });
      }

      return okJson({
        properties: {
          Title: { type: "title" },
          Question: { type: "rich_text" },
          Answer: { type: "rich_text" },
          "Key Points": { type: "rich_text" },
          Tags: { type: "multi_select" },
          "Source Thread ID": { type: "rich_text" },
          "Source Date": { type: "date" },
          "Review Stage": { type: "number" },
          "Last Reviewed At": { type: "date" },
          "Next Review At": { type: "date" },
          Difficulty: { type: "select", select: { options: [{ name: "good" }, { name: "easy" }, { name: "hard" }, { name: "forgot" }] } },
          Status: { type: "status", status: { options: [{ name: "Active" }, { name: "Suspended" }] } }
        }
      });
    }
  });

  await adapter.validateSchemas();
  assert.equal(calls.length, 2);
});

test("NotionAdapter emits POST and PATCH request shapes", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const adapter = new NotionAdapter({
    apiKey: "test",
    dailyDatabaseId: "daily-db",
    cardsDatabaseId: "cards-db",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("/databases/")) {
        return okJson({
          properties: {
            Title: { type: "title" },
            Date: { type: "date" },
            Summary: { type: "rich_text" },
            Topics: { type: "multi_select" },
            "Key Learnings": { type: "rich_text" },
            "Threads Count": { type: "number" },
            "Generated At": { type: "date" },
            Question: { type: "rich_text" },
            Answer: { type: "rich_text" },
            "Key Points": { type: "rich_text" },
            Tags: { type: "multi_select" },
            "Source Thread ID": { type: "rich_text" },
            "Source Date": { type: "date" },
            "Review Stage": { type: "number" },
            "Last Reviewed At": { type: "date" },
            "Next Review At": { type: "date" },
            Difficulty: { type: "select", select: { options: [{ name: "good" }, { name: "easy" }, { name: "hard" }, { name: "forgot" }] } },
            Status: { type: "status", status: { options: [{ name: "Active" }, { name: "Suspended" }] } }
          }
        });
      }
      return okJson({ id: "page-123" });
    }
  });

  await adapter.validateSchemas();
  await adapter.syncDailySummary(
    {
      date: "2026-04-03",
      title: "Daily Learning Log - 2026-04-03",
      summary: "Summary",
      topics: ["oauth"],
      keyLearnings: ["State validation"],
      problemsSolved: ["Problem"],
      weakPoints: ["Question"],
      reviewSuggestions: ["Review"],
      threadsCount: 1,
      generatedAt: "2026-04-03T00:00:00.000Z"
    },
    null
  );
  await adapter.syncCard(
    {
      cardId: "card_1",
      canonicalKey: "why",
      question: "Why?",
      answer: "Because.",
      keyPoints: ["Point"],
      tags: ["tag"],
      sourceThreadId: "thread",
      sourceThreadIds: ["thread"],
      firstLearnedAt: "2026-04-03",
      reviewStage: 0,
      lastReviewedAt: null,
      nextReviewAt: "2026-04-04",
      difficulty: "good",
      status: "active"
    },
    "page-123"
  );

  const postCall = calls.find((call) => call.init?.method === "POST");
  const patchCall = calls.find((call) => call.init?.method === "PATCH");

  assert.ok(postCall);
  assert.ok(String(postCall.url).includes("/pages"));
  assert.match(String(postCall.init?.body), /daily-db/);
  assert.ok(patchCall);
  assert.ok(String(patchCall.url).includes("/pages/page-123"));
  assert.match(String(patchCall.init?.body), /Question/);
});

test("NotionAdapter rejects incorrect property types during schema validation", async () => {
  const adapter = new NotionAdapter({
    apiKey: "test",
    dailyDatabaseId: "daily-db",
    cardsDatabaseId: "cards-db",
    fetchImpl: async (url) => {
      if (String(url).includes("daily-db")) {
        return okJson({
          properties: {
            Title: { type: "rich_text" },
            Date: { type: "date" },
            Summary: { type: "rich_text" },
            Topics: { type: "multi_select" },
            "Key Learnings": { type: "rich_text" },
            "Threads Count": { type: "number" },
            "Generated At": { type: "date" }
          }
        });
      }

      return okJson({
        properties: {
          Title: { type: "title" },
          Question: { type: "rich_text" },
          Answer: { type: "rich_text" },
          "Key Points": { type: "rich_text" },
          Tags: { type: "multi_select" },
          "Source Thread ID": { type: "rich_text" },
          "Source Date": { type: "date" },
          "Review Stage": { type: "number" },
          "Last Reviewed At": { type: "date" },
          "Next Review At": { type: "date" },
          Difficulty: { type: "select" },
          Status: { type: "status" }
        }
      });
    }
  });

  await assert.rejects(() => adapter.validateSchemas(), /incorrect property types/);
});

test("NotionAdapter rejects missing required status option names", async () => {
  const adapter = new NotionAdapter({
    apiKey: "test",
    dailyDatabaseId: "daily-db",
    cardsDatabaseId: "cards-db",
    fetchImpl: async (url) => {
      if (String(url).includes("daily-db")) {
        return okJson({
          properties: {
            Title: { type: "title" },
            Date: { type: "date" },
            Summary: { type: "rich_text" },
            Topics: { type: "multi_select" },
            "Key Learnings": { type: "rich_text" },
            "Threads Count": { type: "number" },
            "Generated At": { type: "date" }
          }
        });
      }

      return okJson({
        properties: {
          Title: { type: "title" },
          Question: { type: "rich_text" },
          Answer: { type: "rich_text" },
          "Key Points": { type: "rich_text" },
          Tags: { type: "multi_select" },
          "Source Thread ID": { type: "rich_text" },
          "Source Date": { type: "date" },
          "Review Stage": { type: "number" },
          "Last Reviewed At": { type: "date" },
          "Next Review At": { type: "date" },
          Difficulty: { type: "select" },
          Status: { type: "status", status: { options: [{ name: "Not started" }, { name: "Done" }] } }
        }
      });
    }
  });

  await assert.rejects(() => adapter.validateSchemas(), /missing required status options/);
});
