import { generateCards } from "./cards.js";
import { DailyPipelineOptions, DailyPipelineResult, RecallRepository, ReviewQueueResult, ThreadSource, ArtifactWriter } from "./contracts.js";
import { assertValidDate } from "./domain.js";
import { extractLearning } from "./extractor.js";
import { dueCards } from "./scheduler.js";
import { summarizeDay } from "./summarizer.js";

export async function collectThreads(
  source: ThreadSource,
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions
) {
  assertValidDate(options.date);
  const allThreads = await source.collectByDate(options.date);
  const removedThreadIds = !options.dryRun
    ? repo.removeMissingThreadsForDate(options.date, allThreads.map((thread) => thread.threadId))
    : [];
  const existingById = options.dryRun
    ? new Map<string, { title: string; createdAt: string; source: string; messagesJson: string }>()
    : new Map(
        repo.listThreadsByDate(options.date).map((existing) => [
          existing.threadId,
          {
            title: existing.title,
            createdAt: existing.createdAt,
            source: existing.source,
            messagesJson: JSON.stringify(existing.messages)
          }
        ])
      );
  const threads = typeof options.limit === "number"
    ? (
        options.dryRun
          ? allThreads
          : allThreads.filter((thread) => {
              const existing = existingById.get(thread.threadId);
              if (!existing) {
                return true;
              }
              return (
                existing.title !== thread.title ||
                existing.createdAt !== thread.createdAt ||
                existing.source !== thread.source ||
                existing.messagesJson !== JSON.stringify(thread.messages)
              );
            })
      ).slice(0, options.limit)
    : allThreads;

  if (!options.dryRun) {
    repo.upsertThreads(threads);
    await writer.write("raw", `${options.date}.json`, threads);
  }

  return { threads, removedThreadIds };
}

export async function extractThreads(
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions
) {
  assertValidDate(options.date);
  const threads = options.force
    ? repo.listThreadsByDate(options.date)
    : repo.listUnextractedThreadsByDate(options.date);
  const selected = typeof options.limit === "number" ? threads.slice(0, options.limit) : threads;
  const extractions = selected.map((thread) => extractLearning(thread));

  if (!options.dryRun && extractions.length > 0) {
    repo.saveExtractions(extractions);
    await writer.write("extracted", `${options.date}.json`, extractions);
  }

  return extractions;
}

export async function summarizeThreads(
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions
) {
  assertValidDate(options.date);
  const extractions = repo.listExtractionsByDate(options.date);
  const summary = summarizeDay(options.date, extractions);

  if (!options.dryRun && summary) {
    repo.saveDailySummary(summary);
    await writer.write("summaries", `${options.date}.json`, summary);
  } else if (!options.dryRun && summary === null) {
    repo.removeDailySummary(options.date);
  }

  return summary;
}

export async function generateReviewCards(
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions,
  removedThreadIds: string[] = []
) {
  assertValidDate(options.date);
  const cards = generateCards(repo.listExtractionsByDate(options.date));

  if (!options.dryRun && cards.length > 0) {
    repo.saveCards(cards);
    const globallyActiveCardIds = generateCards(repo.listAllExtractions()).map((card) => card.cardId);
    repo.removeObsoleteCardsForDate(
      options.date,
      [
        ...new Set([
          ...repo.listExtractionsByDate(options.date).map((extraction) => extraction.threadId),
          ...removedThreadIds
        ])
      ],
      globallyActiveCardIds
    );
    await writer.write("cards", `${options.date}.json`, cards);
  } else if (!options.dryRun && cards.length === 0) {
    const globallyActiveCardIds = generateCards(repo.listAllExtractions()).map((card) => card.cardId);
    repo.removeObsoleteCardsForDate(
      options.date,
      [
        ...new Set([
          ...repo.listExtractionsByDate(options.date).map((extraction) => extraction.threadId),
          ...removedThreadIds
        ])
      ],
      globallyActiveCardIds
    );
  }

  return cards;
}

export async function runDailyPipeline(
  source: ThreadSource,
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions
): Promise<DailyPipelineResult> {
  if (options.dryRun) {
    return previewDailyPipeline(source, {
      date: options.date,
      ...(typeof options.limit === "number" ? { limit: options.limit } : {})
    });
  }

  const collected = await collectThreads(source, repo, writer, options);
  const threads = collected.threads;
  const extractions = await extractThreads(repo, writer, options);
  const summary = await summarizeThreads(repo, writer, options);
  const cards = await generateReviewCards(repo, writer, options, collected.removedThreadIds);

  return {
    threads,
    extractions,
    summary,
    cards,
    partialRefresh: false,
    remainingThreadCount: 0
  };
}

export async function previewDailyPipeline(
  source: ThreadSource,
  options: Pick<DailyPipelineOptions, "date" | "limit">
): Promise<DailyPipelineResult> {
  assertValidDate(options.date);
  const threads = await source.collectByDate(options.date, options.limit);
  const limitedThreads = typeof options.limit === "number" ? threads.slice(0, options.limit) : threads;
  const extractions = limitedThreads.map((thread) => extractLearning(thread));
  const summary = summarizeDay(options.date, extractions);
  const cards = generateCards(extractions);

  return {
    threads: limitedThreads,
    extractions,
    summary,
    cards,
    partialRefresh: false,
    remainingThreadCount: 0
  };
}

export function buildReviewQueue(repo: RecallRepository, date: string, limit?: number): ReviewQueueResult {
  assertValidDate(date);
  const cards = dueCards(repo.listDueCards(date), date);

  return {
    date,
    dueCards: typeof limit === "number" ? cards.slice(0, limit) : cards,
    generatedAt: new Date().toISOString()
  };
}
