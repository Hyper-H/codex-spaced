import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { ArtifactWriter } from "../src/core/contracts.js";
import { RecallApp } from "../src/host/app.js";

class MemoryWriter implements ArtifactWriter {
  async write(): Promise<void> {}
}

test("gradeReview only grades due cards and persists review history", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-review-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null);

  try {
    await app.runDaily({
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const dueCard = repo.listDueCards("2026-04-04")[0];
    assert.ok(dueCard);
    assert.throws(() => app.gradeReview("2026-04-03", dueCard.cardId, "good"), /not due/);

    const result = app.gradeReview("2026-04-04", dueCard.cardId, "good");
    assert.equal(result.nextStage, 1);
    assert.equal(result.history.length, 1);
    assert.equal(result.history[0]?.reviewedOn, "2026-04-04");

    const updatedCard = repo.getCardById(dueCard.cardId);
    assert.equal(updatedCard?.lastReviewedAt, "2026-04-04");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("review queues respect the requested limit", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-review-limit-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, new MemoryWriter(), null);

  try {
    await app.runDaily({
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const queue = app.reviewQueue("2026-04-04", 2);
    assert.equal(queue.dueCards.length, 2);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("gradeReview rejects suspended cards", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-review-suspended-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_suspended",
        canonicalKey: "suspended card",
        question: "Suspended?",
        answer: "Yes.",
        keyPoints: [],
        tags: [],
        sourceThreadId: "t-suspended",
        sourceThreadIds: ["t-suspended"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "suspended"
      }
    ]);

    const app = new RecallApp(new JsonThreadSource(join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json")), repo, new MemoryWriter(), null);
    assert.throws(() => app.gradeReview("2026-04-04", "card_suspended", "good"), /suspended/);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
