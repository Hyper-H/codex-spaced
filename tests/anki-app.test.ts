import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { AnkiSyncAdapter, ArtifactWriter, NotionSyncAdapter, SyncResult } from "../src/core/contracts.js";
import { Card, DailySummary } from "../src/core/domain.js";
import { RecallApp } from "../src/host/app.js";

class MemoryWriter implements ArtifactWriter {
  async write(): Promise<void> {}
}

class SuccessfulAnkiAdapter implements AnkiSyncAdapter {
  async validateDeckAndModel(): Promise<void> {}

  getDeckName(): string {
    return "Codex Recall";
  }

  getTodayDate(): string {
    return "2026-04-06";
  }

  async syncCard(card: Card) {
    return {
      remoteId: `note-${card.cardId}`,
      cardIds: [`anki-${card.cardId}`]
    };
  }

  async listDueCards() {
    return [];
  }
}

class FailingValidateAnkiAdapter extends SuccessfulAnkiAdapter {
  override async validateDeckAndModel(): Promise<void> {
    throw new Error("deck missing");
  }
}

class FailingNotionAdapter implements NotionSyncAdapter {
  async validateSchemas(): Promise<void> {
    throw new Error("notion should not run");
  }

  async syncDailySummary(_summary: DailySummary, _remoteId: string | null): Promise<SyncResult> {
    throw new Error("notion should not run");
  }

  async syncCard(_card: Card, _remoteId: string | null): Promise<SyncResult> {
    throw new Error("notion should not run");
  }

  async archiveEntry(): Promise<void> {
    throw new Error("notion should not run");
  }
}

test("ankiSync persists note ids, card ids, and success metadata on cards", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-anki-sync-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null, new SuccessfulAnkiAdapter());

  try {
    repo.saveCards([
      {
        cardId: "card_sqlite",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because it is local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_1",
        sourceThreadIds: ["thread_1"],
        firstLearnedAt: "2026-04-06",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-07",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-06");

    const report = await app.ankiSync("2026-04-06", false);
    assert.equal(report.status, "success");

    const card = repo.getCardById("card_sqlite");
    assert.equal(card?.ankiNoteId, "note-card_sqlite");
    assert.deepEqual(card?.ankiCardIds, ["anki-card_sqlite"]);
    assert.equal(card?.ankiSyncStatus, "success");
    assert.ok(card?.ankiLastSuccessAt);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("runDaily does not depend on Notion being available", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-anki-first-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(
    new JsonThreadSource(inputPath),
    repo,
    new MemoryWriter(),
    new FailingNotionAdapter(),
    new SuccessfulAnkiAdapter()
  );

  try {
    const result = await app.runDaily({
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    assert.equal(result.ankiSync?.status, "success");
    assert.equal(repo.getDailySummary("2026-04-03")?.threadsCount, 2);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("ankiSync marks cards as failed when deck/model validation fails before per-card sync", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-anki-validate-fail-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(
    new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")),
    repo,
    new MemoryWriter(),
    null,
    new FailingValidateAnkiAdapter()
  );

  try {
    repo.saveCards([
      {
        cardId: "card_sync_fail",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "Because it is local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_sync",
        sourceThreadIds: ["thread_sync"],
        firstLearnedAt: "2026-04-06",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-07",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-06");

    const report = await app.ankiSync("2026-04-06", false);
    assert.equal(report.status, "failed");
    assert.equal(report.items[0]?.error, "deck missing");

    const card = repo.getCardById("card_sync_fail");
    assert.equal(card?.ankiSyncStatus, "failed");
    assert.equal(card?.ankiLastError, "deck missing");
    assert.equal(card?.ankiRetryCount, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
