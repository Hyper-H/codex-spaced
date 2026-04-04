import { Card, DailyRunResult, DailySummary, LearningExtraction, ReviewQueue, Thread } from "../core/domain.js";
import { SyncState } from "../core/contracts.js";

export function serializeThread(thread: Thread) {
  return {
    thread_id: thread.threadId,
    title: thread.title,
    created_at: thread.createdAt,
    date: thread.date,
    messages: thread.messages,
    source: thread.source
  };
}

export function serializeExtraction(extraction: LearningExtraction) {
  return {
    thread_id: extraction.threadId,
    date: extraction.date,
    problem: extraction.problem,
    resolution: extraction.resolution,
    learned_points: extraction.learnedPoints,
    review_worthy_points: extraction.reviewWorthyPoints.map((point) => ({
      question: point.question,
      answer: point.answer
    })),
    worth_recording: extraction.worthRecording,
    tags: extraction.tags
  };
}

export function serializeCard(card: Card) {
  return {
    card_id: card.cardId,
    canonical_key: card.canonicalKey,
    question: card.question,
    answer: card.answer,
    key_points: card.keyPoints,
    tags: card.tags,
    source_thread_id: card.sourceThreadId,
    source_thread_ids: card.sourceThreadIds,
    first_learned_at: card.firstLearnedAt,
    review_stage: card.reviewStage,
    last_reviewed_at: card.lastReviewedAt,
    next_review_at: card.nextReviewAt,
    difficulty: card.difficulty,
    status: card.status
  };
}

export function serializeSummary(summary: DailySummary) {
  return {
    date: summary.date,
    title: summary.title,
    summary: summary.summary,
    topics: summary.topics,
    key_learnings: summary.keyLearnings,
    problems_solved: summary.problemsSolved,
    weak_points: summary.weakPoints,
    review_suggestions: summary.reviewSuggestions,
    threads_count: summary.threadsCount,
    generated_at: summary.generatedAt
  };
}

export function serializeReviewQueue(queue: ReviewQueue) {
  return {
    date: queue.date,
    due_cards: queue.dueCards.map(serializeCard),
    generated_at: queue.generatedAt
  };
}

export function serializeDailyRun(result: DailyRunResult) {
  return {
    threads_collected: result.threadsCollected,
    extractions_generated: result.extractionsGenerated,
    cards_generated: result.cardsGenerated,
    summary: result.summary ? serializeSummary(result.summary) : null,
    partial_refresh: result.partialRefresh ?? false,
    remaining_thread_count: result.remainingThreadCount ?? 0
  };
}

export function serializeSyncState(syncState: SyncState) {
  return {
    entity_type: syncState.entityType,
    entity_id: syncState.entityId,
    status: syncState.status,
    remote_id: syncState.remoteId,
    retry_count: syncState.retryCount,
    last_attempt_at: syncState.lastAttemptAt,
    last_success_at: syncState.lastSuccessAt,
    last_error: syncState.lastError
  };
}
