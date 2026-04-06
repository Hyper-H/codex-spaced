import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { AnkiSyncAdapter, ArtifactWriter } from "../src/core/contracts.js";
import { RecallApp } from "../src/host/app.js";

class MemoryWriter implements ArtifactWriter {
  async write(): Promise<void> {}
}

class FakeAnkiAdapter implements AnkiSyncAdapter {
  constructor(private readonly dueCards = [
    {
      noteId: "note_1",
      cardId: "card_1",
      deckName: "Codex Recall",
      due: 1,
      question: "Why use SQLite?",
      answer: "It keeps the MVP local-first.",
      tags: ["sqlite", "storage"]
    },
    {
      noteId: "note_2",
      cardId: "card_2",
      deckName: "Codex Recall",
      due: 3,
      question: "Why validate OAuth state?",
      answer: "To prevent CSRF.",
      tags: ["oauth", "security"]
    }
  ]) {}

  async validateDeckAndModel(): Promise<void> {}

  getDeckName(): string {
    return "Codex Recall";
  }

  getTodayDate(): string {
    return "2026-04-06";
  }

  async syncCard() {
    return {
      remoteId: "unused",
      cardIds: []
    };
  }

  async listDueCards(_date: string, limit?: number) {
    return typeof limit === "number" ? this.dueCards.slice(0, limit) : this.dueCards;
  }
}

test("reviewRemind uses Anki due data instead of the local scheduler", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-review-remind-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null, new FakeAnkiAdapter());

  try {
    const reminder = await app.reviewRemind("2026-04-07");
    assert.equal(reminder.dueCount, 2);
    assert.deepEqual(reminder.topics, ["oauth", "security", "sqlite", "storage"]);
    assert.match(reminder.openInAnkiUrl, /^anki:\/\//);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("reviewRemind respects the requested limit", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-review-limit-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null, new FakeAnkiAdapter());

  try {
    const reminder = await app.reviewRemind("2026-04-07", 1);
    assert.equal(reminder.dueCount, 2);
    assert.equal(reminder.dueCards.length, 1);
    assert.deepEqual(reminder.topics, ["oauth", "security", "sqlite", "storage"]);
    assert.equal(reminder.dueCards[0]?.question, "Why use SQLite?");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("todayDashboard combines summary, new cards, and reminder data", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-today-dashboard-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null, new FakeAnkiAdapter());

  try {
    repo.saveDailySummary({
      date: "2026-04-07",
      title: "Daily Learning Log - 2026-04-07",
      summary: "Today focused on storage and auth edges.",
      topics: ["sqlite", "oauth"],
      keyLearnings: ["SQLite keeps the MVP local-first."],
      problemsSolved: ["Review data shape"],
      weakPoints: ["OAuth callback details"],
      reviewSuggestions: ["Review OAuth state validation"],
      threadsCount: 2,
      generatedAt: "2026-04-07T00:00:00.000Z"
    });
    repo.saveCards([
      {
        cardId: "card_local",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "It keeps the MVP local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_local",
        sourceThreadIds: ["thread_local"],
        firstLearnedAt: "2026-04-07",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-08",
        difficulty: "good",
        status: "active"
      }
    ], false, "2026-04-07");

    const dashboard = await app.todayDashboard("2026-04-07", 1);
    assert.equal(dashboard.summary?.title, "Daily Learning Log - 2026-04-07");
    assert.equal(dashboard.newCards.length, 1);
    assert.equal(dashboard.reminder.dueCards.length, 1);
    assert.equal(dashboard.reminder.dueCount, 2);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("todayDashboard includes cards updated on the requested date even if they were first learned earlier", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-today-updated-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null, new FakeAnkiAdapter());

  try {
    repo.saveCards([
      {
        cardId: "card_original",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Old answer.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_old",
        sourceThreadIds: ["thread_old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-03");
    repo.markAnkiSyncSuccess("card_original", "note-old", ["anki-old"]);

    repo.saveCards([
      {
        cardId: "card_updated",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "New answer.",
        keyPoints: ["Local state", "Portable file"],
        tags: ["sqlite", "storage"],
        sourceThreadId: "thread_new",
        sourceThreadIds: ["thread_new"],
        firstLearnedAt: "2026-04-07",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-08",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-07");

    const dashboard = await app.todayDashboard("2026-04-07");
    assert.equal(dashboard.newCards.length, 1);
    assert.equal(dashboard.newCards[0]?.answer, "New answer.");
    assert.equal(dashboard.newCards[0]?.firstLearnedAt, "2026-04-03");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
