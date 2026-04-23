import {
  Card,
  DailySummary,
  LearningExtraction,
  LocalSessionBaseline,
  LocalSessionEstimateDay,
  LocalSessionImportState,
  ReviewQueue,
  ReviewReminder,
  Thread,
  TodayDashboardData
} from "./domain.js";

export interface ThreadSource {
  collectByDate(date: string, limit?: number): Promise<Thread[]>;
}

export interface LocalSessionThreadRecord {
  thread: Thread;
  sessionId: string;
  rootKind: "sessions" | "archived_sessions";
  sessionPath: string;
  fileSize: number;
  fileMtimeMs: number;
  contentHash: string;
  isCachedReuse?: boolean;
}

export interface ThreadSourceWithRecords extends ThreadSource {
  collectRecordsByDate(date: string, limit?: number): Promise<LocalSessionThreadRecord[]>;
}

export interface ArtifactWriter {
  write(kind: "raw" | "extracted" | "summaries" | "cards" | "sync" | "automation", name: string, payload: unknown): Promise<void>;
}

export interface SyncState {
  entityType: "daily_summary" | "card";
  entityId: string;
  status: "pending" | "success" | "failed" | "deferred";
  remoteId: string | null;
  mutationDate: string | null;
  deleted: boolean;
  retryCount: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export interface SyncCandidate {
  entityType: "daily_summary" | "card";
  entityId: string;
  remoteId: string | null;
  payload: DailySummary | Card | null;
  deleted: boolean;
}

export interface ReviewHistoryEntry {
  cardId: string;
  reviewedOn: string;
  previousStage: number;
  nextStage: number;
  grade: Card["difficulty"];
  previousNextReviewAt: string;
  nextReviewAt: string;
  recordedAt: string;
}

export interface RecallRepository {
  hasNonLocalThreads(): boolean;
  hasLearningData(): boolean;
  hasLocalSessionImportData(): boolean;
  upsertThreads(threads: Thread[]): number;
  invalidateThreads(threadIds: string[]): void;
  removeMissingThreadsForDate(date: string, activeThreadIds: string[]): string[];
  listThreadsByDate(date: string): Thread[];
  listThreadsForForceRefresh(date: string): Thread[];
  listUnextractedThreadsByDate(date: string): Thread[];
  saveExtractions(extractions: LearningExtraction[]): number;
  listAllExtractions(): LearningExtraction[];
  listExtractionsByDate(date: string): LearningExtraction[];
  listExtractionsByThreadIds(threadIds: string[]): LearningExtraction[];
  saveDailySummary(summary: DailySummary): void;
  getDailySummary(date: string): DailySummary | null;
  removeDailySummary(date: string): void;
  saveCards(cards: Card[], queueSync?: boolean, mutationDate?: string): number;
  listCardsTouchedOnDate(date: string): Card[];
  listAnkiSyncCards(date: string): Card[];
  markAnkiSyncPending(cardId: string, mutationDate: string): void;
  markAnkiSyncDeferred(cardId: string, mutationDate: string): void;
  markAnkiSyncSuccess(cardId: string, noteId: string, cardIds: string[]): void;
  markAnkiSyncFailure(cardId: string, error: string): void;
  removeObsoleteCardsForDate(date: string, sourceThreadIds: string[], activeCardIds: string[], pruneThreadIds?: string[], queueSync?: boolean): number;
  listCardsByDate(date: string): Card[];
  listDueCards(date: string): Card[];
  getCardById(cardId: string): Card | null;
  recordReview(entry: ReviewHistoryEntry): void;
  listReviewHistory(cardId: string): ReviewHistoryEntry[];
  listSyncCandidates(date: string): SyncCandidate[];
  getSyncState(entityType: "daily_summary" | "card", entityId: string): SyncState | null;
  markSyncPending(entityType: "daily_summary" | "card", entityId: string, mutationDate: string): void;
  markSyncDeferred(entityType: "daily_summary" | "card", entityId: string, mutationDate: string, deleted?: boolean): void;
  markSyncDeleted(entityType: "daily_summary" | "card", entityId: string, mutationDate: string): void;
  markSyncSuccess(entityType: "daily_summary" | "card", entityId: string, remoteId: string): void;
  markSyncFailure(entityType: "daily_summary" | "card", entityId: string, error: string): void;
  clearSyncState(entityType: "daily_summary" | "card", entityId: string): void;
  getLocalSessionBaseline(): LocalSessionBaseline | null;
  setLocalSessionBaseline(baseline: LocalSessionBaseline): void;
  getLocalSessionSetupAcknowledged(): boolean;
  setLocalSessionSetupAcknowledged(value: boolean): void;
  getLocalSessionImportState(sessionId: string): LocalSessionImportState | null;
  saveLocalSessionImportStates(states: LocalSessionImportState[]): number;
  listLocalSessionImportStatesByDate(date: string): LocalSessionImportState[];
}

export interface SyncResult {
  remoteId: string;
}

export interface AnkiSyncResult extends SyncResult {
  cardIds: string[];
}

export interface DueReviewCardSnapshot {
  noteId: string;
  cardId: string;
  deckName: string;
  due: number;
  question: string;
  answer: string;
  tags: string[];
}

export interface AnkiSyncAdapter {
  validateDeckAndModel(): Promise<void>;
  syncCard(card: Card, remoteId: string | null): Promise<AnkiSyncResult>;
  listDueCards(date: string, limit?: number): Promise<DueReviewCardSnapshot[]>;
  getDeckName(): string;
  getTodayDate(): string;
}

export interface NotionSyncAdapter {
  validateSchemas(): Promise<void>;
  syncDailySummary(summary: DailySummary, remoteId: string | null): Promise<SyncResult>;
  syncCard(card: Card, remoteId: string | null): Promise<SyncResult>;
  archiveEntry(remoteId: string): Promise<void>;
}

export interface DailyPipelineOptions {
  date: string;
  dryRun: boolean;
  force: boolean;
  debug: boolean;
  limit?: number;
}

export interface DailyPipelineResult {
  threads: Thread[];
  extractions: LearningExtraction[];
  summary: DailySummary | null;
  cards: Card[];
  partialRefresh: boolean;
  remainingThreadCount: number;
}

export interface ReviewQueueResult extends ReviewQueue {}

export interface ReviewReminderResult extends ReviewReminder {}

export interface TodayDashboardResult extends TodayDashboardData {}

export interface LocalSessionHistoryPreviewResult {
  from: string;
  to: string;
  days: LocalSessionEstimateDay[];
  totalDays: number;
  totalThreads: number;
  totalEstimatedLearningPoints: number;
  totalEstimatedCards: number;
  generatedAt: string;
}
