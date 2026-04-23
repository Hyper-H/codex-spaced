import { generateCards } from "./cards.js";
import {
  DailyPipelineOptions,
  DailyPipelineResult,
  LocalSessionThreadRecord,
  RecallRepository,
  ReviewQueueResult,
  ThreadSource,
  ThreadSourceWithRecords,
  ArtifactWriter
} from "./contracts.js";
import { assertValidDate } from "./domain.js";
import { extractLearning } from "./extractor.js";
import { dueCards } from "./scheduler.js";
import { summarizeDay } from "./summarizer.js";
import { buildLocalSessionImportStates } from "../adapters/codex-local-source/import-state.js";

function artifactFileName(date: string, limit: number | undefined, ids: string[], suffix: string): string {
  const safeIds = ids.map((id) => id.replace(/[^A-Za-z0-9._-]+/g, "_"));
  if (typeof limit === "number" && ids.length > 0) {
    return `${date}.${safeIds[0]}-${safeIds[safeIds.length - 1]}.${suffix}.json`;
  }
  return `${date}.json`;
}

export async function collectThreads(
  source: ThreadSource,
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions
) {
  assertValidDate(options.date);
  const withRecords = source as Partial<ThreadSourceWithRecords>;
  const recordLimit = options.force || !repo.hasNonLocalThreads()
    ? options.limit
    : undefined;
  const allRecords = typeof withRecords.collectRecordsByDate === "function"
    ? await withRecords.collectRecordsByDate(options.date, recordLimit)
    : null;
  const allThreads = allRecords ? allRecords.map((record) => record.thread) : await source.collectByDate(options.date);
  const placeholderThreadIds = new Set(
    allThreads
      .filter((thread) => thread.source === "codex-local-session-placeholder")
      .map((thread) => thread.threadId)
  );
  const existingDeferredExtractions = !options.dryRun
    ? repo.listExtractionsByThreadIds(
      allThreads
          .map((thread) => thread.threadId)
          .filter((threadId) => {
            const existing = repo.listThreadsByDate(options.date).find((thread) => thread.threadId === threadId);
            return Boolean(existing);
          })
      )
    : [];
  const removedThreadIds = !options.dryRun
    ? repo.removeMissingThreadsForDate(options.date, allThreads.map((thread) => thread.threadId))
    : [];
  const existingById = new Map(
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
  const forceRefreshOrder = options.force
    ? new Map(repo.listThreadsForForceRefresh(options.date).map((thread, index) => [thread.threadId, index]))
    : null;
  const realThreads = allThreads.filter((thread) => !placeholderThreadIds.has(thread.threadId));
  const candidateThreads = options.force
    ? [...realThreads].sort(
        (left, right) =>
          (forceRefreshOrder?.get(left.threadId) ?? -1) -
          (forceRefreshOrder?.get(right.threadId) ?? -1)
      )
    : realThreads.filter((thread) => {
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
      });
  const threads = typeof options.limit === "number"
    ? candidateThreads.slice(0, options.limit)
    : candidateThreads;
  const selectedThreadRefs = new Set(threads);
  const candidateThreadRefs = new Set(candidateThreads);
  const selectedRecords = allRecords
    ? allRecords.filter((record) => selectedThreadRefs.has(record.thread))
    : [];
  const unchangedRecords = allRecords
    ? allRecords.filter((record) => !candidateThreadRefs.has(record.thread))
    : [];
  const deferredThreadIds = [...new Set([
    ...(typeof options.limit === "number"
      ? candidateThreads.slice(options.limit).map((thread) => thread.threadId)
      : []),
    ...placeholderThreadIds
  ])];
  const invalidatedDeferredThreadIds = deferredThreadIds.filter((threadId) => !placeholderThreadIds.has(threadId));
  const remainingThreadCount = deferredThreadIds.length;

  if (!options.dryRun) {
    repo.invalidateThreads(invalidatedDeferredThreadIds);
    repo.upsertThreads(threads);
    const localSessionRecords = [
      ...unchangedRecords,
      ...selectedRecords
    ].filter((record) => record.thread.source === "codex-local-session");
    if (localSessionRecords.length > 0) {
      repo.saveLocalSessionImportStates(buildLocalSessionImportStates([
        ...localSessionRecords
      ]));
    }
    await writer.write("raw", artifactFileName(options.date, options.limit, threads.map((thread) => thread.threadId), "raw"), threads);
  }

  return { threads, removedThreadIds, deferredThreadIds, remainingThreadCount, deferredExtractions: existingDeferredExtractions };
}

export async function extractThreads(
  repo: RecallRepository,
  writer: ArtifactWriter,
  options: DailyPipelineOptions,
  selectedThreads?: ReturnType<RecallRepository["listThreadsByDate"]>
) {
  assertValidDate(options.date);
  const threads = selectedThreads ?? (options.force
    ? repo.listThreadsForForceRefresh(options.date)
    : repo.listUnextractedThreadsByDate(options.date));
  const selected = typeof options.limit === "number" ? threads.slice(0, options.limit) : threads;
  const extractions = selected.map((thread) => extractLearning(thread));

  if (!options.dryRun && extractions.length > 0) {
    repo.saveExtractions(extractions);
    await writer.write("extracted", artifactFileName(options.date, options.limit, extractions.map((extraction) => extraction.threadId), "extracted"), extractions);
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
  removedThreadIds: string[] = [],
  skipCleanup = false
) {
  assertValidDate(options.date);
  const cards = generateCards(repo.listExtractionsByDate(options.date));

  if (!options.dryRun && cards.length > 0) {
    repo.saveCards(cards, true, options.date);
    if (!skipCleanup) {
      const globallyActiveCardIds = generateCards(repo.listAllExtractions()).map((card) => card.cardId);
      repo.removeObsoleteCardsForDate(
        options.date,
        [
          ...new Set([
            ...repo.listExtractionsByDate(options.date).map((extraction) => extraction.threadId),
            ...removedThreadIds
          ])
        ],
        globallyActiveCardIds,
        removedThreadIds
      );
    }
    await writer.write("cards", artifactFileName(options.date, options.limit, cards.map((card) => card.cardId), "cards"), cards);
    return cards.map((card) => repo.getCardById(card.cardId) ?? card);
  } else if (!options.dryRun && cards.length === 0 && !skipCleanup) {
    const globallyActiveCardIds = generateCards(repo.listAllExtractions()).map((card) => card.cardId);
    repo.removeObsoleteCardsForDate(
      options.date,
      [
        ...new Set([
          ...repo.listExtractionsByDate(options.date).map((extraction) => extraction.threadId),
          ...removedThreadIds
        ])
      ],
      globallyActiveCardIds,
      removedThreadIds
    );
    await writer.write("cards", artifactFileName(options.date, options.limit, [], "cards"), []);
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
  const extractions = await extractThreads(
    repo,
    writer,
    options,
    options.force || typeof options.limit === "number" ? threads : undefined
  );
  const remainingThreadCount = collected.remainingThreadCount;
  if (remainingThreadCount > 0) {
    const partialCards = generateCards(extractions);
    if (partialCards.length > 0) {
      repo.saveCards(partialCards, false, options.date);
    }
    const globallyActiveCardIds = generateCards([
      ...repo.listAllExtractions(),
      ...collected.deferredExtractions
    ]).map((card) => card.cardId);
    repo.removeObsoleteCardsForDate(
      options.date,
      [...new Set([...extractions.map((extraction) => extraction.threadId), ...collected.removedThreadIds, ...threads.map((thread) => thread.threadId), ...collected.deferredThreadIds])],
      globallyActiveCardIds,
      [...new Set([...collected.removedThreadIds, ...threads.map((thread) => thread.threadId)])],
      false
    );
    return {
      threads,
      extractions,
      summary: null,
      cards: partialCards,
      partialRefresh: true,
      remainingThreadCount
    };
  }
  const summary = await summarizeThreads(repo, writer, options);
  const cards = await generateReviewCards(repo, writer, options, collected.removedThreadIds, remainingThreadCount > 0);

  return {
    threads,
    extractions,
    summary,
    cards,
    partialRefresh: false,
    remainingThreadCount
  };
}

export async function previewDailyPipeline(
  source: ThreadSource,
  options: Pick<DailyPipelineOptions, "date" | "limit">
): Promise<DailyPipelineResult> {
  assertValidDate(options.date);
  const withRecords = source as Partial<ThreadSourceWithRecords>;
  const records = typeof withRecords.collectRecordsByDate === "function"
    ? await withRecords.collectRecordsByDate(options.date, options.limit)
    : null;
  const threads = records
    ? records
      .filter((record) => record.thread.source !== "codex-local-session-placeholder" && record.isCachedReuse !== true)
      .map((record) => record.thread)
    : await source.collectByDate(options.date, options.limit);
  const limitedThreads = typeof options.limit === "number" ? threads.slice(0, options.limit) : threads;
  const remainingThreadCount = records
    ? records.filter((record) => record.thread.source === "codex-local-session-placeholder").length
      + (typeof options.limit === "number" ? Math.max(0, threads.length - limitedThreads.length) : 0)
    : typeof options.limit === "number"
      ? Math.max(0, threads.length - limitedThreads.length)
      : 0;
  const extractions = limitedThreads.map((thread) => extractLearning(thread));
  const summary = remainingThreadCount > 0 ? null : summarizeDay(options.date, extractions);
  const cards = remainingThreadCount > 0 ? [] : generateCards(extractions);

  return {
    threads: limitedThreads,
    extractions,
    summary,
    cards,
    partialRefresh: remainingThreadCount > 0,
    remainingThreadCount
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
