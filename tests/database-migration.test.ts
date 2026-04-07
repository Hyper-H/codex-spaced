import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { stableCardId } from "../src/core/domain.js";

test("openDatabase merges duplicate canonical cards instead of dropping history and sync state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-migration-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_old", "Why use SQLite?", "A", "[]", "[]", "t1", "2026-04-03", 1, "2026-04-04", "2026-04-06", "good", "active", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_dup", "Why use SQLite?", "A", "[]", "[]", "t2", "2026-04-05", 0, null, "2026-04-06", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_late", "Why use SQLite?", "A", "[]", "[]", "t3", "2026-04-06", 0, null, "2026-04-07", "good", "suspended", "2026-04-06T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO review_history (
        card_id, reviewed_on, previous_stage, next_stage, grade,
        previous_next_review_at, next_review_at, recorded_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_dup", "2026-04-05", 0, 1, "good", "2026-04-06", "2026-04-08", "2026-04-05T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES ('card', ?, 'failed', 'page-123', 2, '2026-04-05T00:00:00.000Z', NULL, 'boom', '2026-04-05T00:00:00.000Z')
    `).run("card_dup");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const cards = migrated.prepare(`SELECT card_id, canonical_key, first_learned_at FROM cards`).all();
      assert.equal(cards.length, 1);
      assert.equal(String(cards[0]?.first_learned_at), "2026-04-03");
      assert.equal(String(cards[0]?.card_id), stableCardId("Why use SQLite?"));
      const mergedCard = migrated.prepare(`
        SELECT review_stage, last_reviewed_at, difficulty, status
        FROM cards
        WHERE card_id = ?
      `).get(String(cards[0]?.card_id));
      assert.equal(Number(mergedCard?.review_stage), 1);
      assert.equal(String(mergedCard?.last_reviewed_at), "2026-04-04");
      assert.equal(String(mergedCard?.difficulty), "good");
      assert.equal(String(mergedCard?.status), "suspended");

      const reviewRows = migrated.prepare(`SELECT DISTINCT card_id FROM review_history`).all();
      assert.equal(reviewRows.length, 1);
      assert.equal(String(reviewRows[0]?.card_id), String(cards[0]?.card_id));

      const syncRows = migrated.prepare(`SELECT entity_id, retry_count FROM sync_state WHERE entity_type = 'card'`).all();
      assert.equal(syncRows.length, 1);
      assert.equal(String(syncRows[0]?.entity_id), String(cards[0]?.card_id));
      assert.equal(Number(syncRows[0]?.retry_count), 2);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase keeps suspended status when merged duplicates include a suspended card", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-suspended-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_a", "Why use SQLite?", "A", "[]", "[]", "t1", "2026-04-03", 0, null, "2026-04-04", "good", "suspended", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_b", "Why use SQLite?", "A", "[]", "[]", "t2", "2026-04-05", 1, "2026-04-06", "2026-04-08", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const row = migrated.prepare(`SELECT status FROM cards`).get() as Record<string, unknown>;
      assert.equal(String(row.status), "suspended");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase handles duplicates when one row already uses the stable card id", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-stable-id-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    const stableId = stableCardId("Why use SQLite?");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(stableId, "Why use SQLite?", "A", "[]", "[]", "t1", "2026-04-03", 0, null, "2026-04-04", "good", "active", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("legacy_dup", "Why use SQLite?", "A", "[]", "[]", "t2", "2026-04-05", 1, "2026-04-06", "2026-04-08", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const rows = migrated.prepare(`SELECT card_id FROM cards`).all();
      assert.deepEqual(rows.map((row) => String(row.card_id)), [stableId]);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase backfills missing sync_state bookkeeping columns", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-sync-cols-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        canonical_key TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const columns = migrated.prepare(`PRAGMA table_info(sync_state)`).all().map((row) => String(row.name));
      assert.ok(columns.includes("last_error"));
      assert.ok(columns.includes("updated_at"));
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase keeps authoritative card content when merging duplicates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-authoritative-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_a", "Why use SQLite?", "Old answer", '["old"]', '["old"]', "t1", "2026-04-03", 0, null, "2026-04-04", "good", "active", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_b", "Why use SQLite?", "New answer", '["new"]', '["new"]', "t2", "2026-04-05", 1, "2026-04-06", "2026-04-08", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const row = migrated.prepare(`SELECT answer, key_points_json, tags_json FROM cards`).get() as Record<string, unknown>;
      assert.equal(String(row.answer), "New answer");
      assert.equal(String(row.key_points_json), '["new"]');
      assert.equal(String(row.tags_json), '["new"]');
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase preserves card-level Anki mapping and retry metadata when merging duplicates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-anki-merge-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        anki_note_id TEXT,
        anki_card_ids_json TEXT NOT NULL DEFAULT '[]',
        anki_sync_status TEXT NOT NULL DEFAULT 'not_synced',
        anki_mutation_date TEXT,
        anki_retry_count INTEGER NOT NULL DEFAULT 0,
        anki_last_attempt_at TEXT,
        anki_last_success_at TEXT,
        anki_last_error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
        anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "card_old",
      "Why use SQLite?",
      "Old",
      '["old"]',
      '["sqlite"]',
      "t1",
      "2026-04-03",
      0,
      null,
      "2026-04-04",
      "good",
      "active",
      null,
      "[]",
      "not_synced",
      null,
      0,
      null,
      null,
      null,
      "2026-04-03T00:00:00.000Z"
    );
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
        anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "card_dup",
      "Why use SQLite?",
      "New",
      '["new"]',
      '["sqlite","storage"]',
      "t2",
      "2026-04-05",
      1,
      "2026-04-06",
      "2026-04-08",
      "good",
      "active",
      "999",
      '["3001","3002"]',
      "success",
      "2026-04-05",
      2,
      "2026-04-05T00:00:00.000Z",
      "2026-04-05T01:00:00.000Z",
      "boom",
      "2026-04-05T00:00:00.000Z"
    );
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const row = migrated.prepare(`
        SELECT card_id, anki_note_id, anki_card_ids_json, anki_sync_status, anki_retry_count, anki_last_success_at
        FROM cards
      `).get() as Record<string, unknown>;

      assert.equal(String(row.card_id), stableCardId("Why use SQLite?"));
      assert.equal(String(row.anki_note_id), "999");
      assert.equal(String(row.anki_card_ids_json), '["3001","3002"]');
      assert.equal(String(row.anki_sync_status), "success");
      assert.equal(Number(row.anki_retry_count), 2);
      assert.equal(String(row.anki_last_success_at), "2026-04-05T01:00:00.000Z");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase preserves deferred sync_state status when merging duplicates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-deferred-syncstate-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        mutation_date TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_old", "Why use SQLite?", "Old", "[]", "[]", "t1", "2026-04-03", 0, null, "2026-04-04", "good", "active", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_dup", "Why use SQLite?", "New", "[]", "[]", "t2", "2026-04-05", 0, null, "2026-04-06", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES ('card', ?, 'deferred', 'page-123', '2026-04-05', 0, 0, NULL, '2026-04-04T00:00:00.000Z', NULL, '2026-04-05T00:00:00.000Z')
    `).run("card_dup");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const row = migrated.prepare(`
        SELECT entity_id, status, remote_id, mutation_date
        FROM sync_state
        WHERE entity_type = 'card'
      `).get() as Record<string, unknown>;

      assert.equal(String(row.entity_id), stableCardId("Why use SQLite?"));
      assert.equal(String(row.status), "deferred");
      assert.equal(String(row.remote_id), "page-123");
      assert.equal(String(row.mutation_date), "2026-04-05");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("openDatabase keeps extra published duplicate remote ids as tombstones for later archive", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-db-duplicate-remoteids-"));
  const dbPath = join(workspace, "migration.db");

  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE cards (
        card_id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        key_points_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        first_learned_at TEXT NOT NULL,
        review_stage INTEGER NOT NULL,
        last_reviewed_at TEXT,
        next_review_at TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE review_history (
        review_id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id TEXT NOT NULL,
        reviewed_on TEXT NOT NULL,
        previous_stage INTEGER NOT NULL,
        next_stage INTEGER NOT NULL,
        grade TEXT NOT NULL,
        previous_next_review_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE sync_state (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        remote_id TEXT,
        mutation_date TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
    `);
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_a", "Why use SQLite?", "Old", "[]", "[]", "t1", "2026-04-03", 0, null, "2026-04-04", "good", "active", "2026-04-03T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("card_b", "Why use SQLite?", "New", "[]", "[]", "t2", "2026-04-05", 0, null, "2026-04-06", "good", "active", "2026-04-05T00:00:00.000Z");
    legacy.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES ('card', ?, 'success', 'page-a', '2026-04-03', 0, 0, NULL, '2026-04-03T01:00:00.000Z', NULL, '2026-04-03T01:00:00.000Z')
    `).run("card_a");
    legacy.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES ('card', ?, 'success', 'page-b', '2026-04-05', 0, 0, NULL, '2026-04-05T01:00:00.000Z', NULL, '2026-04-05T01:00:00.000Z')
    `).run("card_b");
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      const rows = migrated.prepare(`
        SELECT entity_id, status, remote_id, deleted, mutation_date
        FROM sync_state
        WHERE entity_type = 'card'
        ORDER BY entity_id ASC
      `).all();

      assert.equal(rows.length, 2);
      assert.equal(String(rows[0]?.entity_id), stableCardId("Why use SQLite?"));
      assert.equal(String(rows[0]?.remote_id), "page-b");
      assert.equal(String(rows[0]?.status), "success");

      assert.equal(String(rows[1]?.entity_id), "card_b");
      assert.equal(String(rows[1]?.remote_id), "page-a");
      assert.equal(String(rows[1]?.status), "deferred");
      assert.equal(Number(rows[1]?.deleted), 1);
      assert.equal(String(rows[1]?.mutation_date), "2026-04-03");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
