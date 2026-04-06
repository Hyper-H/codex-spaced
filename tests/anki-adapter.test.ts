import test from "node:test";
import assert from "node:assert/strict";
import { ANKI_DEFAULTS, AnkiAdapter } from "../src/adapters/anki/client.js";
import { Card } from "../src/core/domain.js";

function okResult(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ result, error: null }), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function sampleCard(overrides: Partial<Card> = {}): Card {
  return {
    cardId: "card_1",
    canonicalKey: "why use sqlite",
    question: "Why use SQLite?",
    answer: "Because it is local-first.",
    keyPoints: ["Simple local state", "Portable file"],
    tags: ["sqlite", "storage"],
    sourceThreadId: "thread_1",
    sourceThreadIds: ["thread_1", "thread_2"],
    firstLearnedAt: "2026-04-06",
    reviewStage: 0,
    lastReviewedAt: null,
    nextReviewAt: "2026-04-07",
    difficulty: "good",
    status: "active",
    ...overrides
  };
}

test("AnkiAdapter validates default deck, model, and required fields", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const adapter = new AnkiAdapter({
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action?: string; params?: Record<string, unknown> };
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  await adapter.validateDeckAndModel();
  assert.equal(calls.length, 3);
});

test("AnkiAdapter emits addNote for new cards and returns note/card ids", async () => {
  const calls: Array<{ action: string; params?: Record<string, unknown> }> = [];
  const adapter = new AnkiAdapter({
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
      calls.push(payload);
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      if (payload.action === "addNote") {
        return okResult(42);
      }
      if (payload.action === "notesInfo") {
        return okResult([
          {
            noteId: 42,
            cards: [1001, 1002],
            fields: {
              Question: { value: "Why use SQLite?" },
              Answer: { value: "Because it is local-first." }
            },
            tags: ["sqlite", "storage"]
          }
        ]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  const result = await adapter.syncCard(sampleCard(), null);
  assert.equal(result.remoteId, "42");
  assert.deepEqual(result.cardIds, ["1001", "1002"]);

  const addNoteCall = calls.find((call) => call.action === "addNote");
  assert.ok(addNoteCall);
  const notePayload = addNoteCall.params?.note as {
    deckName?: string;
    modelName?: string;
    tags?: string[];
    fields?: Record<string, string>;
  };
  assert.equal(notePayload.deckName, ANKI_DEFAULTS.deckName);
  assert.equal(notePayload.modelName, ANKI_DEFAULTS.modelName);
  assert.deepEqual(notePayload.tags, ["sqlite", "storage"]);
  assert.equal(notePayload.fields?.Question, "Why use SQLite?");
  assert.equal(notePayload.fields?.["Canonical Key"], "why use sqlite");
});

test("AnkiAdapter updates existing notes by id", async () => {
  const calls: Array<{ action: string; params?: Record<string, unknown> }> = [];
  const adapter = new AnkiAdapter({
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
      calls.push(payload);
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      if (payload.action === "updateNoteFields") {
        return okResult(null);
      }
      if (payload.action === "removeTags") {
        return okResult(null);
      }
      if (payload.action === "addTags") {
        return okResult(null);
      }
      if (payload.action === "notesInfo") {
        return okResult([
          {
            noteId: 77,
            cards: [2001],
            fields: {
              Question: { value: "Why use SQLite?" },
              Answer: { value: "Because it is local-first." }
            },
            tags: ["sqlite", "old-tag"]
          }
        ]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  const result = await adapter.syncCard(sampleCard(), "77");
  assert.equal(result.remoteId, "77");
  assert.deepEqual(result.cardIds, ["2001"]);

  const updateCall = calls.find((call) => call.action === "updateNoteFields");
  assert.ok(updateCall);
  const note = updateCall.params?.note as { id?: number; fields?: Record<string, string> };
  assert.equal(note.id, 77);
  assert.equal(note.fields?.Answer, "Because it is local-first.");
  assert.ok(calls.some((call) => call.action === "removeTags"));
  assert.ok(calls.some((call) => call.action === "addTags"));
});

test("AnkiAdapter lists due cards from the default deck", async () => {
  const requestedDate = "2026-04-07";
  const today = new Date().toISOString().slice(0, 10);
  const todayOrdinal = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000);
  const requestedOrdinal = Math.floor(Date.parse(`${requestedDate}T00:00:00Z`) / 86_400_000);
  const offset = requestedOrdinal - todayOrdinal;
  const adapter = new AnkiAdapter({
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      if (payload.action === "findCards") {
        const expectedQuery = offset <= 0
          ? `deck:"${ANKI_DEFAULTS.deckName}" is:due`
          : `deck:"${ANKI_DEFAULTS.deckName}" prop:due<=${offset}`;
        assert.equal(payload.params?.query, expectedQuery);
        return okResult([11, 12]);
      }
      if (payload.action === "cardsInfo") {
        return okResult([
          { cardId: 11, note: 501, deckName: ANKI_DEFAULTS.deckName, due: 1 },
          { cardId: 12, note: 502, deckName: ANKI_DEFAULTS.deckName, due: 3 }
        ]);
      }
      if (payload.action === "notesInfo") {
        return okResult([
          {
            noteId: 501,
            cards: [11],
            fields: {
              Question: { value: "Q1" },
              Answer: { value: "A1" }
            },
            tags: ["tag-1"]
          },
          {
            noteId: 502,
            cards: [12],
            fields: {
              Question: { value: "Q2" },
              Answer: { value: "A2" }
            },
            tags: ["tag-2"]
          }
        ]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  const dueCards = await adapter.listDueCards(requestedDate, 1);
  assert.deepEqual(dueCards, [
    {
      noteId: "501",
      cardId: "11",
      deckName: ANKI_DEFAULTS.deckName,
      due: 1,
      question: "Q1",
      answer: "A1",
      tags: ["tag-1"]
    }
  ]);
});

test("AnkiAdapter applies limit after due-date filtering", async () => {
  const requestedDate = "2026-04-07";
  const today = new Date().toISOString().slice(0, 10);
  const todayOrdinal = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000);
  const requestedOrdinal = Math.floor(Date.parse(`${requestedDate}T00:00:00Z`) / 86_400_000);
  const offset = requestedOrdinal - todayOrdinal;
  const adapter = new AnkiAdapter({
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      if (payload.action === "findCards") {
        const expectedQuery = offset <= 0
          ? `deck:"${ANKI_DEFAULTS.deckName}" is:due`
          : `deck:"${ANKI_DEFAULTS.deckName}" prop:due<=${offset}`;
        assert.equal((payload as { params?: { query?: string } }).params?.query, expectedQuery);
        return okResult([11, 12]);
      }
      if (payload.action === "cardsInfo") {
        return okResult([
          { cardId: 11, note: 501, deckName: ANKI_DEFAULTS.deckName, due: 5 },
          { cardId: 12, note: 502, deckName: ANKI_DEFAULTS.deckName, due: 1 }
        ]);
      }
      if (payload.action === "notesInfo") {
        return okResult([
          {
            noteId: 501,
            cards: [11],
            fields: {
              Question: { value: "Future" },
              Answer: { value: "Not yet." }
            },
            tags: ["future"]
          },
          {
            noteId: 502,
            cards: [12],
            fields: {
              Question: { value: "Due now" },
              Answer: { value: "Review me." }
            },
            tags: ["due"]
          }
        ]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  const dueCards = await adapter.listDueCards(requestedDate, 1);
  assert.deepEqual(dueCards.map((card) => card.cardId), ["12"]);
});

test("AnkiAdapter uses the provided local today-date provider for due queries", async () => {
  const seenQueries: string[] = [];
  const adapter = new AnkiAdapter({
    todayDateProvider: () => "2026-04-07",
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(ANKI_DEFAULTS.requiredFields);
      }
      if (payload.action === "findCards") {
        seenQueries.push(String((payload.params as { query?: string } | undefined)?.query ?? ""));
        return okResult([]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  await adapter.listDueCards("2026-04-07");
  await adapter.listDueCards("2026-04-08");
  assert.deepEqual(seenQueries, [
    `deck:"${ANKI_DEFAULTS.deckName}" is:due`,
    `deck:"${ANKI_DEFAULTS.deckName}" prop:due<=1`
  ]);
});

test("AnkiAdapter rejects missing required model fields", async () => {
  const adapter = new AnkiAdapter({
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return okResult([ANKI_DEFAULTS.deckName]);
      }
      if (payload.action === "modelNames") {
        return okResult([ANKI_DEFAULTS.modelName]);
      }
      if (payload.action === "modelFieldNames") {
        return okResult(["Question", "Answer"]);
      }
      throw new Error(`Unexpected action: ${payload.action}`);
    }
  });

  await assert.rejects(() => adapter.validateDeckAndModel(), /missing required fields/);
});
