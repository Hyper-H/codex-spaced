import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { ArtifactWriter, NotionSyncAdapter, SyncResult } from "../src/core/contracts.js";
import { Card, DailySummary } from "../src/core/domain.js";
import { runDailyPipeline } from "../src/core/pipeline.js";
import { RecallApp } from "../src/host/app.js";

class MemoryWriter implements ArtifactWriter {
  async write(): Promise<void> {}
}

class SuccessfulSyncAdapter implements NotionSyncAdapter {
  public validated = false;
  public archived: string[] = [];

  async validateSchemas(): Promise<void> {
    this.validated = true;
  }

  async syncDailySummary(summary: DailySummary): Promise<SyncResult> {
    return { remoteId: `daily-${summary.date}` };
  }

  async syncCard(card: Card): Promise<SyncResult> {
    return { remoteId: `card-${card.cardId}` };
  }

  async archiveEntry(remoteId: string): Promise<void> {
    this.archived.push(remoteId);
  }
}

class FailingSyncAdapter extends SuccessfulSyncAdapter {
  override async syncCard(): Promise<SyncResult> {
    throw new Error("sync failed");
  }
}

class SchemaFailingSyncAdapter extends SuccessfulSyncAdapter {
  override async validateSchemas(): Promise<void> {
    throw new Error("schema invalid");
  }
}

test("sync marks success with remote ids", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const syncAdapter = new SuccessfulSyncAdapter();
  const app = new RecallApp(source, repo, writer, syncAdapter);

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "success");
    assert.equal(syncAdapter.validated, true);

    const state = repo.getSyncState("daily_summary", "2026-04-03");
    assert.equal(state?.status, "success");
    assert.match(state?.remoteId ?? "", /^daily-/);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("sync marks failures with retry metadata", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-fail-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new FailingSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "failed");

    const failedItem = report.items.find((item) => item.entityType === "card");
    assert.equal(failedItem?.result, "failed");
    const state = repo.getSyncState("card", failedItem?.entityId ?? "");
    assert.equal(state?.status, "failed");
    assert.equal(state?.retryCount, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("reviewed cards do not publish to Notion on the review date", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-review-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SuccessfulSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const cardId = repo.listDueCards("2026-04-04")[0]?.cardId;
    assert.ok(cardId);
    const previousSyncState = repo.getSyncState("card", cardId);
    app.gradeReview("2026-04-04", cardId, "good");

    const report = await app.sync("2026-04-04", false);
    assert.ok(!report.items.some((item) => item.entityType === "card" && item.entityId === cardId));
    const nextSyncState = repo.getSyncState("card", cardId);
    assert.equal(nextSyncState?.status, previousSyncState?.status);
    assert.equal(nextSyncState?.remoteId, previousSyncState?.remoteId);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("review-only card mutations do not publish on later dates either", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-later-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SuccessfulSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const cardId = repo.listDueCards("2026-04-04")[0]?.cardId;
    assert.ok(cardId);
    const previousSyncState = repo.getSyncState("card", cardId);
    app.gradeReview("2026-04-04", cardId, "good");

    const report = await app.sync("2026-04-05", false);
    assert.ok(!report.items.some((item) => item.entityType === "card" && item.entityId === cardId));
    const nextSyncState = repo.getSyncState("card", cardId);
    assert.equal(nextSyncState?.status, previousSyncState?.status);
    assert.equal(nextSyncState?.remoteId, previousSyncState?.remoteId);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("sync candidates do not include future-dated pending rows", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-date-scope-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SuccessfulSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    await app.sync("2026-04-03", false);

    const cardId = repo.listDueCards("2026-04-04")[0]?.cardId;
    assert.ok(cardId);
    app.gradeReview("2026-04-04", cardId, "good");

    const earlierCandidates = repo.listSyncCandidates("2026-04-03");
    assert.ok(!earlierCandidates.some((candidate) => candidate.entityType === "card" && candidate.entityId === cardId));
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("card updates from a later extraction do not sync on the original day", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-card-update-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_base",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Original answer.",
        keyPoints: ["Original"],
        tags: ["sqlite"],
        sourceThreadId: "t-old",
        sourceThreadIds: ["t-old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_base", "page-base");

    repo.saveCards([
      {
        cardId: "card_newer",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Updated answer.",
        keyPoints: ["Updated"],
        tags: ["sqlite"],
        sourceThreadId: "t-new",
        sourceThreadIds: ["t-new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    assert.equal(repo.listSyncCandidates("2026-04-03").length, 0);
    assert.equal(repo.listSyncCandidates("2026-04-05").length, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("later-day duplicate concepts survive earlier-day stale-card cleanup", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cross-day-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveExtractions([
      {
        threadId: "t-old",
        date: "2026-04-03",
        problem: "old",
        resolution: "old",
        learnedPoints: ["old"],
        reviewWorthyPoints: [{ question: "Why use SQLite?", answer: "Because." }],
        worthRecording: true,
        tags: ["sqlite"]
      },
      {
        threadId: "t-new",
        date: "2026-04-05",
        problem: "new",
        resolution: "new",
        learnedPoints: ["new"],
        reviewWorthyPoints: [{ question: "Why use SQLite?", answer: "Because." }],
        worthRecording: true,
        tags: ["sqlite"]
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-old",
        sourceThreadIds: ["t-old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite_new",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-new",
        sourceThreadIds: ["t-new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    repo.removeObsoleteCardsForDate("2026-04-03", ["t-old"], ["card_sqlite"]);
    assert.ok(repo.getCardById("card_sqlite"));
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("surviving merged cards drop removed source thread ids without deletion", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-source-prune-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_sqlite",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t_old",
        sourceThreadIds: ["t_old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite_new",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t_new",
        sourceThreadIds: ["t_new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    repo.removeObsoleteCardsForDate("2026-04-05", ["t_new"], ["card_sqlite"]);
    const card = repo.getCardById("card_sqlite");
    assert.ok(card);
    assert.equal(card.sourceThreadId, "t_old");
    assert.equal(card.firstLearnedAt, "2026-04-03");
    assert.ok(repo.listSyncCandidates("2026-04-05").some((candidate) => candidate.entityId === "card_sqlite"));
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("surviving merged cards requeue on the surviving source date", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-surviving-date-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_sqlite",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t_old",
        sourceThreadIds: ["t_old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite_new",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t_new",
        sourceThreadIds: ["t_new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.saveExtractions([
      {
        threadId: "t_new",
        date: "2026-04-05",
        problem: "new",
        resolution: "new",
        learnedPoints: ["new"],
        reviewWorthyPoints: [{ question: "Why use SQLite?", answer: "Because." }],
        worthRecording: true,
        tags: ["sqlite"]
      }
    ]);

    repo.removeObsoleteCardsForDate("2026-04-03", ["t_old"], ["card_sqlite"], ["t_old"]);
    assert.equal(repo.listSyncCandidates("2026-04-03").some((candidate) => candidate.entityId === "card_sqlite"), false);
    assert.equal(repo.listSyncCandidates("2026-04-05").some((candidate) => candidate.entityId === "card_sqlite"), true);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("merged duplicate cards are removed when the last source disappears", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cross-day-delete-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveExtractions([
      {
        threadId: "t-old",
        date: "2026-04-03",
        problem: "old",
        resolution: "old",
        learnedPoints: ["old"],
        reviewWorthyPoints: [{ question: "Why use SQLite?", answer: "Because." }],
        worthRecording: true,
        tags: ["sqlite"]
      },
      {
        threadId: "t-new",
        date: "2026-04-05",
        problem: "new",
        resolution: "new",
        learnedPoints: ["new"],
        reviewWorthyPoints: [{ question: "Why use SQLite?", answer: "Because." }],
        worthRecording: true,
        tags: ["sqlite"]
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-old",
        sourceThreadIds: ["t-old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.saveCards([
      {
        cardId: "card_sqlite_new",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-new",
        sourceThreadIds: ["t-new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    repo.saveExtractions([
      {
        threadId: "t-old",
        date: "2026-04-03",
        problem: "old",
        resolution: "old",
        learnedPoints: ["old"],
        reviewWorthyPoints: [],
        worthRecording: false,
        tags: ["sqlite"]
      }
    ]);
    repo.removeObsoleteCardsForDate("2026-04-05", ["t-new"], []);
    assert.equal(repo.getCardById("card_sqlite"), null);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("schema validation failures mark pending sync rows as failed", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-schema-fail-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SchemaFailingSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "failed");
    const summaryState = repo.getSyncState("daily_summary", "2026-04-03");
    assert.equal(summaryState?.status, "failed");
    assert.equal(summaryState?.retryCount, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("archived deletions can succeed even when the day has no publishable payload", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-schema-delete-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const adapter = new SchemaFailingSyncAdapter();
  const app = new RecallApp(new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")), repo, new MemoryWriter(), adapter);

  try {
    repo.saveDailySummary({
      date: "2026-04-03",
      title: "Summary",
      summary: "Summary",
      topics: [],
      keyLearnings: [],
      problemsSolved: [],
      weakPoints: [],
      reviewSuggestions: [],
      threadsCount: 0,
      generatedAt: "2026-04-03T00:00:00.000Z"
    });
    repo.markSyncSuccess("daily_summary", "2026-04-03", "page-summary");
    repo.removeDailySummary("2026-04-03");
    repo.saveCards([
      {
        cardId: "card_pending",
        canonicalKey: "pending card",
        question: "Pending?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-pending",
        sourceThreadIds: ["t-pending"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "success");
    assert.equal(adapter.archived.includes("page-summary"), true);
    assert.equal(repo.getSyncState("daily_summary", "2026-04-03"), null);
    assert.equal(repo.getSyncState("card", "card_pending")?.status, "pending");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("empty sync batches short-circuit before schema validation", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-sync-empty-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const adapter = new SchemaFailingSyncAdapter();
  const app = new RecallApp(source, repo, writer, adapter);

  try {
    const report = await app.sync("2026-04-05", false);
    assert.equal(report.status, "success");
    assert.equal(report.items.length, 0);
    assert.equal(adapter.validated, false);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("deleted summaries and cards keep remote ids until archive sync runs", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-delete-sync-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const adapter = new SuccessfulSyncAdapter();
  const app = new RecallApp(new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")), repo, new MemoryWriter(), adapter);

  try {
    repo.saveDailySummary({
      date: "2026-04-03",
      title: "Summary",
      summary: "Summary",
      topics: [],
      keyLearnings: [],
      problemsSolved: [],
      weakPoints: [],
      reviewSuggestions: [],
      threadsCount: 0,
      generatedAt: "2026-04-03T00:00:00.000Z"
    });
    repo.markSyncSuccess("daily_summary", "2026-04-03", "page-summary");
    repo.saveCards([
      {
        cardId: "card_delete",
        canonicalKey: "delete me",
        question: "Delete me?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-delete",
        sourceThreadIds: ["t-delete"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_delete", "page-card");

    repo.removeDailySummary("2026-04-03");
    repo.removeObsoleteCardsForDate("2026-04-03", ["t-delete"], []);

    const candidates = repo.listSyncCandidates("2026-04-03");
    assert.equal(candidates.filter((candidate) => candidate.deleted).length, 2);

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "success");
    assert.deepEqual(adapter.archived.sort(), ["page-card", "page-summary"]);
    assert.equal(repo.getSyncState("daily_summary", "2026-04-03"), null);
    assert.equal(repo.getSyncState("card", "card_delete"), null);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("deferred deleted tombstones are archived on later sync", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-deferred-delete-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const adapter = new SuccessfulSyncAdapter();
  const app = new RecallApp(new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")), repo, new MemoryWriter(), adapter);

  try {
    repo.saveCards([
      {
        cardId: "card_delete",
        canonicalKey: "delete me",
        question: "Delete me?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-delete",
        sourceThreadIds: ["t-delete"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_delete", "page-delete");
    repo.markSyncDeferred("card", "card_delete", "2026-04-03", true);

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.status, "success");
    assert.equal(adapter.archived.includes("page-delete"), true);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("deleted tombstones are still archived on later requested dates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-later-delete-archive-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const adapter = new SuccessfulSyncAdapter();
  const app = new RecallApp(new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")), repo, new MemoryWriter(), adapter);

  try {
    repo.saveCards([
      {
        cardId: "card_delete_later",
        canonicalKey: "delete later",
        question: "Delete later?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-delete-later",
        sourceThreadIds: ["t-delete-later"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_delete_later", "page-delete-later");
    repo.markSyncDeferred("card", "card_delete_later", "2026-04-03", true);

    const report = await app.sync("2026-04-05", false);
    assert.equal(report.status, "success");
    assert.equal(adapter.archived.includes("page-delete-later"), true);
    assert.equal(repo.getSyncState("card", "card_delete_later"), null);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("partial card updates do not queue sync when queueSync is false", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-no-sync-queue-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_partial",
        canonicalKey: "partial card",
        question: "Partial?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-partial",
        sourceThreadIds: ["t-partial"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], false);

    assert.equal(repo.getSyncState("card", "card_partial"), null);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("full reruns requeue cards first written during partial refreshes", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-partial-then-full-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: One.\nLearned:\n- One.\nReview:\nQ: One?\nA: One."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Two.\nLearned:\n- Two.\nReview:\nQ: Two?\nA: Two."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    const partial = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(partial.partialRefresh, true);
    assert.equal(repo.listSyncCandidates("2026-04-03").filter((item) => item.entityType === "card").length, 0);

    const full = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false
    });
    assert.equal(full.partialRefresh, false);
    assert.ok(repo.listSyncCandidates("2026-04-03").filter((item) => item.entityType === "card").length > 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("notion sync does not publish partial-refresh cards before a day summary exists", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-partial-notion-publish-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();
  const adapter = new SuccessfulSyncAdapter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: One.\nLearned:\n- One.\nReview:\nQ: One?\nA: One."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Two.\nLearned:\n- Two.\nReview:\nQ: Two?\nA: Two."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    const app = new RecallApp(source, repo, writer, adapter);

    const partial = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(partial.partialRefresh, true);
    assert.equal(repo.getDailySummary("2026-04-03"), null);

    const report = await app.sync("2026-04-03", false);
    assert.equal(report.items.length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("partial refresh updates preserve remote ids via deferred sync state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-deferred-remote-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "Old answer.",
        keyPoints: ["Old"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_existing", "page-existing");

    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "Updated answer.",
        keyPoints: ["Updated"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], false);
    assert.equal(repo.getSyncState("card", "card_existing")?.status, "deferred");
    assert.equal(repo.getSyncState("card", "card_existing")?.remoteId, "page-existing");

    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "Updated answer.",
        keyPoints: ["Updated"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], true);
    assert.equal(repo.getSyncState("card", "card_existing")?.status, "pending");
    assert.equal(repo.getSyncState("card", "card_existing")?.remoteId, "page-existing");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("full reruns requeue cards that were updated during partial refreshes", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-partial-update-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "Old answer.",
        keyPoints: ["Old"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);
    repo.markSyncSuccess("card", "card_existing", "page-existing");

    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "New answer.",
        keyPoints: ["New"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], false);
    assert.equal(repo.getSyncState("card", "card_existing")?.status, "deferred");
    assert.equal(repo.getSyncState("card", "card_existing")?.remoteId, "page-existing");

    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "existing card",
        question: "Existing?",
        answer: "New answer.",
        keyPoints: ["New"],
        tags: ["tag"],
        sourceThreadId: "t1",
        sourceThreadIds: ["t1"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ], true);
    assert.equal(repo.getSyncState("card", "card_existing")?.status, "pending");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("no-op daily reruns do not re-queue unchanged cards", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-noop-rerun-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SuccessfulSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    await app.sync("2026-04-03", false);
    assert.equal(repo.listSyncCandidates("2026-04-03").length, 0);

    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listSyncCandidates("2026-04-03").filter((item) => item.entityType === "card").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("no-op daily reruns do not re-queue unchanged summaries", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-noop-summary-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();
  const app = new RecallApp(source, repo, writer, new SuccessfulSyncAdapter());

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    await app.sync("2026-04-03", false);
    assert.equal(repo.listSyncCandidates("2026-04-03").filter((item) => item.entityType === "daily_summary").length, 0);

    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listSyncCandidates("2026-04-03").filter((item) => item.entityType === "daily_summary").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
