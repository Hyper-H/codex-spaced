import { buildReviewQueue, collectThreads, extractThreads, generateReviewCards, previewDailyPipeline, runDailyPipeline, summarizeThreads } from "../core/pipeline.js";
import {
  AnkiSyncAdapter,
  ArtifactWriter,
  DailyPipelineOptions,
  NotionSyncAdapter,
  RecallRepository,
  SyncCandidate
} from "../core/contracts.js";
import {
  Card,
  DailySummary,
  ReviewReminder,
  ReviewReminderCard,
  TodayDashboardData,
  assertValidDate,
  nowIso
} from "../core/domain.js";
import { advanceStage, scheduleNextReview } from "../core/scheduler.js";

export interface NotionSyncReport {
  status: "dry_run" | "success" | "failed" | "not_configured";
  items: Array<SyncCandidate & { result?: "success" | "failed"; error?: string }>;
}

export interface AnkiSyncReport {
  status: "dry_run" | "success" | "failed" | "not_configured";
  items: Array<{
    cardId: string;
    noteId: string | null;
    cardIds: string[];
    result?: "success" | "failed";
    error?: string;
  }>;
}

function buildAnkiBrowseUrl(deckName: string, date: string, todayDate: string): string {
  const todayOrdinal = Math.floor(Date.parse(`${todayDate}T00:00:00Z`) / 86_400_000);
  const requestedOrdinal = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  const offset = requestedOrdinal - todayOrdinal;
  const query = offset <= 0
    ? `deck:"${deckName}" is:due`
    : `deck:"${deckName}" prop:due<=${offset}`;
  return `anki://x-callback-url/browse?query=${encodeURIComponent(query)}`;
}

function emptyReminder(date: string, deckName: string, todayDate: string, error: string | null = null): ReviewReminder & { error?: string | null } {
  return {
    date,
    dueCount: 0,
    topics: [],
    dueCards: [],
    openInAnkiUrl: buildAnkiBrowseUrl(deckName, date, todayDate),
    generatedAt: nowIso(),
    ...(error ? { error } : {})
  };
}

function topicsFromDueCards(cards: ReviewReminderCard[]): string[] {
  return [...new Set(cards.flatMap((card) => card.tags))].sort();
}

export class RecallApp {
  constructor(
    private readonly source: { collectByDate(date: string, limit?: number): Promise<import("../core/domain.js").Thread[]> },
    private readonly repo: RecallRepository,
    private readonly writer: ArtifactWriter,
    private readonly notionSyncAdapter: NotionSyncAdapter | null,
    private readonly ankiSyncAdapter: AnkiSyncAdapter | null = null
  ) {}

  async collect(options: DailyPipelineOptions) {
    return (await collectThreads(this.source, this.repo, this.writer, options)).threads;
  }

  async extract(options: DailyPipelineOptions) {
    return extractThreads(this.repo, this.writer, options);
  }

  async summarize(options: DailyPipelineOptions) {
    return summarizeThreads(this.repo, this.writer, options);
  }

  async cards(options: DailyPipelineOptions) {
    return generateReviewCards(this.repo, this.writer, options);
  }

  reviewQueue(date: string, limit?: number) {
    return buildReviewQueue(this.repo, date, limit);
  }

  async reviewRemind(date: string, limit?: number): Promise<ReviewReminder> {
    assertValidDate(date);
    if (!this.ankiSyncAdapter) {
      throw new Error("Anki adapter is not configured.");
    }

    const allDueCards = await this.ankiSyncAdapter.listDueCards(date);
    const dueCards = typeof limit === "number" ? allDueCards.slice(0, limit) : allDueCards;
    const todayDate = this.ankiSyncAdapter.getTodayDate();
    return {
      date,
      dueCount: allDueCards.length,
      topics: topicsFromDueCards(allDueCards),
      dueCards,
      openInAnkiUrl: buildAnkiBrowseUrl(this.ankiSyncAdapter.getDeckName(), date, todayDate),
      generatedAt: nowIso()
    };
  }

  async todayDashboard(date: string, limit?: number): Promise<TodayDashboardData> {
    assertValidDate(date);
    let reminder: TodayDashboardData["reminder"];
    try {
      reminder = await this.reviewRemind(date, limit);
    } catch (error) {
      reminder = emptyReminder(
        date,
        this.ankiSyncAdapter?.getDeckName() ?? "Codex Recall",
        this.ankiSyncAdapter?.getTodayDate() ?? date,
        error instanceof Error ? error.message : String(error)
      );
    }
    return {
      date,
      summary: this.repo.getDailySummary(date),
      newCards: this.repo.listCardsTouchedOnDate(date),
      reminder,
      generatedAt: nowIso()
    };
  }

  async ankiSync(date: string, dryRun: boolean): Promise<AnkiSyncReport> {
    assertValidDate(date);
    const cards = this.repo.listAnkiSyncCards(date);

    if (dryRun) {
      return {
        status: "dry_run",
        items: cards.map((card) => ({
          cardId: card.cardId,
          noteId: card.ankiNoteId ?? null,
          cardIds: card.ankiCardIds ?? []
        }))
      };
    }

    if (!this.ankiSyncAdapter) {
      return { status: "not_configured", items: [] };
    }

    if (cards.length === 0) {
      return { status: "success", items: [] };
    }

    const items: AnkiSyncReport["items"] = [];
    let failed = false;

    try {
      await this.ankiSyncAdapter.validateDeckAndModel();
    } catch (error) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      for (const card of cards) {
        this.repo.markAnkiSyncFailure(card.cardId, message);
        items.push({
          cardId: card.cardId,
          noteId: card.ankiNoteId ?? null,
          cardIds: card.ankiCardIds ?? [],
          result: "failed",
          error: message
        });
      }
      return {
        status: "failed",
        items
      };
    }

    for (const card of cards) {
      try {
        const result = await this.ankiSyncAdapter.syncCard(card, card.ankiNoteId ?? null);
        this.repo.markAnkiSyncSuccess(card.cardId, result.remoteId, result.cardIds);
        items.push({
          cardId: card.cardId,
          noteId: result.remoteId,
          cardIds: result.cardIds,
          result: "success"
        });
      } catch (error) {
        failed = true;
        const message = error instanceof Error ? error.message : String(error);
        this.repo.markAnkiSyncFailure(card.cardId, message);
        items.push({
          cardId: card.cardId,
          noteId: card.ankiNoteId ?? null,
          cardIds: card.ankiCardIds ?? [],
          result: "failed",
          error: message
        });
      }
    }

    return {
      status: failed ? "failed" : "success",
      items
    };
  }

  async runDaily(options: DailyPipelineOptions) {
    const pipeline = options.dryRun
      ? await previewDailyPipeline(this.source, {
          date: options.date,
          ...(typeof options.limit === "number" ? { limit: options.limit } : {})
        })
      : await runDailyPipeline(this.source, this.repo, this.writer, options);

    const ankiSync = options.dryRun
      ? {
          status: "dry_run" as const,
          items: pipeline.cards.map((card) => ({
            cardId: card.cardId,
            noteId: card.ankiNoteId ?? null,
            cardIds: card.ankiCardIds ?? []
          }))
        }
      : pipeline.partialRefresh
        ? null
        : await this.ankiSync(options.date, false);

    return {
      threadsCollected: pipeline.threads.length,
      extractionsGenerated: pipeline.extractions.length,
      cardsGenerated: pipeline.cards.length,
      summary: pipeline.summary,
      ankiSync,
      partialRefresh: pipeline.partialRefresh,
      remainingThreadCount: pipeline.remainingThreadCount
    };
  }

  gradeReview(date: string, cardId: string, grade: Card["difficulty"]) {
    assertValidDate(date);
    const card = this.repo.getCardById(cardId);
    if (!card) {
      throw new Error(`Card not found: ${cardId}`);
    }
    if (card.status === "suspended") {
      throw new Error(`Card ${cardId} is suspended and cannot be graded.`);
    }
    if (card.nextReviewAt > date) {
      throw new Error(`Card ${cardId} is not due on ${date}. Next review date is ${card.nextReviewAt}.`);
    }

    const nextStage = advanceStage(card.reviewStage, grade);
    const nextReviewAt = scheduleNextReview(date, nextStage);
    this.repo.recordReview({
      cardId,
      reviewedOn: date,
      previousStage: card.reviewStage,
      nextStage,
      grade,
      previousNextReviewAt: card.nextReviewAt,
      nextReviewAt,
      recordedAt: nowIso()
    });

    return {
      cardId,
      grade,
      nextStage,
      nextReviewAt,
      history: this.repo.listReviewHistory(cardId)
    };
  }

  async notionSync(date: string, dryRun: boolean): Promise<NotionSyncReport> {
    assertValidDate(date);
    const summary = this.repo.getDailySummary(date);
    const cards = summary ? this.repo.listCardsTouchedOnDate(date) : [];
    const deletedItems = this.repo.listSyncCandidates(date).filter((item) => {
      if (!item.deleted) {
        return false;
      }
      const state = this.repo.getSyncState(item.entityType, item.entityId);
      return state?.mutationDate === date;
    });
    const items: NotionSyncReport["items"] = [
      ...deletedItems,
      ...(summary
        ? [{
            entityType: "daily_summary" as const,
            entityId: summary.date,
            remoteId: this.repo.getSyncState("daily_summary", summary.date)?.remoteId ?? null,
            payload: summary,
            deleted: false
          }]
        : []),
      ...cards.map((card) => ({
        entityType: "card" as const,
        entityId: card.cardId,
        remoteId: this.repo.getSyncState("card", card.cardId)?.remoteId ?? null,
        payload: card,
        deleted: false
      }))
    ];

    if (dryRun) {
      return { status: "dry_run", items };
    }

    if (items.length === 0) {
      return { status: "success", items: [] };
    }

    if (!this.notionSyncAdapter) {
      return { status: "not_configured", items };
    }

    const results: NotionSyncReport["items"] = [];
    let failed = false;

    const writableItems = items.filter((item) => !item.deleted);
    const tombstones = items.filter((item) => item.deleted);

    for (const candidate of tombstones) {
      try {
        if (!candidate.remoteId) {
          this.repo.clearSyncState(candidate.entityType, candidate.entityId);
          continue;
        }
        await this.notionSyncAdapter.archiveEntry(candidate.remoteId);
        this.repo.clearSyncState(candidate.entityType, candidate.entityId);
        results.push({ ...candidate, result: "success" });
      } catch (error) {
        failed = true;
        const message = error instanceof Error ? error.message : String(error);
        this.repo.markSyncFailure(candidate.entityType, candidate.entityId, message);
        results.push({ ...candidate, result: "failed", error: message });
      }
    }

    try {
      if (writableItems.length > 0) {
        await this.notionSyncAdapter.validateSchemas();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const candidate of writableItems) {
        this.repo.markSyncFailure(candidate.entityType, candidate.entityId, message);
        results.push({ ...candidate, result: "failed", error: message });
      }
      await this.writer.write("sync", `${date}.json`, {
        status: "failed",
        items: results
      });
      return {
        status: "failed",
        items: results
      };
    }

    for (const candidate of writableItems) {
      try {
        let syncResult;
        if (candidate.entityType === "daily_summary") {
          syncResult = await this.notionSyncAdapter.syncDailySummary(candidate.payload as DailySummary, candidate.remoteId);
        } else {
          syncResult = await this.notionSyncAdapter.syncCard(candidate.payload as Card, candidate.remoteId);
        }
        this.repo.markSyncSuccess(candidate.entityType, candidate.entityId, syncResult.remoteId);
        results.push({ ...candidate, remoteId: syncResult.remoteId, result: "success" });
      } catch (error) {
        failed = true;
        const message = error instanceof Error ? error.message : String(error);
        this.repo.markSyncFailure(candidate.entityType, candidate.entityId, message);
        results.push({ ...candidate, result: "failed", error: message });
      }
    }

    await this.writer.write("sync", `${date}.json`, {
      status: failed ? "failed" : "success",
      items: results
    });

    return {
      status: failed ? "failed" : "success",
      items: results
    };
  }

  async sync(date: string, dryRun: boolean): Promise<NotionSyncReport> {
    return this.notionSync(date, dryRun);
  }
}
