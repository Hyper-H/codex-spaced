import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(dbPath: string): DatabaseSync {
  mkdirSync(dirname(dbPath), { recursive: true });
  const database = new DatabaseSync(dbPath);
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

    CREATE TABLE IF NOT EXISTS sync_state (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      status TEXT NOT NULL,
      last_error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_id)
    );
  `);
  return database;
}
