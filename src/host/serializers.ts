import {
  Card,
  DailyRunResult,
  DailySummary,
  LearningExtraction,
  LocalSessionEstimateDay,
  LocalSessionOnboardingData,
  ReviewQueue,
  ReviewReminder,
  Thread,
  TodayDashboardData
} from "../core/domain.js";
import { LocalSessionHistoryPreviewResult, SyncState } from "../core/contracts.js";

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
    status: card.status,
    anki_note_id: card.ankiNoteId ?? null,
    anki_card_ids: card.ankiCardIds ?? [],
    anki_sync_status: card.ankiSyncStatus ?? "not_synced",
    anki_mutation_date: card.ankiMutationDate ?? null,
    anki_retry_count: card.ankiRetryCount ?? 0,
    anki_last_attempt_at: card.ankiLastAttemptAt ?? null,
    anki_last_success_at: card.ankiLastSuccessAt ?? null,
    anki_last_error: card.ankiLastError ?? null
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

export function serializeReviewReminder(reminder: ReviewReminder) {
  return {
    date: reminder.date,
    due_count: reminder.dueCount,
    topics: reminder.topics,
    due_cards: reminder.dueCards.map((card) => ({
      note_id: card.noteId,
      card_id: card.cardId,
      deck_name: card.deckName,
      due: card.due,
      question: card.question,
      answer: card.answer,
      tags: card.tags
      })),
    open_in_anki_url: reminder.openInAnkiUrl,
    generated_at: reminder.generatedAt,
    error: reminder.error ?? null
  };
}

export function serializeTodayDashboard(data: TodayDashboardData) {
  return {
    date: data.date,
    summary: data.summary ? serializeSummary(data.summary) : null,
    new_cards: data.newCards.map(serializeCard),
    reminder: serializeReviewReminder(data.reminder),
    onboarding: data.onboarding ? serializeLocalSessionOnboarding(data.onboarding) : null,
    generated_at: data.generatedAt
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

export function serializeLocalSessionEstimateDay(day: LocalSessionEstimateDay) {
  return {
    date: day.date,
    thread_count: day.threadCount,
    estimated_learning_points: day.estimatedLearningPoints,
    estimated_cards: day.estimatedCards
  };
}

export function serializeLocalSessionHistoryPreview(preview: LocalSessionHistoryPreviewResult) {
  return {
    from: preview.from,
    to: preview.to,
    days: preview.days.map(serializeLocalSessionEstimateDay),
    total_days: preview.totalDays,
    total_threads: preview.totalThreads,
    total_estimated_learning_points: preview.totalEstimatedLearningPoints,
    total_estimated_cards: preview.totalEstimatedCards,
    generated_at: preview.generatedAt
  };
}

export function serializeLocalSessionOnboarding(data: LocalSessionOnboardingData) {
  return {
    mode: data.mode,
    baseline: data.baseline
      ? {
          mode: data.baseline.mode,
          effective_from: data.baseline.effectiveFrom,
          cutoff_created_at: data.baseline.cutoffCreatedAt,
          set_at: data.baseline.setAt
        }
      : null,
    sessions_detected: data.sessionsDetected,
    archived_sessions_detected: data.archivedSessionsDetected,
    anki_available: data.ankiAvailable,
    history_days: data.historyDays.map(serializeLocalSessionEstimateDay),
    selected_dates: data.selectedDates,
    preview: data.preview
      ? {
          total_days: data.preview.totalDays,
          total_threads: data.preview.totalThreads,
          total_estimated_learning_points: data.preview.totalEstimatedLearningPoints,
          total_estimated_cards: data.preview.totalEstimatedCards
        }
      : null,
    start_from_now_date: data.startFromNowDate,
    history_import_command: data.historyImportCommand,
    refresh_today_command: data.refreshTodayCommand,
    dashboard_serve_command: data.dashboardServeCommand
  };
}
