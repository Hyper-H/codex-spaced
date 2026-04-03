import { DatabaseSync } from "node:sqlite";
import { Card, DailySummary, LearningExtraction, Thread, nowIso } from "../../../core/domain.js";

interface SyncPreviewItem {
  entityType: "daily_summary" | "card";
  entityId: string;
  payload: unknown;
}

function toJson(value: unknown): string {
  return JSON.stringify(value);
}

function fromJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

export class SqliteRepository {
  constructor(private readonly db: DatabaseSync) {}

  upsertThreads(threads: Thread[]): number {
    const statement = this.db.prepare(`
      INSERT INTO threads (thread_id, title, created_at, date, source, messages_json, collected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET
        title = excluded.title,
        created_at = excluded.created_at,
        date = excluded.date,
        source = excluded.source,
        messages_json = excluded.messages_json
    `);
    let written = 0;

    for (const thread of threads) {
      statement.run(
        thread.threadId,
        thread.title,
        thread.createdAt,
        thread.date,
        thread.source,
        toJson(thread.messages),
        nowIso()
      );
      written += 1;
    }

    return written;
  }

  listThreadsByDate(date: string): Thread[] {
    const statement = this.db.prepare(`
      SELECT thread_id, title, created_at, date, source, messages_json
      FROM threads
      WHERE date = ?
      ORDER BY created_at ASC
    `);

    return statement.all(date).map((row) => ({
      threadId: String(row.thread_id),
      title: String(row.title),
      createdAt: String(row.created_at),
      date: String(row.date),
      source: String(row.source),
      messages: fromJson(String(row.messages_json))
    }));
  }

  listUnextractedThreadsByDate(date: string): Thread[] {
    const statement = this.db.prepare(`
      SELECT thread_id, title, created_at, date, source, messages_json
      FROM threads
      WHERE date = ? AND extracted_at IS NULL
      ORDER BY created_at ASC
    `);

    return statement.all(date).map((row) => ({
      threadId: String(row.thread_id),
      title: String(row.title),
      createdAt: String(row.created_at),
      date: String(row.date),
      source: String(row.source),
      messages: fromJson(String(row.messages_json))
    }));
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

  saveDailySummary(summary: DailySummary): void {
    const statement = this.db.prepare(`
      INSERT INTO daily_summaries (date, title, summary_json, generated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        title = excluded.title,
        summary_json = excluded.summary_json,
        generated_at = excluded.generated_at
    `);
    statement.run(summary.date, summary.title, toJson(summary), summary.generatedAt);
    this.markSyncPending("daily_summary", summary.date);
  }

  getDailySummary(date: string): DailySummary | null {
    const statement = this.db.prepare(`SELECT summary_json FROM daily_summaries WHERE date = ?`);
    const row = statement.get(date);
    return row ? fromJson<DailySummary>(String(row.summary_json)) : null;
  }

  saveCards(cards: Card[]): number {
    const statement = this.db.prepare(`
      INSERT INTO cards (
        card_id, question, answer, key_points_json, tags_json, source_thread_id,
        first_learned_at, review_stage, last_reviewed_at, next_review_at,
        difficulty, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET
        answer = excluded.answer,
        key_points_json = excluded.key_points_json,
        tags_json = excluded.tags_json,
        review_stage = excluded.review_stage,
        last_reviewed_at = excluded.last_reviewed_at,
        next_review_at = excluded.next_review_at,
        difficulty = excluded.difficulty,
        status = excluded.status
    `);
    let written = 0;

    for (const card of cards) {
      statement.run(
        card.cardId,
        card.question,
        card.answer,
        toJson(card.keyPoints),
        toJson(card.tags),
        card.sourceThreadId,
        card.firstLearnedAt,
        card.reviewStage,
        card.lastReviewedAt,
        card.nextReviewAt,
        card.difficulty,
        card.status,
        nowIso()
      );
      this.markSyncPending("card", card.cardId);
      written += 1;
    }

    return written;
  }

  listCardsByDate(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, question, answer, key_points_json, tags_json, source_thread_id,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status
      FROM cards
      WHERE first_learned_at = ?
      ORDER BY question ASC
    `);

    return statement.all(date).map((row) => ({
      cardId: String(row.card_id),
      question: String(row.question),
      answer: String(row.answer),
      keyPoints: fromJson(String(row.key_points_json)),
      tags: fromJson(String(row.tags_json)),
      sourceThreadId: String(row.source_thread_id),
      firstLearnedAt: String(row.first_learned_at),
      reviewStage: Number(row.review_stage),
      lastReviewedAt: row.last_reviewed_at ? String(row.last_reviewed_at) : null,
      nextReviewAt: String(row.next_review_at),
      difficulty: String(row.difficulty) as Card["difficulty"],
      status: String(row.status) as Card["status"]
    }));
  }

  listDueCards(date: string): Card[] {
    const statement = this.db.prepare(`
      SELECT card_id, question, answer, key_points_json, tags_json, source_thread_id,
             first_learned_at, review_stage, last_reviewed_at, next_review_at,
             difficulty, status
      FROM cards
      WHERE status = 'active' AND next_review_at <= ?
      ORDER BY next_review_at ASC, question ASC
    `);

    return statement.all(date).map((row) => ({
      cardId: String(row.card_id),
      question: String(row.question),
      answer: String(row.answer),
      keyPoints: fromJson(String(row.key_points_json)),
      tags: fromJson(String(row.tags_json)),
      sourceThreadId: String(row.source_thread_id),
      firstLearnedAt: String(row.first_learned_at),
      reviewStage: Number(row.review_stage),
      lastReviewedAt: row.last_reviewed_at ? String(row.last_reviewed_at) : null,
      nextReviewAt: String(row.next_review_at),
      difficulty: String(row.difficulty) as Card["difficulty"],
      status: String(row.status) as Card["status"]
    }));
  }

  gradeCard(cardId: string, reviewStage: number, nextReviewAt: string, grade: Card["difficulty"]): void {
    const statement = this.db.prepare(`
      UPDATE cards
      SET review_stage = ?, next_review_at = ?, difficulty = ?, last_reviewed_at = ?
      WHERE card_id = ?
    `);
    statement.run(reviewStage, nextReviewAt, grade, nowIso(), cardId);
    this.markSyncPending("card", cardId);
  }

  buildSyncPreview(date: string): SyncPreviewItem[] {
    const summary = this.getDailySummary(date);
    const cards = this.listCardsByDate(date);
    const preview: SyncPreviewItem[] = [];

    if (summary) {
      preview.push({
        entityType: "daily_summary",
        entityId: summary.date,
        payload: summary
      });
    }

    for (const card of cards) {
      preview.push({
        entityType: "card",
        entityId: card.cardId,
        payload: card
      });
    }

    return preview;
  }

  private markSyncPending(entityType: "daily_summary" | "card", entityId: string): void {
    const statement = this.db.prepare(`
      INSERT INTO sync_state (entity_type, entity_id, status, last_error, updated_at)
      VALUES (?, ?, 'pending', NULL, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET
        status = 'pending',
        last_error = NULL,
        updated_at = excluded.updated_at
    `);
    statement.run(entityType, entityId, nowIso());
  }
}
