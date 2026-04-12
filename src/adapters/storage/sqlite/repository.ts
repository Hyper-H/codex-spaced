import { DatabaseSync } from "node:sqlite";
import { RecallRepository, ReviewHistoryEntry, SyncCandidate, SyncState } from "../../../core/contracts.js";
import { Card, DailySummary, LearningExtraction, LocalSessionBaseline, LocalSessionImportState, Thread, nowIso } from "../../../core/domain.js";
import { scheduleNextReview } from "../../../core/scheduler.js";

function toJson(value: unknown): string {
  return JSON.stringify(value);
}

function fromJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function comparableSummary(summary: DailySummary) {
  return {
    date: summary.date,
    title: summary.title,
    summary: summary.summary,
    topics: summary.topics,
    keyLearnings: summary.keyLearnings,
    problemsSolved: summary.problemsSolved,
    weakPoints: summary.weakPoints,
    reviewSuggestions: summary.reviewSuggestions,
    threadsCount: summary.threadsCount
  };
}

export class SqliteRepository implements RecallRepository {
  constructor(private readonly db: DatabaseSync) {}

  private getProjectSetting<T>(key: string): T | null {
    const row = this.db.prepare(`SELECT value_json FROM project_settings WHERE setting_key = ?`).get(key) as Record<string, unknown> | undefined;
    return row ? fromJson<T>(String(row.value_json)) : null;
  }

  private setProjectSetting(key: string, value: unknown): void {
    this.db.prepare(`
      INSERT INTO project_settings (setting_key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `).run(key, toJson(value), nowIso());
  }

  hasNonLocalThreads(): boolean {
    const row = this.db.prepare(`SELECT 1 AS present FROM threads WHERE source != 'codex-local-session' LIMIT 1`).get() as Record<string, unknown> | undefined;
    return Boolean(row);
  }

  hasLearningData(): boolean {
    const threadRow = this.db.prepare(`SELECT 1 AS present FROM threads LIMIT 1`).get() as Record<string, unknown> | undefined;
    if (threadRow) {
      return true;
    }
    const extractionRow = this.db.prepare(`SELECT 1 AS present FROM learning_extractions LIMIT 1`).get() as Record<string, unknown> | undefined;
    if (extractionRow) {
      return true;
    }
    const summaryRow = this.db.prepare(`SELECT 1 AS present FROM daily_summaries LIMIT 1`).get() as Record<string, unknown> | undefined;
    if (summaryRow) {
      return true;
    }
    const cardRow = this.db.prepare(`SELECT 1 AS present FROM cards LIMIT 1`).get() as Record<string, unknown> | undefined;
    return Boolean(cardRow);
  }

  hasLocalSessionImportData(): boolean {
    const row = this.db.prepare(`SELECT 1 AS present FROM local_session_import_state LIMIT 1`).get() as Record<string, unknown> | undefined;
    return Boolean(row);
  }

  getLocalSessionSetupAcknowledged(): boolean {
    return this.getProjectSetting<boolean>("local_session_setup_acknowledged") === true;
  }

  setLocalSessionSetupAcknowledged(value: boolean): void {
    this.setProjectSetting("local_session_setup_acknowledged", value);
  }

  upsertThreads(threads: Thread[]): number {
    const statement = this.db.prepare(`
      INSERT INTO threads (thread_id, title, created_at, date, source, messages_json, collected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        title = excluded.title,
        created_at = excluded.created_at,
        date = excluded.date,
        source = excluded.source,
        messages_json = excluded.messages_json,
        extracted_at = CASE
          WHEN threads.title != excluded.title
            OR threads.created_at != excluded.created_at
            OR threads.date != excluded.date
            OR threads.source != excluded.source
            OR threads.messages_json != excluded.messages_json
          THEN NULL
          ELSE threads.extracted_at
        END
    `);
    const deleteExtraction = this.db.prepare(`DELETE FROM learning_extractions WHERE thread_id = ?`);
    let written = 0;

    for (const thread of threads) {
      const existing = this.db.prepare(`SELECT title, created_at, date, source, messages_json FROM threads WHERE thread_id = ?`).get(thread.threadId) as Record<string, unknown> | undefined;
      const messagesJson = toJson(thread.messages);
      statement.run(
        thread.threadId,
        thread.title,
        thread.createdAt,
        thread.date,
        thread.source,
        messagesJson,
        nowIso()
      );
      const changed =
        existing &&
        (
          String(existing.title) !== thread.title ||
          String(existing.created_at) !== thread.createdAt ||
          String(existing.date) !== thread.date ||
          String(existing.source) !== thread.source ||
          String(existing.messages_json) !== messagesJson
        );
      if (changed) {
        deleteExtraction.run(thread.threadId);
        if (String(existing.date) !== thread.date) {
          this.removeDailySummary(String(existing.date));
        }
      }
      written += 1;
    }

    return written;
  }

  invalidateThreads(threadIds: string[]): void {
    if (threadIds.length === 0) {
      return;
    }

    const clearThread = this.db.prepare(`UPDATE threads SET extracted_at = NULL WHERE thread_id = ?`);
    const deleteExtraction = this.db.prepare(`DELETE FROM learning_extractions WHERE thread_id = ?`);
    for (const threadId of threadIds) {
      clearThread.run(threadId);
      deleteExtraction.run(threadId);
    }
  }

  listThreadsByDate(date: string): Thread[] {
    const statement = this.db.prepare(`
      SELECT thread_id, title, created_at, date, source, messages_json
      FROM threads
      WHERE date = ?
      ORDER BY created_at ASC
    `);
    return statement.all(date).map((row) => this.mapThreadRow(row));
  }

  listThreadsForForceRefresh(date: string): Thread[] {
    const statement = this.db.prepare(`
      SELECT thread_id, title, created_at, date, source, messages_json, extracted_at
      FROM threads
      WHERE date = ?
      ORDER BY
        CASE WHEN extracted_at IS NULL THEN 0 ELSE 1 END ASC,
        extracted_at ASC,
        created_at ASC
    `);
    return statement.all(date).map((row) => this.mapThreadRow(row));
  }

  removeMissingThreadsForDate(date: string, activeThreadIds: string[]): string[] {
    const existing = this.listThreadsByDate(date).map((thread) => thread.threadId);
    const activeSet = new Set(activeThreadIds);
    const removedThreadIds = existing.filter((threadId) => !activeSet.has(threadId));

    if (removedThreadIds.length === 0) {
      return [];
    }

    const deleteExtraction = this.db.prepare(`DELETE FROM learning_extractions WHERE thread_id = ?`);
    const deleteThread = this.db.prepare(`DELETE FROM threads WHERE thread_id = ?`);

    for (const threadId of removedThreadIds) {
      deleteExtraction.run(threadId);
      deleteThread.run(threadId);
    }

    return removedThreadIds;
  }

  listUnextractedThreadsByDate(date: string): Thread[] {
    const statement = this.db.prepare(`
      SELECT thread_id, title, created_at, date, source, messages_json
      FROM threads
      WHERE date = ? AND extracted_at IS NULL
      ORDER BY created_at ASC
    `);
    return statement.all(date).map((row) => this.mapThreadRow(row));
  }

  saveExtractions(extractions: LearningExtraction[]): number {
    const statement = this.db.prepare(`
      INSERT INTO learning_extractions (
        thread_id, date, problem, resolution, learned_points_json,
        review_worthy_points_json, worth_recording, tags_json, generated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        date = excluded.date,
        problem = excluded.problem,
        resolution = excluded.resolution,
        learned_points_json = excluded.learned_points_json,
        review_worthy_points_json = excluded.review_worthy_points_json,
        worth_recording = excluded.worth_recording,
        tags_json = excluded.tags_json,
        generated_at = excluded.generated_at
    `);
    const markThread = this.db.prepare(`UPDATE threads SET extracted_at = ? WHERE thread_id = ?`);
    let written = 0;

    for (const extraction of extractions) {
      const generatedAt = nowIso();
      statement.run(
        extraction.threadId,
        extraction.date,
        extraction.problem,
        extraction.resolution,
        toJson(extraction.learnedPoints),
        toJson(extraction.reviewWorthyPoints),
        extraction.worthRecording ? 1 : 0,
        toJson(extraction.tags),
        generatedAt
      );
      markThread.run(generatedAt, extraction.threadId);
      written += 1;
    }

    return written;
  }

  listExtractionsByDate(date: string): LearningExtraction[] {
    const statement = this.db.prepare(`
      SELECT thread_id, date, problem, resolution, learned_points_json,
             review_worthy_points_json, worth_recording, tags_json
      FROM learning_extractions
      WHERE date = ?
      ORDER BY thread_id ASC
    `);

    return statement.all(date).map((row) => ({
      threadId: String(row.thread_id),
      date: String(row.date),
      problem: String(row.problem),
      resolution: String(row.resolution),
      learnedPoints: fromJson(String(row.learned_points_json)),
      reviewWorthyPoints: fromJson(String(row.review_worthy_points_json)),
      worthRecording: Number(row.worth_recording) === 1,
      tags: fromJson(String(row.tags_json))
    }));
  }

  listExtractionsByThreadIds(threadIds: string[]): LearningExtraction[] {
    if (threadIds.length === 0) {
      return [];
    }

    const placeholders = threadIds.map(() => "?").join(", ");
    const statement = this.db.prepare(`
      SELECT thread_id, date, problem, resolution, learned_points_json,
             review_worthy_points_json, worth_recording, tags_json
      FROM learning_extractions
      WHERE thread_id IN (${placeholders})
      ORDER BY date ASC, thread_id ASC
    `);

    return statement.all(...threadIds).map((row) => ({
      threadId: String(row.thread_id),
      date: String(row.date),
      problem: String(row.problem),
      resolution: String(row.resolution),
      learnedPoints: fromJson(String(row.learned_points_json)),
      reviewWorthyPoints: fromJson(String(row.review_worthy_points_json)),
      worthRecording: Number(row.worth_recording) === 1,
      tags: fromJson(String(row.tags_json))
    }));
  }

  listAllExtractions(): LearningExtraction[] {
    const statement = this.db.prepare(`
      SELECT thread_id, date, problem, resolution, learned_points_json,
             review_worthy_points_json, worth_recording, tags_json
      FROM learning_extractions
      ORDER BY date ASC, thread_id ASC
    `);

    return statement.all().map((row) => ({
      threadId: String(row.thread_id),
      date: String(row.date),
      problem: String(row.problem),
      resolution: String(row.resolution),
      learnedPoints: fromJson(String(row.learned_points_json)),
      reviewWorthyPoints: fromJson(String(row.review_worthy_points_json)),
      worthRecording: Number(row.worth_recording) === 1,
      tags: fromJson(String(row.tags_json))
    }));
  }

  saveDailySummary(summary: DailySummary): void {
    const existing = this.getDailySummary(summary.date);
    if (existing && toJson(comparableSummary(existing)) === toJson(comparableSummary(summary))) {
      return;
    }
    const statement = this.db.prepare(`
      INSERT INTO daily_summaries (date, title, summary_json, generated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        title = excluded.title,
        summary_json = excluded.summary_json,
        generated_at = excluded.generated_at
    `);
    statement.run(summary.date, summary.title, toJson(summary), summary.generatedAt);
    this.markSyncPending("daily_summary", summary.date, summary.date);
  }

  getDailySummary(date: string): DailySummary | null {
    const statement = this.db.prepare(`SELECT summary_json FROM daily_summaries WHERE date = ?`);
    const row = statement.get(date);
    return row ? fromJson<DailySummary>(String(row.summary_json)) : null;
  }

  removeDailySummary(date: string): void {
    this.db.prepare(`DELETE FROM daily_summaries WHERE date = ?`).run(date);
    const syncState = this.getSyncState("daily_summary", date);
    if (syncState?.remoteId) {
      this.markSyncDeleted("daily_summary", date, date);
      return;
    }
    this.clearSyncState("daily_summary", date);
  }

  saveCards(cards: Card[], queueSync = true, mutationDate?: string): number {
    const insertStatement = this.db.prepare(`
      INSERT INTO cards (
        card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
        source_thread_ids, first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET
        canonical_key = excluded.canonical_key,
        question = excluded.question,
        answer = excluded.answer,
        key_points_json = excluded.key_points_json,
        tags_json = excluded.tags_json,
        source_thread_ids = excluded.source_thread_ids,
        review_stage = excluded.review_stage,
        last_reviewed_at = excluded.last_reviewed_at,
        next_review_at = excluded.next_review_at,
        difficulty = excluded.difficulty,
        status = excluded.status
    `);
    const updateExistingByCanonicalKey = this.db.prepare(`
      UPDATE cards
      SET question = ?,
          answer = ?,
          key_points_json = ?,
          tags_json = ?,
          first_learned_at = ?,
          next_review_at = ?,
          status = ?,
          source_thread_id = ?,
          source_thread_ids = ?
      WHERE canonical_key = ?
    `);
    const existingByCanonicalKey = this.db.prepare(`
      SELECT card_id FROM cards WHERE canonical_key = ?
    `);
    const existingSourceThreadIds = this.db.prepare(`
      SELECT source_thread_ids FROM cards WHERE card_id = ?
    `);
    let written = 0;

    for (const card of cards) {
      const existing = existingByCanonicalKey.get(card.canonicalKey);
      if (existing) {
        const existingCard = this.getCardById(String(existing.card_id));
        const existingSyncState = this.getSyncState("card", String(existing.card_id));
        const existingSourceIdsValue = existingSourceThreadIds.get(String(existing.card_id)) as Record<string, unknown> | undefined;
        const mergedSourceThreadIds = `|${[...new Set(
          `${String(existingSourceIdsValue?.source_thread_ids ?? `|${existingCard?.sourceThreadId ?? card.sourceThreadId}|`)}|${card.sourceThreadIds.join("|")}|`
            .split("|")
            .map((value) => value.trim())
            .filter(Boolean)
        )].join("|")}|`;
        const mergedFirstLearnedAt =
          existingCard && existingCard.firstLearnedAt < card.firstLearnedAt
            ? existingCard.firstLearnedAt
            : card.firstLearnedAt;
        const mergedNextReviewAt =
          existingCard && existingCard.lastReviewedAt === null && existingCard.reviewStage === 0
            ? scheduleNextReview(mergedFirstLearnedAt, 0)
            : existingCard?.nextReviewAt ?? card.nextReviewAt;
        const mergedSourceThreadId =
          existingCard && existingCard.firstLearnedAt <= card.firstLearnedAt
            ? existingCard.sourceThreadId
            : card.sourceThreadId;
        const mergedStatus =
          existingCard?.status === "suspended"
            ? "suspended"
            : card.status;
        const shouldUpdate =
          !existingCard ||
          existingCard.question !== card.question ||
          existingCard.answer !== card.answer ||
          toJson(existingCard.keyPoints) !== toJson(card.keyPoints) ||
          toJson(existingCard.tags) !== toJson(card.tags) ||
          existingCard.firstLearnedAt !== mergedFirstLearnedAt ||
          existingCard.nextReviewAt !== mergedNextReviewAt ||
          existingCard.status !== mergedStatus ||
          String(existingSourceIdsValue?.source_thread_ids ?? "") !== mergedSourceThreadIds;
        if (shouldUpdate) {
          updateExistingByCanonicalKey.run(
            card.question,
            card.answer,
            toJson(card.keyPoints),
            toJson(card.tags),
            mergedFirstLearnedAt,
            mergedNextReviewAt,
            mergedStatus,
            mergedSourceThreadId,
            mergedSourceThreadIds,
            card.canonicalKey
          );
          if (queueSync) {
            this.markAnkiSyncPending(String(existing.card_id), mutationDate ?? card.firstLearnedAt);
            this.markSyncPending("card", String(existing.card_id), mutationDate ?? card.firstLearnedAt);
          } else {
            this.markAnkiSyncDeferred(String(existing.card_id), mutationDate ?? card.firstLearnedAt);
            if (existingSyncState) {
              this.markSyncDeferred("card", String(existing.card_id), mutationDate ?? card.firstLearnedAt);
            }
          }
        } else if (queueSync && (!existingSyncState || existingSyncState.status === "deferred")) {
          this.markAnkiSyncPending(String(existing.card_id), mutationDate ?? card.firstLearnedAt);
          this.markSyncPending("card", String(existing.card_id), mutationDate ?? card.firstLearnedAt);
        } else if (!queueSync) {
          this.markAnkiSyncDeferred(String(existing.card_id), mutationDate ?? card.firstLearnedAt);
        }
      } else {
        const existingById = this.getCardById(card.cardId);
        const existingSyncState = existingById ? this.getSyncState("card", card.cardId) : null;
        if (
          existingById &&
          existingById.question === card.question &&
          existingById.answer === card.answer &&
          toJson(existingById.keyPoints) === toJson(card.keyPoints) &&
          toJson(existingById.tags) === toJson(card.tags) &&
          existingById.firstLearnedAt === card.firstLearnedAt &&
          existingById.nextReviewAt === card.nextReviewAt &&
          existingById.status === card.status &&
          existingById.sourceThreadIds.join("|") === card.sourceThreadIds.join("|")
        ) {
          if (queueSync && (!existingSyncState || existingSyncState.status === "deferred")) {
            this.markAnkiSyncPending(card.cardId, mutationDate ?? card.firstLearnedAt);
            this.markSyncPending("card", card.cardId, mutationDate ?? card.firstLearnedAt);
          } else if (!queueSync) {
            this.markAnkiSyncDeferred(card.cardId, mutationDate ?? card.firstLearnedAt);
            if (existingSyncState) {
              this.markSyncDeferred("card", card.cardId, mutationDate ?? card.firstLearnedAt);
            }
          }
          written += 1;
          continue;
        }

        insertStatement.run(
          card.cardId,
          card.canonicalKey,
          card.question,
          card.answer,
          toJson(card.keyPoints),
          toJson(card.tags),
          card.sourceThreadId,
          `|${card.sourceThreadIds.join("|")}|`,
          card.firstLearnedAt,
          card.reviewStage,
          card.lastReviewedAt,
          card.nextReviewAt,
          card.difficulty,
          card.status,
          nowIso()
        );
        if (queueSync) {
          this.markAnkiSyncPending(card.cardId, mutationDate ?? card.firstLearnedAt);
          this.markSyncPending("card", card.cardId, mutationDate ?? card.firstLearnedAt);
        } else {
          this.markAnkiSyncDeferred(card.cardId, mutationDate ?? card.firstLearnedAt);
        }
      }
      written += 1;
    }

    return written;
  }

  removeObsoleteCardsForDate(date: string, sourceThreadIds: string[], activeCardIds: string[], pruneThreadIds: string[] = sourceThreadIds, queueSync = true): number {
    if (sourceThreadIds.length === 0) {
      return 0;
    }

    const likeClause = sourceThreadIds.map(() => `source_thread_ids LIKE ? ESCAPE '\\'`).join(" OR ");
    const staleQuery = `
      SELECT card_id
      FROM cards
      WHERE (${likeClause})
    `;
    const likeValues = sourceThreadIds.map((threadId) => {
      const escaped = threadId.replace(/([%_\\])/g, "\\$1");
      return `%|${escaped}|%`;
    });
    const staleRows = this.db.prepare(staleQuery).all(...likeValues);
    const deleteCard = this.db.prepare(`DELETE FROM cards WHERE card_id = ?`);
    const deleteReviewHistory = this.db.prepare(`DELETE FROM review_history WHERE card_id = ?`);
    const selectSourceThreadIds = this.db.prepare(`
      SELECT source_thread_ids, source_thread_id, first_learned_at, review_stage, last_reviewed_at, next_review_at
      FROM cards
      WHERE card_id = ?
    `);
    const updateSourceThreadIds = this.db.prepare(`
      UPDATE cards
      SET source_thread_ids = ?, source_thread_id = ?, first_learned_at = ?, next_review_at = ?
      WHERE card_id = ?
    `);
    const selectEarliestSourceDate = this.db.prepare(`
      SELECT MIN(date) AS min_date
      FROM learning_extractions
      WHERE thread_id = ?
    `);

    for (const row of staleRows) {
      const cardId = String(row.card_id);
      if (activeCardIds.includes(cardId)) {
        const sourceData = selectSourceThreadIds.get(cardId) as Record<string, unknown> | undefined;
        const currentSourceIds = String(sourceData?.source_thread_ids ?? "");
        const currentSourceThreadId = String(sourceData?.source_thread_id ?? "");
        const remainingSourceIds = String(sourceData?.source_thread_ids ?? "")
          .split("|")
          .map((value) => value.trim())
          .filter(Boolean)
          .filter((threadId) => !pruneThreadIds.includes(threadId));
        if (remainingSourceIds.length > 0) {
          const nextSourceIds = `|${remainingSourceIds.join("|")}|`;
          const sourceDates = remainingSourceIds
            .map((threadId) => {
              const row = selectEarliestSourceDate.get(threadId) as Record<string, unknown> | undefined;
              return row?.min_date ? String(row.min_date) : null;
            })
            .filter((value): value is string => Boolean(value))
            .sort();
          const nextSourceThreadId = sourceDates.length > 0
            ? remainingSourceIds
                .map((threadId) => ({
                  threadId,
                  date: String((selectEarliestSourceDate.get(threadId) as Record<string, unknown> | undefined)?.min_date ?? "9999-99-99")
                }))
                .sort((left, right) => left.date.localeCompare(right.date) || left.threadId.localeCompare(right.threadId))[0]!.threadId
            : remainingSourceIds[0]!;
          const currentFirstLearnedAt = String(sourceData?.first_learned_at ?? "");
          const nextFirstLearnedAt = sourceDates[0] ?? currentFirstLearnedAt;
          const currentNextReviewAt = String(sourceData?.next_review_at ?? "");
          const reviewStage = Number(sourceData?.review_stage ?? 0);
          const lastReviewedAt = sourceData?.last_reviewed_at ? String(sourceData.last_reviewed_at) : null;
          const nextNextReviewAt =
            lastReviewedAt === null && reviewStage === 0
              ? scheduleNextReview(nextFirstLearnedAt, 0)
              : currentNextReviewAt;
          if (
            currentSourceIds !== nextSourceIds ||
            currentSourceThreadId !== nextSourceThreadId ||
            currentFirstLearnedAt !== nextFirstLearnedAt ||
            currentNextReviewAt !== nextNextReviewAt
          ) {
            updateSourceThreadIds.run(nextSourceIds, nextSourceThreadId, nextFirstLearnedAt, nextNextReviewAt, cardId);
            if (queueSync) {
              this.markAnkiSyncPending(cardId, nextFirstLearnedAt);
              this.markSyncPending("card", cardId, nextFirstLearnedAt);
            } else {
              this.markAnkiSyncDeferred(cardId, nextFirstLearnedAt);
              this.markSyncDeferred("card", cardId, nextFirstLearnedAt);
            }
          }
          continue;
        }
      }
      const syncState = this.getSyncState("card", cardId);
      if (syncState?.remoteId) {
        if (queueSync) {
          this.markSyncDeleted("card", cardId, date);
        } else {
          this.markSyncDeferred("card", cardId, date, true);
        }
      } else {
        this.clearSyncState("card", cardId);
      }
      deleteReviewHistory.run(cardId);
      deleteCard.run(cardId);
    }

    return staleRows.length;
  }

  listCardsByDate(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
             source_thread_ids,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
             anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
      FROM cards
      WHERE first_learned_at = ?
      ORDER BY question ASC
    `);
    return statement.all(date).map((row) => this.mapCardRow(row));
  }

  listCardsTouchedOnDate(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
             source_thread_ids,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
             anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
      FROM cards
      WHERE COALESCE(anki_mutation_date, first_learned_at) = ?
      ORDER BY question ASC
    `);
    return statement.all(date).map((row) => this.mapCardRow(row));
  }

  listAnkiSyncCards(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
             source_thread_ids,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
             anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
      FROM cards
      WHERE anki_sync_status IN ('pending', 'failed') AND COALESCE(anki_mutation_date, first_learned_at) <= ?
      ORDER BY COALESCE(anki_mutation_date, first_learned_at) ASC, question ASC
    `);
    return statement.all(date).map((row) => this.mapCardRow(row));
  }

  listDueCards(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
             source_thread_ids,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
             anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
      FROM cards
      WHERE status = 'active' AND next_review_at <= ?
      ORDER BY next_review_at ASC, question ASC
    `);
    return statement.all(date).map((row) => this.mapCardRow(row));
  }

  getCardById(cardId: string): Card | null {
    const statement = this.db.prepare(`
      SELECT card_id, canonical_key, question, answer, key_points_json, tags_json, source_thread_id,
             source_thread_ids,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status, anki_note_id, anki_card_ids_json, anki_sync_status,
             anki_mutation_date, anki_retry_count, anki_last_attempt_at, anki_last_success_at, anki_last_error
      FROM cards
      WHERE card_id = ?
    `);
    const row = statement.get(cardId);
    return row ? this.mapCardRow(row) : null;
  }

  recordReview(entry: ReviewHistoryEntry): void {
    const insertHistory = this.db.prepare(`
      INSERT INTO review_history (
        card_id, reviewed_on, previous_stage, next_stage, grade,
        previous_next_review_at, next_review_at, recorded_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateCard = this.db.prepare(`
      UPDATE cards
      SET review_stage = ?, next_review_at = ?, difficulty = ?, last_reviewed_at = ?
      WHERE card_id = ?
    `);

    insertHistory.run(
      entry.cardId,
      entry.reviewedOn,
      entry.previousStage,
      entry.nextStage,
      entry.grade,
      entry.previousNextReviewAt,
      entry.nextReviewAt,
      entry.recordedAt
    );
    updateCard.run(entry.nextStage, entry.nextReviewAt, entry.grade, entry.reviewedOn, entry.cardId);
  }

  listReviewHistory(cardId: string): ReviewHistoryEntry[] {
    const statement = this.db.prepare(`
      SELECT card_id, reviewed_on, previous_stage, next_stage, grade,
             previous_next_review_at, next_review_at, recorded_at
      FROM review_history
      WHERE card_id = ?
      ORDER BY review_id ASC
    `);

    return statement.all(cardId).map((row) => ({
      cardId: String(row.card_id),
      reviewedOn: String(row.reviewed_on),
      previousStage: Number(row.previous_stage),
      nextStage: Number(row.next_stage),
      grade: String(row.grade) as Card["difficulty"],
      previousNextReviewAt: String(row.previous_next_review_at),
      nextReviewAt: String(row.next_review_at),
      recordedAt: String(row.recorded_at)
    }));
  }

  listSyncCandidates(date: string): SyncCandidate[] {
    const syncRows = this.db.prepare(`
      SELECT entity_type, entity_id, status, remote_id, mutation_date, deleted
      FROM sync_state
      WHERE status IN ('pending', 'failed', 'deferred')
    `).all();
    const candidates: SyncCandidate[] = [];

    for (const row of syncRows) {
      const entityType = String(row.entity_type) as SyncCandidate["entityType"];
      const entityId = String(row.entity_id);
      const remoteId = row.remote_id ? String(row.remote_id) : null;
      const mutationDate = row.mutation_date ? String(row.mutation_date) : null;
      const deleted = Number(row.deleted) === 1;

      if (entityType === "daily_summary") {
        const summary = this.getDailySummary(entityId);
        if (deleted && remoteId && mutationDate && mutationDate <= date) {
          candidates.push({
            entityType,
            entityId,
            remoteId,
            payload: null,
            deleted: true
          });
          continue;
        }
        if (summary && (mutationDate ?? summary.date) <= date) {
          candidates.push({
            entityType,
            entityId,
            remoteId,
            payload: summary,
            deleted: false
          });
        }
        continue;
      }

      const card = this.getCardById(entityId);
      if (deleted && remoteId && mutationDate && mutationDate <= date) {
        candidates.push({
          entityType,
          entityId,
          remoteId,
          payload: null,
          deleted: true
        });
        continue;
      }
      if (card && String(row.status) !== "deferred") {
        const effectiveDate = mutationDate ?? card.lastReviewedAt ?? card.firstLearnedAt;
        if (effectiveDate <= date) {
          candidates.push({
            entityType,
            entityId,
            remoteId,
            payload: card,
            deleted: false
          });
        }
      }
    }

    return candidates;
  }

  getSyncState(entityType: "daily_summary" | "card", entityId: string): SyncState | null {
    const statement = this.db.prepare(`
      SELECT entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count, last_attempt_at,
             last_success_at, last_error
      FROM sync_state
      WHERE entity_type = ? AND entity_id = ?
    `);
    const row = statement.get(entityType, entityId);
    if (!row) {
      return null;
    }

    return {
      entityType: String(row.entity_type) as SyncState["entityType"],
      entityId: String(row.entity_id),
      status: String(row.status) as SyncState["status"],
      remoteId: row.remote_id ? String(row.remote_id) : null,
      mutationDate: row.mutation_date ? String(row.mutation_date) : null,
      deleted: Number(row.deleted) === 1,
      retryCount: Number(row.retry_count),
      lastAttemptAt: row.last_attempt_at ? String(row.last_attempt_at) : null,
      lastSuccessAt: row.last_success_at ? String(row.last_success_at) : null,
      lastError: row.last_error ? String(row.last_error) : null
    };
  }

  markSyncPending(entityType: "daily_summary" | "card", entityId: string, mutationDate: string): void {
    const current = this.getSyncState(entityType, entityId);
    const statement = this.db.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES (?, ?, 'pending', ?, ?, 0, ?, NULL, NULL, NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        status = 'pending',
        remote_id = excluded.remote_id,
        mutation_date = excluded.mutation_date,
        deleted = 0,
        retry_count = excluded.retry_count,
        last_attempt_at = NULL,
        last_success_at = NULL,
        last_error = NULL,
        updated_at = excluded.updated_at
    `);
    statement.run(entityType, entityId, current?.remoteId ?? null, mutationDate, current?.retryCount ?? 0, nowIso());
  }

  markSyncDeferred(entityType: "daily_summary" | "card", entityId: string, mutationDate: string, deleted = false): void {
    const current = this.getSyncState(entityType, entityId);
    const statement = this.db.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES (?, ?, 'deferred', ?, ?, ?, ?, NULL, ?, NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        status = 'deferred',
        remote_id = excluded.remote_id,
        mutation_date = excluded.mutation_date,
        deleted = excluded.deleted,
        retry_count = excluded.retry_count,
        last_success_at = excluded.last_success_at,
        last_error = NULL,
        updated_at = excluded.updated_at
    `);
    statement.run(
      entityType,
      entityId,
      current?.remoteId ?? null,
      mutationDate,
      deleted ? 1 : 0,
      current?.retryCount ?? 0,
      current?.lastSuccessAt ?? null,
      nowIso()
    );
  }

  markSyncDeleted(entityType: "daily_summary" | "card", entityId: string, mutationDate: string): void {
    const current = this.getSyncState(entityType, entityId);
    if (!current?.remoteId) {
      this.clearSyncState(entityType, entityId);
      return;
    }

    const statement = this.db.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES (?, ?, 'pending', ?, ?, 1, ?, NULL, NULL, NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        status = 'pending',
        remote_id = excluded.remote_id,
        mutation_date = excluded.mutation_date,
        deleted = 1,
        retry_count = excluded.retry_count,
        last_error = NULL,
        updated_at = excluded.updated_at
    `);
    statement.run(entityType, entityId, current.remoteId, mutationDate, current.retryCount, nowIso());
  }

  markSyncSuccess(entityType: "daily_summary" | "card", entityId: string, remoteId: string): void {
    const current = this.getSyncState(entityType, entityId);
    if (current?.deleted) {
      this.clearSyncState(entityType, entityId);
      return;
    }
    const statement = this.db.prepare(`
      UPDATE sync_state
      SET status = 'success',
          remote_id = ?,
          deleted = 0,
          last_attempt_at = ?,
          last_success_at = ?,
          last_error = NULL,
          updated_at = ?
      WHERE entity_type = ? AND entity_id = ?
    `);
    const timestamp = nowIso();
    statement.run(remoteId, timestamp, timestamp, timestamp, entityType, entityId);
  }

  markSyncFailure(entityType: "daily_summary" | "card", entityId: string, error: string): void {
    const current = this.getSyncState(entityType, entityId);
    const statement = this.db.prepare(`
      INSERT INTO sync_state (
        entity_type, entity_id, status, remote_id, mutation_date, deleted, retry_count,
        last_attempt_at, last_success_at, last_error, updated_at
      )
      VALUES (?, ?, 'failed', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        status = 'failed',
        remote_id = excluded.remote_id,
        mutation_date = excluded.mutation_date,
        deleted = excluded.deleted,
        retry_count = excluded.retry_count,
        last_attempt_at = excluded.last_attempt_at,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    statement.run(
      entityType,
      entityId,
      current?.remoteId ?? null,
      current?.mutationDate ?? null,
      current?.deleted ? 1 : 0,
      (current?.retryCount ?? 0) + 1,
      timestamp,
      current?.lastSuccessAt ?? null,
      error,
      timestamp
    );
  }

  clearSyncState(entityType: "daily_summary" | "card", entityId: string): void {
    this.db.prepare(`DELETE FROM sync_state WHERE entity_type = ? AND entity_id = ?`).run(entityType, entityId);
  }

  getLocalSessionBaseline(): LocalSessionBaseline | null {
    const row = this.db.prepare(`
      SELECT value_json
      FROM project_settings
      WHERE setting_key = 'local_session_baseline'
    `).get() as Record<string, unknown> | undefined;
    return row ? fromJson<LocalSessionBaseline>(String(row.value_json)) : null;
  }

  setLocalSessionBaseline(baseline: LocalSessionBaseline): void {
    this.db.prepare(`
      INSERT INTO project_settings (setting_key, value_json, updated_at)
      VALUES ('local_session_baseline', ?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `).run(toJson(baseline), nowIso());
  }

  getLocalSessionImportState(sessionId: string): LocalSessionImportState | null {
    const row = this.db.prepare(`
      SELECT
        session_id, thread_id, root_kind, session_path, date, file_size, file_mtime_ms,
        content_hash, first_seen_at, last_seen_at, imported_at
      FROM local_session_import_state
      WHERE session_id = ?
    `).get(sessionId) as Record<string, unknown> | undefined;

    return row ? this.mapLocalSessionImportStateRow(row) : null;
  }

  saveLocalSessionImportStates(states: LocalSessionImportState[]): number {
    const statement = this.db.prepare(`
      INSERT INTO local_session_import_state (
        session_id, thread_id, root_kind, session_path, date, file_size, file_mtime_ms,
        content_hash, first_seen_at, last_seen_at, imported_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        thread_id = excluded.thread_id,
        root_kind = excluded.root_kind,
        session_path = excluded.session_path,
        date = excluded.date,
        file_size = excluded.file_size,
        file_mtime_ms = excluded.file_mtime_ms,
        content_hash = excluded.content_hash,
        first_seen_at = CASE
          WHEN local_session_import_state.first_seen_at = '' THEN excluded.first_seen_at
          ELSE local_session_import_state.first_seen_at
        END,
        last_seen_at = excluded.last_seen_at,
        imported_at = excluded.imported_at
    `);

    for (const state of states) {
      const current = this.getLocalSessionImportState(state.sessionId);
      statement.run(
        state.sessionId,
        state.threadId,
        state.rootKind,
        state.sessionPath,
        state.date,
        state.fileSize,
        state.fileMtimeMs,
        state.contentHash,
        current?.firstSeenAt ?? state.firstSeenAt,
        state.lastSeenAt,
        state.importedAt
      );
    }

    return states.length;
  }

  listLocalSessionImportStatesByDate(date: string): LocalSessionImportState[] {
    return this.db.prepare(`
      SELECT
        session_id, thread_id, root_kind, session_path, date, file_size, file_mtime_ms,
        content_hash, first_seen_at, last_seen_at, imported_at
      FROM local_session_import_state
      WHERE date = ?
      ORDER BY session_path ASC
    `).all(date).map((row) => this.mapLocalSessionImportStateRow(row as Record<string, unknown>));
  }

  markAnkiSyncPending(cardId: string, mutationDate: string): void {
    this.db.prepare(`
      UPDATE cards
      SET anki_sync_status = 'pending',
          anki_mutation_date = ?,
          anki_last_attempt_at = NULL,
          anki_last_error = NULL
      WHERE card_id = ?
    `).run(mutationDate, cardId);
  }

  markAnkiSyncDeferred(cardId: string, mutationDate: string): void {
    this.db.prepare(`
      UPDATE cards
      SET anki_sync_status = 'deferred',
          anki_mutation_date = ?,
          anki_last_error = NULL
      WHERE card_id = ?
    `).run(mutationDate, cardId);
  }

  markAnkiSyncSuccess(cardId: string, noteId: string, cardIds: string[]): void {
    const timestamp = nowIso();
    this.db.prepare(`
      UPDATE cards
      SET anki_note_id = ?,
          anki_card_ids_json = ?,
          anki_sync_status = 'success',
          anki_last_attempt_at = ?,
          anki_last_success_at = ?,
          anki_last_error = NULL
      WHERE card_id = ?
    `).run(noteId, toJson(cardIds), timestamp, timestamp, cardId);
  }

  markAnkiSyncFailure(cardId: string, error: string): void {
    const timestamp = nowIso();
    this.db.prepare(`
      UPDATE cards
      SET anki_sync_status = 'failed',
          anki_retry_count = COALESCE(anki_retry_count, 0) + 1,
          anki_last_attempt_at = ?,
          anki_last_error = ?
      WHERE card_id = ?
    `).run(timestamp, error, cardId);
  }

  private mapThreadRow(row: Record<string, unknown>): Thread {
    return {
      threadId: String(row.thread_id),
      title: String(row.title),
      createdAt: String(row.created_at),
      date: String(row.date),
      source: String(row.source),
      messages: fromJson(String(row.messages_json))
    };
  }

  private mapCardRow(row: Record<string, unknown>): Card {
    return {
      cardId: String(row.card_id),
      canonicalKey: String(row.canonical_key),
      question: String(row.question),
      answer: String(row.answer),
      keyPoints: fromJson(String(row.key_points_json)),
      tags: fromJson(String(row.tags_json)),
      sourceThreadId: String(row.source_thread_id),
      sourceThreadIds: String(row.source_thread_ids ?? `|${row.source_thread_id}|`)
        .split("|")
        .map((value) => value.trim())
        .filter(Boolean),
      firstLearnedAt: String(row.first_learned_at),
      reviewStage: Number(row.review_stage),
      lastReviewedAt: row.last_reviewed_at ? String(row.last_reviewed_at) : null,
      nextReviewAt: String(row.next_review_at),
      difficulty: String(row.difficulty) as Card["difficulty"],
      status: String(row.status) as Card["status"],
      ankiNoteId: row.anki_note_id ? String(row.anki_note_id) : null,
      ankiCardIds: row.anki_card_ids_json ? fromJson(String(row.anki_card_ids_json)) : [],
      ankiSyncStatus: String(row.anki_sync_status ?? "not_synced") as Exclude<Card["ankiSyncStatus"], undefined>,
      ankiMutationDate: row.anki_mutation_date ? String(row.anki_mutation_date) : null,
      ankiRetryCount: Number(row.anki_retry_count ?? 0),
      ankiLastAttemptAt: row.anki_last_attempt_at ? String(row.anki_last_attempt_at) : null,
      ankiLastSuccessAt: row.anki_last_success_at ? String(row.anki_last_success_at) : null,
      ankiLastError: row.anki_last_error ? String(row.anki_last_error) : null
    };
  }

  private mapLocalSessionImportStateRow(row: Record<string, unknown>): LocalSessionImportState {
    return {
      sessionId: String(row.session_id),
      threadId: String(row.thread_id),
      rootKind: String(row.root_kind) as LocalSessionImportState["rootKind"],
      sessionPath: String(row.session_path),
      date: String(row.date),
      fileSize: Number(row.file_size),
      fileMtimeMs: Number(row.file_mtime_ms),
      contentHash: String(row.content_hash),
      firstSeenAt: String(row.first_seen_at),
      lastSeenAt: String(row.last_seen_at),
      importedAt: String(row.imported_at)
    };
  }
}
