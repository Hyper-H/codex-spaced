import { runDailyPipeline, collectThreads, extractThreads, generateReviewCards, summarizeThreads, buildReviewQueue, previewDailyPipeline } from "../core/pipeline.js";
import { ArtifactWriter, DailyPipelineOptions, NotionSyncAdapter, RecallRepository, SyncCandidate, ThreadSource } from "../core/contracts.js";
import { Card, DailySummary, assertValidDate, nowIso } from "../core/domain.js";
import { advanceStage, scheduleNextReview } from "../core/scheduler.js";

export interface SyncReport {
  status: "dry_run" | "success" | "failed" | "not_configured";
  items: Array<SyncCandidate & { result?: "success" | "failed"; error?: string }>;
}

export class RecallApp {
  constructor(
    private readonly source: ThreadSource,
    private readonly repo: RecallRepository,
    private readonly writer: ArtifactWriter,
    private readonly notionSync: NotionSyncAdapter | null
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

  async runDaily(options: DailyPipelineOptions) {
    const pipeline = options.dryRun
      ? await previewDailyPipeline(this.source, {
          date: options.date,
          ...(typeof options.limit === "number" ? { limit: options.limit } : {})
        })
      : await runDailyPipeline(this.source, this.repo, this.writer, options);
    const sync = options.dryRun ? {
      status: "dry_run" as const,
      items: [
        ...(pipeline.summary
          ? [{
              entityType: "daily_summary" as const,
              entityId: pipeline.summary.date,
              remoteId: null,
              payload: pipeline.summary,
              deleted: false,
              result: null,
              error: null
            }]
          : []),
        ...pipeline.cards.map((card) => ({
          entityType: "card" as const,
          entityId: card.cardId,
          remoteId: null,
          payload: card,
          deleted: false,
          result: null,
          error: null
        }))
      ]
    } : pipeline.partialRefresh ? null : await this.sync(options.date, options.dryRun);

    return {
      threadsCollected: pipeline.threads.length,
      extractionsGenerated: pipeline.extractions.length,
      cardsGenerated: pipeline.cards.length,
      summary: pipeline.summary,
      sync,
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

  async sync(date: string, dryRun: boolean): Promise<SyncReport> {
    assertValidDate(date);
    const items = this.repo.listSyncCandidates(date);

    if (dryRun) {
      return { status: "dry_run", items };
    }

    if (items.length === 0) {
      return { status: "success", items: [] };
    }

    if (!this.notionSync) {
      return { status: "not_configured", items };
    }

    const results: SyncReport["items"] = [];
    let failed = false;

    const writableItems = items.filter((item) => !item.deleted);
    const deletedItems = items.filter((item) => item.deleted);

    for (const candidate of deletedItems) {
      try {
        if (!candidate.remoteId) {
          this.repo.clearSyncState(candidate.entityType, candidate.entityId);
          continue;
        }
        await this.notionSync?.archiveEntry(candidate.remoteId);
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
        await this.notionSync.validateSchemas();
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
          syncResult = await this.notionSync.syncDailySummary(candidate.payload as DailySummary, candidate.remoteId);
        } else {
          syncResult = await this.notionSync.syncCard(candidate.payload as Card, candidate.remoteId);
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
}
