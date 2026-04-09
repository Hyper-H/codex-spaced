import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalizeText, stableCardId } from "../../../core/domain.js";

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
      source_thread_ids TEXT NOT NULL DEFAULT '',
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
      mutation_date TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      last_success_at TEXT,
      last_error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS project_settings (
      setting_key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_session_import_state (
      session_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      root_kind TEXT NOT NULL,
      session_path TEXT NOT NULL,
      date TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      file_mtime_ms REAL NOT NULL,
      content_hash TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      imported_at TEXT NOT NULL
    );
  `);

  addColumnIfMissing(database, "cards", "canonical_key", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "cards", "source_thread_ids", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "cards", "anki_note_id", "TEXT");
  addColumnIfMissing(database, "cards", "anki_card_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(database, "cards", "anki_sync_status", "TEXT NOT NULL DEFAULT 'not_synced'");
  addColumnIfMissing(database, "cards", "anki_mutation_date", "TEXT");
  addColumnIfMissing(database, "cards", "anki_retry_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "cards", "anki_last_attempt_at", "TEXT");
  addColumnIfMissing(database, "cards", "anki_last_success_at", "TEXT");
  addColumnIfMissing(database, "cards", "anki_last_error", "TEXT");
  addColumnIfMissing(database, "sync_state", "remote_id", "TEXT");
  addColumnIfMissing(database, "sync_state", "mutation_date", "TEXT");
  addColumnIfMissing(database, "sync_state", "deleted", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "sync_state", "retry_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "sync_state", "last_attempt_at", "TEXT");
  addColumnIfMissing(database, "sync_state", "last_success_at", "TEXT");
  addColumnIfMissing(database, "sync_state", "last_error", "TEXT");
  addColumnIfMissing(database, "sync_state", "updated_at", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "thread_id", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "root_kind", "TEXT NOT NULL DEFAULT 'sessions'");
  addColumnIfMissing(database, "local_session_import_state", "session_path", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "date", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "file_size", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "local_session_import_state", "file_mtime_ms", "REAL NOT NULL DEFAULT 0");
  addColumnIfMissing(database, "local_session_import_state", "content_hash", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "first_seen_at", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "last_seen_at", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, "local_session_import_state", "imported_at", "TEXT NOT NULL DEFAULT ''");
  backfillCanonicalKeys(database);
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_canonical_key ON cards(canonical_key);`);
  database.exec(`CREATE INDEX IF NOT EXISTS idx_local_session_import_state_date ON local_session_import_state(date);`);

  return database;
}

function backfillCanonicalKeys(database: DatabaseSync): void {
  const rows = database.prepare(`
    SELECT card_id, question, answer, key_points_json, tags_json, created_at, first_learned_at, review_stage, last_reviewed_at, next_review_at, difficulty, status, source_thread_id, source_thread_ids,
           anki_note_id, anki_card_ids_json, anki_sync_status, anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
    FROM cards
    ORDER BY created_at ASC, card_id ASC
  `).all().sort((left, right) => {
    const leftCanonical = canonicalizeText(String(left.question));
    const rightCanonical = canonicalizeText(String(right.question));
    if (leftCanonical === rightCanonical) {
      const leftStable = String(left.card_id) === stableCardId(String(left.question));
      const rightStable = String(right.card_id) === stableCardId(String(right.question));
      if (leftStable !== rightStable) {
        return leftStable ? -1 : 1;
      }
    }
    return String(left.created_at).localeCompare(String(right.created_at)) || String(left.card_id).localeCompare(String(right.card_id));
  });
  const updateCanonical = database.prepare(`UPDATE cards SET canonical_key = ? WHERE card_id = ?`);
  const updateMergedCard = database.prepare(`
    UPDATE cards
    SET canonical_key = ?, answer = ?, key_points_json = ?, tags_json = ?, source_thread_id = ?, source_thread_ids = ?, first_learned_at = ?, review_stage = ?, last_reviewed_at = ?, next_review_at = ?, difficulty = ?, status = ?,
        anki_note_id = ?, anki_card_ids_json = ?, anki_sync_status = ?, anki_mutation_date = ?, anki_retry_count = ?, anki_last_attempt_at = ?, anki_last_success_at = ?, anki_last_error = ?
    WHERE card_id = ?
  `);
  const remove = database.prepare(`DELETE FROM cards WHERE card_id = ?`);
  const moveReviewHistory = database.prepare(`UPDATE review_history SET card_id = ? WHERE card_id = ?`);
  const renameReviewHistory = database.prepare(`UPDATE review_history SET card_id = ? WHERE card_id = ?`);
  const getSyncState = database.prepare(`
    SELECT entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count, last_attempt_at, last_success_at, last_error, updated_at
    FROM sync_state
    WHERE entity_type = 'card' AND entity_id = ?
  `);
  const renameSyncState = database.prepare(`UPDATE sync_state SET entity_id = ? WHERE entity_type = 'card' AND entity_id = ?`);
  const upsertSyncState = database.prepare(`
    INSERT INTO sync_state (
      entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count, last_attempt_at, last_success_at, last_error, updated_at
    )
    VALUES ('card', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entity_type, entity_id) DO UPDATE SET
      status = excluded.status,
      remote_id = excluded.remote_id,
      mutation_date = excluded.mutation_date,
      deleted = excluded.deleted,
      retry_count = excluded.retry_count,
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = excluded.last_success_at,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at
  `);
  const deleteSyncState = database.prepare(`DELETE FROM sync_state WHERE entity_type = 'card' AND entity_id = ?`);
  const seen = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    const originalCardId = String(row.card_id);
    const canonicalKey = canonicalizeText(String(row.question));
    if (!canonicalKey) {
      remove.run(originalCardId);
      continue;
    }
    const stableId = stableCardId(String(row.question));
    const sourceThreadIds = String(row.source_thread_ids || `|${String(row.source_thread_id)}|`);
    const survivor = seen.get(canonicalKey);
    if (survivor) {
      const survivorId = String(survivor.card_id);
      const mergedFirstLearnedAt =
        String(survivor.first_learned_at) <= String(row.first_learned_at)
          ? String(survivor.first_learned_at)
          : String(row.first_learned_at);
      const duplicateIsMoreAdvanced =
        (row.last_reviewed_at != null && survivor.last_reviewed_at == null) ||
        (row.last_reviewed_at != null &&
          survivor.last_reviewed_at != null &&
          String(row.last_reviewed_at) > String(survivor.last_reviewed_at)) ||
        (row.last_reviewed_at == null &&
          survivor.last_reviewed_at == null &&
          Number(row.review_stage) > Number(survivor.review_stage));
      const authoritative = duplicateIsMoreAdvanced ? row : survivor;
      const mergedStatus =
        String(survivor.status) === "suspended" || String(row.status) === "suspended"
          ? "suspended"
          : String(authoritative.status ?? "active");
      const mergedNextReviewAt =
        authoritative.last_reviewed_at == null && Number(authoritative.review_stage) === 0
          ? (String(survivor.next_review_at) <= String(row.next_review_at)
              ? String(survivor.next_review_at)
              : String(row.next_review_at))
          : String(authoritative.next_review_at);
      const mergedSourceThreadIds = [...new Set(
        `${String(survivor.source_thread_ids || `|${String(survivor.source_thread_id)}|`)}${sourceThreadIds}`
          .split("|")
          .map((value) => value.trim())
          .filter(Boolean)
      )].join("|");
      const mergedSourceThreadId =
        String(survivor.first_learned_at) <= String(row.first_learned_at)
          ? String(survivor.source_thread_id)
          : String(row.source_thread_id);
      const survivorSuccessAt = survivor.anki_last_success_at ? String(survivor.anki_last_success_at) : null;
      const duplicateSuccessAt = row.anki_last_success_at ? String(row.anki_last_success_at) : null;
      const hasSurvivorMapping = Boolean(survivor.anki_note_id);
      const hasDuplicateMapping = Boolean(row.anki_note_id);
      const mappingSource =
        hasSurvivorMapping && hasDuplicateMapping
          ? ((duplicateSuccessAt ?? "") > (survivorSuccessAt ?? "") ? row : survivor)
          : hasDuplicateMapping
            ? row
            : survivor;
      const mergedAnkiStatus = (() => {
        const statuses = [String(survivor.anki_sync_status ?? "not_synced"), String(row.anki_sync_status ?? "not_synced")];
        if (statuses.includes("failed")) return "failed";
        if (statuses.includes("pending")) return "pending";
        if (statuses.includes("success")) return "success";
        if (statuses.includes("deferred")) return "deferred";
        return "not_synced";
      })();
      const mergedAnkiMutationDate = [survivor.anki_mutation_date, row.anki_mutation_date]
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .sort()
        .at(-1) ?? null;
      const mergedAnkiLastAttemptAt = [survivor.anki_last_attempt_at, row.anki_last_attempt_at]
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .sort()
        .at(-1) ?? null;
      const mergedAnkiLastSuccessAt = [survivorSuccessAt, duplicateSuccessAt]
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .sort()
        .at(-1) ?? null;
      const mergedAnkiLastError =
        mergedAnkiStatus === "failed"
          ? ([survivor.anki_last_error, row.anki_last_error]
              .filter((value): value is string => typeof value === "string" && value.length > 0)
              .at(-1) ?? null)
          : null;
      const mergedAnkiRetryCount = Number(survivor.anki_retry_count ?? 0) + Number(row.anki_retry_count ?? 0);

      updateMergedCard.run(
        canonicalKey,
        String(authoritative.answer ?? ""),
        String(authoritative.key_points_json ?? "[]"),
        String(authoritative.tags_json ?? "[]"),
        mergedSourceThreadId,
        `|${mergedSourceThreadIds}|`,
        mergedFirstLearnedAt,
        Number(authoritative.review_stage),
        authoritative.last_reviewed_at ? String(authoritative.last_reviewed_at) : null,
        mergedNextReviewAt,
        String(authoritative.difficulty ?? "good"),
        mergedStatus,
        mappingSource.anki_note_id ? String(mappingSource.anki_note_id) : null,
        String(mappingSource.anki_card_ids_json ?? "[]"),
        mergedAnkiStatus,
        mergedAnkiMutationDate,
        mergedAnkiRetryCount,
        mergedAnkiLastAttemptAt,
        mergedAnkiLastSuccessAt,
        mergedAnkiLastError,
        survivorId
      );
      seen.set(canonicalKey, {
        ...survivor,
        answer: String(authoritative.answer ?? ""),
        key_points_json: String(authoritative.key_points_json ?? "[]"),
        tags_json: String(authoritative.tags_json ?? "[]"),
        source_thread_id: mergedSourceThreadId,
        source_thread_ids: `|${mergedSourceThreadIds}|`,
        first_learned_at: mergedFirstLearnedAt,
        review_stage: Number(authoritative.review_stage),
        last_reviewed_at: authoritative.last_reviewed_at ? String(authoritative.last_reviewed_at) : null,
        next_review_at: mergedNextReviewAt,
        difficulty: String(authoritative.difficulty ?? "good"),
        status: mergedStatus,
        anki_note_id: mappingSource.anki_note_id ? String(mappingSource.anki_note_id) : null,
        anki_card_ids_json: String(mappingSource.anki_card_ids_json ?? "[]"),
        anki_sync_status: mergedAnkiStatus,
        anki_mutation_date: mergedAnkiMutationDate,
        anki_retry_count: mergedAnkiRetryCount,
        anki_last_attempt_at: mergedAnkiLastAttemptAt,
        anki_last_success_at: mergedAnkiLastSuccessAt,
        anki_last_error: mergedAnkiLastError
      });
      moveReviewHistory.run(survivorId, originalCardId);

      const survivorSync = getSyncState.get(survivorId) as Record<string, unknown> | undefined;
      const duplicateSync = getSyncState.get(originalCardId) as Record<string, unknown> | undefined;
      if (duplicateSync) {
        const survivorRemoteId = typeof survivorSync?.remote_id === "string" ? survivorSync.remote_id : null;
        const duplicateRemoteId = typeof duplicateSync.remote_id === "string" ? duplicateSync.remote_id : null;
        const survivorLastSuccessAt = typeof survivorSync?.last_success_at === "string" ? survivorSync.last_success_at : "";
        const duplicateLastSuccessAt = typeof duplicateSync.last_success_at === "string" ? duplicateSync.last_success_at : "";
        const keepDuplicateRemote =
          Boolean(survivorRemoteId) &&
          Boolean(duplicateRemoteId) &&
          survivorRemoteId !== duplicateRemoteId &&
          duplicateLastSuccessAt > survivorLastSuccessAt;
        const mergedStatus =
          duplicateSync.status === "failed" || survivorSync?.status === "failed"
            ? "failed"
            : duplicateSync.status === "pending" || survivorSync?.status === "pending"
              ? "pending"
              : duplicateSync.status === "deferred" || survivorSync?.status === "deferred"
                ? "deferred"
                : "success";
        const mergedRemoteId =
          keepDuplicateRemote
            ? duplicateRemoteId
            : survivorRemoteId
              ? survivorRemoteId
              : duplicateRemoteId;
        const mergedMutationDate =
          typeof survivorSync?.mutation_date === "string"
            ? survivorSync.mutation_date
            : typeof duplicateSync.mutation_date === "string"
              ? duplicateSync.mutation_date
              : null;
        const mergedDeleted =
          Number(survivorSync?.deleted ?? 0) === 1 || Number(duplicateSync.deleted ?? 0) === 1
            ? 1
            : 0;
        const mergedLastAttempt =
          typeof survivorSync?.last_attempt_at === "string"
            ? survivorSync.last_attempt_at
            : typeof duplicateSync.last_attempt_at === "string"
              ? duplicateSync.last_attempt_at
              : null;
        const mergedLastSuccess =
          typeof survivorSync?.last_success_at === "string"
            ? survivorSync.last_success_at
            : typeof duplicateSync.last_success_at === "string"
              ? duplicateSync.last_success_at
              : null;
        const mergedLastError =
          typeof duplicateSync.last_error === "string"
            ? duplicateSync.last_error
            : typeof survivorSync?.last_error === "string"
              ? survivorSync.last_error
              : null;
        const mergedUpdatedAt =
          typeof survivorSync?.updated_at === "string"
            ? survivorSync.updated_at
            : typeof duplicateSync.updated_at === "string"
              ? duplicateSync.updated_at
              : new Date().toISOString();
        upsertSyncState.run(
          survivorId,
          mergedStatus,
          mergedRemoteId,
          mergedMutationDate,
          mergedDeleted,
          Number(survivorSync?.retry_count ?? 0) + Number(duplicateSync.retry_count ?? 0),
          mergedLastAttempt,
          mergedLastSuccess,
          mergedLastError,
          mergedUpdatedAt
        );
        if (
          survivorRemoteId &&
          duplicateRemoteId &&
          survivorRemoteId !== duplicateRemoteId
        ) {
          const orphanRemoteId = keepDuplicateRemote ? survivorRemoteId : duplicateRemoteId;
          const orphanSync = keepDuplicateRemote ? survivorSync! : duplicateSync;
          upsertSyncState.run(
            originalCardId,
            "deferred",
            orphanRemoteId,
            typeof orphanSync.mutation_date === "string" ? orphanSync.mutation_date : null,
            1,
            Number(orphanSync.retry_count ?? 0),
            typeof orphanSync.last_attempt_at === "string" ? orphanSync.last_attempt_at : null,
            typeof orphanSync.last_success_at === "string" ? orphanSync.last_success_at : null,
            typeof orphanSync.last_error === "string" ? orphanSync.last_error : null,
            typeof orphanSync.updated_at === "string" ? orphanSync.updated_at : new Date().toISOString()
          );
          continue;
        }
        deleteSyncState.run(originalCardId);
      }

      remove.run(originalCardId);
      continue;
    }
    if (stableId !== originalCardId) {
      database.prepare(`UPDATE cards SET card_id = ? WHERE card_id = ?`).run(stableId, originalCardId);
      renameReviewHistory.run(stableId, originalCardId);
      renameSyncState.run(stableId, originalCardId);
    }
    seen.set(canonicalKey, {
      ...row,
      card_id: stableId,
      source_thread_ids: sourceThreadIds
    });
    database.prepare(`UPDATE cards SET source_thread_ids = ? WHERE card_id = ?`).run(sourceThreadIds, stableId);
    updateCanonical.run(canonicalKey, stableId);
  }
}
