import { createHash } from "node:crypto";

export type Role = "user" | "assistant" | "system";

export interface Message {
  role: Role;
  content: string;
}

export interface RawExportThread {
  id: string;
  title: string;
  createdAt: string;
  messages: Message[];
  source?: string;
}

export interface Thread {
  threadId: string;
  title: string;
  createdAt: string;
  date: string;
  messages: Message[];
  source: string;
}

export interface LocalSessionBaseline {
  mode: "start_from_now" | "history_import";
  effectiveFrom: string;
  cutoffCreatedAt: string | null;
  setAt: string;
}

export interface LocalSessionImportState {
  sessionId: string;
  threadId: string;
  rootKind: "sessions" | "archived_sessions";
  sessionPath: string;
  date: string;
  fileSize: number;
  fileMtimeMs: number;
  contentHash: string;
  firstSeenAt: string;
  lastSeenAt: string;
  importedAt: string;
}

export interface ReviewPoint {
  question: string;
  answer: string;
}

export interface LearningExtraction {
  threadId: string;
  date: string;
  problem: string;
  resolution: string;
  learnedPoints: string[];
  reviewWorthyPoints: ReviewPoint[];
  worthRecording: boolean;
  tags: string[];
}

export interface Card {
  cardId: string;
  canonicalKey: string;
  question: string;
  answer: string;
  keyPoints: string[];
  tags: string[];
  sourceThreadId: string;
  sourceThreadIds: string[];
  firstLearnedAt: string;
  reviewStage: number;
  lastReviewedAt: string | null;
  nextReviewAt: string;
  difficulty: "good" | "easy" | "hard" | "forgot";
  status: "active" | "suspended";
  ankiNoteId?: string | null;
  ankiCardIds?: string[];
  ankiSyncStatus?: "not_synced" | "pending" | "success" | "failed" | "deferred";
  ankiMutationDate?: string | null;
  ankiRetryCount?: number;
  ankiLastAttemptAt?: string | null;
  ankiLastSuccessAt?: string | null;
  ankiLastError?: string | null;
}

export interface DailySummary {
  date: string;
  title: string;
  summary: string;
  topics: string[];
  keyLearnings: string[];
  problemsSolved: string[];
  weakPoints: string[];
  reviewSuggestions: string[];
  threadsCount: number;
  generatedAt: string;
}

export interface DailyRunResult {
  threadsCollected: number;
  extractionsGenerated: number;
  cardsGenerated: number;
  summary: DailySummary | null;
  partialRefresh?: boolean;
  remainingThreadCount?: number;
}

export interface ReviewQueue {
  date: string;
  dueCards: Card[];
  generatedAt: string;
}

export interface ReviewReminderCard {
  noteId: string;
  cardId: string;
  deckName: string;
  due: number;
  question: string;
  answer: string;
  tags: string[];
}

export interface ReviewReminder {
  date: string;
  dueCount: number;
  topics: string[];
  dueCards: ReviewReminderCard[];
  openInAnkiUrl: string;
  generatedAt: string;
  error?: string | null;
}

export interface TodayDashboardData {
  date: string;
  summary: DailySummary | null;
  newCards: Card[];
  reminder: ReviewReminder;
  onboarding: LocalSessionOnboardingData | null;
  generatedAt: string;
}

export interface LocalSessionEstimateDay {
  date: string;
  threadCount: number;
  estimatedLearningPoints: number;
  estimatedCards: number;
}

export interface LocalSessionOnboardingData {
  mode: "local_session_onboarding";
  baseline: LocalSessionBaseline | null;
  sessionsDetected: boolean;
  archivedSessionsDetected: boolean;
  ankiAvailable: boolean;
  historyDays: LocalSessionEstimateDay[];
  selectedDates: string[];
  preview: {
    totalDays: number;
    totalThreads: number;
    totalEstimatedLearningPoints: number;
    totalEstimatedCards: number;
  } | null;
  startFromNowDate: string;
  historyImportCommand: string;
  refreshTodayCommand: string;
  dashboardServeCommand: string;
}

export function normalizeDate(value: string): string {
  const isoPrefix = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) {
    return isoPrefix[1]!;
  }

  const parsed = new Date(value);
  const offsetMatch = value.match(/([+-])(\d{2}):?(\d{2})$/);
  if (offsetMatch) {
    const [, sign, hours, minutes] = offsetMatch;
    const offsetMinutes =
      (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
    return new Date(parsed.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 10);
  }

  return parsed.toISOString().slice(0, 10);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function canonicalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ");
}

export function stableCardId(question: string): string {
  const digest = createHash("sha1")
    .update(canonicalizeText(question))
    .digest("hex")
    .slice(0, 12);
  return `card_${digest}`;
}

export function assertValidDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid date: ${date}. Expected YYYY-MM-DD.`);
  }

  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid calendar date: ${date}.`);
  }
}

export function assertValidTimestamp(timestamp: string): void {
  const hasExplicitTimezone =
    /(?:Z|[+-]\d{2}:\d{2}|[+-]\d{4}| GMT| UTC)$/i.test(timestamp);
  if (!hasExplicitTimezone) {
    throw new Error(`Invalid timestamp: ${timestamp}. Expected an explicit timezone.`);
  }
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid timestamp: ${timestamp}.`);
  }
}

export function sentenceCaseSummary(text: string, maxLength = 220): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength - 1)}…`;
}
