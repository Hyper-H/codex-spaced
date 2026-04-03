import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalizeText } from "../../../core/domain.js";

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => String(row.name));
  if (!columns.includes(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function openDatabase(dbPath: string): DatabaseSync {
  mkdirSync(dirname(dbPath), { recursive: true });
  const database = new DatabaseSync(dbPath);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
  `);
  database.exec(`
    CREATE TABLE IF NOT EXISTS threads (
      thread_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      date TEXT NOT NULL,
      source TEXT NOT NULL,
      messages_json TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      extracted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS learning_extractions (
      thread_id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      problem TEXT NOT NULL,
      resolution TEXT NOT NULL,
      learned_points_json TEXT NOT NULL,
      review_worthy_points_json TEXT NOT NULL,
      worth_recording INTEGER NOT NULL,
      tags_json TEXT NOT NULL,
      generated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_summaries (
      date TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      generated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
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

    CREATE TABLE IF NOT EXISTS review_history (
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

    CREATE TABLE IF NOT EXISTS sync_state (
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

  addColumnIfMissing(database, "cards", "canonical_key", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "sync_state", "remote_id", "TEXT");
  addColumnIfMissing(database, "sync_state", "retry_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "sync_state", "last_attempt_at", "TEXT");
  addColumnIfMissing(database, "sync_state", "last_success_at", "TEXT");
  backfillCanonicalKeys(database);
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_canonical_key ON cards(canonical_key);`);

  return database;
}

function backfillCanonicalKeys(database: DatabaseSync): void {
  const rows = database.prepare(`
    SELECT card_id, question, created_at
    FROM cards
    ORDER BY created_at ASC, card_id ASC
  `).all();
  const update = database.prepare(`UPDATE cards SET canonical_key = ? WHERE card_id = ?`);
  const remove = database.prepare(`DELETE FROM cards WHERE card_id = ?`);
  const seen = new Set<string>();

  for (const row of rows) {
    const cardId = String(row.card_id);
    const canonicalKey = canonicalizeText(String(row.question));
    if (!canonicalKey) {
      remove.run(cardId);
      continue;
    }
    if (seen.has(canonicalKey)) {
      remove.run(cardId);
      continue;
    }
    seen.add(canonicalKey);
    update.run(canonicalKey, cardId);
  }
}
