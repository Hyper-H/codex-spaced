import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  DailySummary,
  LocalSessionBaseline,
  LocalSessionEstimateDay,
  LocalSessionOnboardingData,
  assertValidDate,
  nowIso
} from "../core/domain.js";
import { ArtifactWriter, LocalSessionHistoryPreviewResult, RecallRepository } from "../core/contracts.js";
import { generateCards } from "../core/cards.js";
import { previewDailyPipeline, runDailyPipeline } from "../core/pipeline.js";
import { discoverSessionFilesByDate } from "../adapters/codex-local-source/session-discovery.js";
import { LocalSessionThreadSource } from "../adapters/codex-local-source/thread-source.js";
import { createHistoryImportBaseline, createStartFromNowBaseline } from "../adapters/codex-local-source/import-state.js";
import { createRuntime, RuntimePaths } from "./runtime.js";
import { localCalendarDate } from "../core/time.js";
import { openDatabase } from "../adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";

class NullWriter implements ArtifactWriter {
  async write(): Promise<void> {
    return;
  }
}

export const DEFAULT_ONBOARDING_HISTORY_WINDOW_DAYS = 30;
type PreviewLocalSessionDayResult = {
  threadsCollected: number;
  extractionsGenerated: number;
  cardsGenerated: number;
  summary: DailySummary | null;
  ankiSync: { status: string; items: Array<{ cardId: string; noteId: string | null; cardIds: string[] }> } | null;
  partialRefresh: boolean;
  remainingThreadCount: number;
  estimatedLearningPoints: number;
  estimatedCards: number;
};

function sqlStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function clonePreviewDatabase(sourceDbPath: string, targetDbPath: string): Promise<void> {
  if (!existsSync(sourceDbPath)) {
    return;
  }
  await mkdir(dirname(targetDbPath), { recursive: true });
  const source = new DatabaseSync(sourceDbPath, { readOnly: true });
  try {
    source.exec("PRAGMA busy_timeout = 5000");
    source.exec(`VACUUM INTO ${sqlStringLiteral(targetDbPath)}`);
  } finally {
    source.close();
  }
}

function addDays(date: string, delta: number): string {
  assertValidDate(date);
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
}

export function enumerateDates(from: string, to: string): string[] {
  assertValidDate(from);
  assertValidDate(to);
  if (from > to) {
    throw new Error(`Invalid date range: ${from} > ${to}.`);
  }

  const dates: string[] = [];
  for (let current = from; current <= to; current = addDays(current, 1)) {
    dates.push(current);
  }
  return dates;
}

function createLocalSessionSource(
  paths: RuntimePaths,
  baseline: LocalSessionBaseline | null,
  allowHistory: boolean,
  repo?: RecallRepository
) {
  return new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    baseline,
    allowHistory,
    ...(repo
      ? {
          loadKnownStatesByDate: (date: string) => repo.listLocalSessionImportStatesByDate(date),
          loadCachedThreadsByDate: (date: string) => repo.listThreadsByDate(date)
        }
      : {})
  });
}

function quoteArg(value: string): string {
  return JSON.stringify(value);
}

function buildStaticCliSuffix(paths: RuntimePaths): string {
  const parts: string[] = [];
  const defaultDbPath = resolve("data", "cache", "codex-recall.db");
  const defaultOutputDir = resolve("data");
  const defaultCodexRoot = join(homedir(), ".codex");
  if (paths.dbPath !== defaultDbPath) {
    parts.push(`--db ${quoteArg(paths.dbPath)}`);
  }
  if (paths.outputDir !== defaultOutputDir) {
    parts.push(`--output-dir ${quoteArg(paths.outputDir)}`);
  }
  if (paths.sessionsRoot !== join(defaultCodexRoot, "sessions")) {
    parts.push(`--sessions-root ${quoteArg(paths.sessionsRoot)}`);
  }
  if (paths.archivedSessionsRoot !== join(defaultCodexRoot, "archived_sessions")) {
    parts.push(`--archived-sessions-root ${quoteArg(paths.archivedSessionsRoot)}`);
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function snapshotEntitiesById<T>(items: T[], selectId: (item: T) => string): Map<string, string> {
  return new Map(items.map((item) => [selectId(item), JSON.stringify(item)]));
}

function changedEntities<T>(before: Map<string, string>, after: T[], selectId: (item: T) => string): T[] {
  return after.filter((item) => before.get(selectId(item)) !== JSON.stringify(item));
}

function toEstimateDay(date: string, preview: Awaited<ReturnType<typeof previewDailyPipeline>>): LocalSessionEstimateDay {
  return {
    date,
    threadCount: preview.threads.length,
    estimatedLearningPoints: preview.extractions.reduce((total, extraction) => total + extraction.learnedPoints.length, 0),
    estimatedCards: preview.cards.length
  };
}

export async function previewLocalSessionHistory(
  paths: RuntimePaths,
  from: string,
  to: string,
  limit?: number
): Promise<LocalSessionHistoryPreviewResult> {
  return previewLocalSessionDates(paths, enumerateDates(from, to), limit);
}

export async function previewLocalSessionDates(
  paths: RuntimePaths,
  dates: string[],
  limit?: number
): Promise<LocalSessionHistoryPreviewResult> {
  const normalizedDates = [...dates].sort();
  const days: LocalSessionEstimateDay[] = [];
  const uniqueCardIds = new Set<string>();
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-preview-"));
  const dbPath = join(workspace, "preview.db");
  await clonePreviewDatabase(paths.dbPath, dbPath);
  const runtime = createRuntime({
    ...paths,
    dbPath,
    outputDir: workspace
  }, { ...process.env, ANKI_CONNECT_DISABLED: "1" }, {
    allowHistory: true,
    forceMode: false,
    ...(normalizedDates[0] ? { baselineDate: normalizedDates[0] } : {})
  });

  try {
    for (const date of normalizedDates) {
      const currentExtractions = snapshotEntitiesById(runtime.repo.listExtractionsByDate(date), (extraction) => extraction.threadId);
      const currentTouchedCards = snapshotEntitiesById(runtime.repo.listCardsTouchedOnDate(date), (card) => card.cardId);
      const preview = await runtime.app.runDaily({
        date,
        dryRun: false,
        force: false,
        debug: false,
        ...(typeof limit === "number" ? { limit } : {})
      });
      const incrementalExtractions = changedEntities(currentExtractions, runtime.repo.listExtractionsByDate(date), (extraction) => extraction.threadId);
      const touchedCards = changedEntities(currentTouchedCards, runtime.repo.listCardsTouchedOnDate(date), (card) => card.cardId);
      const estimatedLearningPoints = incrementalExtractions.reduce((total, extraction) => total + extraction.learnedPoints.length, 0);
      for (const card of touchedCards) {
        uniqueCardIds.add(card.cardId);
      }
      days.push({
        date,
        threadCount: preview.threadsCollected,
        estimatedLearningPoints,
        estimatedCards: touchedCards.length
      });
    }
  } finally {
    runtime.close();
    await rm(workspace, { recursive: true, force: true });
  }

  return {
    from: normalizedDates[0] ?? "",
    to: normalizedDates[normalizedDates.length - 1] ?? "",
    days,
    totalDays: days.length,
    totalThreads: days.reduce((total, day) => total + day.threadCount, 0),
    totalEstimatedLearningPoints: days.reduce((total, day) => total + day.estimatedLearningPoints, 0),
    totalEstimatedCards: uniqueCardIds.size,
    generatedAt: nowIso()
  };
}

export async function previewLocalSessionDay(
  paths: RuntimePaths,
  date: string,
  options: { allowHistory?: boolean; force?: boolean; limit?: number } = {}
): Promise<PreviewLocalSessionDayResult> {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-day-preview-"));
  const dbPath = join(workspace, "preview.db");
  await clonePreviewDatabase(paths.dbPath, dbPath);
  const runtime = createRuntime({
    ...paths,
    dbPath,
    outputDir: workspace
  }, { ...process.env, ANKI_CONNECT_DISABLED: "1" }, {
    allowHistory: options.allowHistory === true,
    baselineDate: date,
    forceMode: options.force === true
  });

  try {
    const beforeExtractions = snapshotEntitiesById(runtime.repo.listExtractionsByDate(date), (extraction) => extraction.threadId);
    const beforeTouchedCards = snapshotEntitiesById(runtime.repo.listCardsTouchedOnDate(date), (card) => card.cardId);
    const result = await runtime.app.runDaily({
      date,
      dryRun: false,
      force: options.force === true,
      debug: false,
      ...(typeof options.limit === "number" ? { limit: options.limit } : {})
    });
    const incrementalExtractions = changedEntities(beforeExtractions, runtime.repo.listExtractionsByDate(date), (extraction) => extraction.threadId);
    const incrementalTouchedCards = changedEntities(beforeTouchedCards, runtime.repo.listCardsTouchedOnDate(date), (card) => card.cardId);
    return {
      ...result,
      extractionsGenerated: incrementalExtractions.length,
      cardsGenerated: incrementalTouchedCards.length,
      summary: incrementalExtractions.length > 0 ? result.summary : null,
      estimatedLearningPoints: incrementalExtractions.reduce((total, extraction) => total + extraction.learnedPoints.length, 0),
      estimatedCards: incrementalTouchedCards.length
    };
  } finally {
    runtime.close();
    await rm(workspace, { recursive: true, force: true });
  }
}

function listDateDirectories(rootPath: string): string[] {
  if (!existsSync(rootPath)) {
    return [];
  }

  const results = new Set<string>();
  for (const yearEntry of readdirSync(rootPath, { withFileTypes: true })) {
    if (!yearEntry.isDirectory() || !/^\d{4}$/.test(yearEntry.name)) {
      continue;
    }
    const yearPath = join(rootPath, yearEntry.name);
    for (const monthEntry of readdirSync(yearPath, { withFileTypes: true })) {
      if (!monthEntry.isDirectory() || !/^\d{2}$/.test(monthEntry.name)) {
        continue;
      }
      const monthPath = join(yearPath, monthEntry.name);
      for (const dayEntry of readdirSync(monthPath, { withFileTypes: true })) {
        if (!dayEntry.isDirectory() || !/^\d{2}$/.test(dayEntry.name)) {
          continue;
        }
        results.add(`${yearEntry.name}-${monthEntry.name}-${dayEntry.name}`);
      }
    }
  }

  return [...results].sort().reverse();
}

async function listImportableDates(paths: RuntimePaths, maxDays = Number.POSITIVE_INFINITY): Promise<{
  dates: string[];
  sessionsDetected: boolean;
  archivedSessionsDetected: boolean;
}> {
  const candidateDates = [...new Set([
    ...listDateDirectories(paths.sessionsRoot),
    ...listDateDirectories(paths.archivedSessionsRoot)
  ])].sort().reverse();
  const acceptedDates: string[] = [];
  let sessionsDetected = false;
  let archivedSessionsDetected = false;

  for (const date of candidateDates) {
    const files = await discoverSessionFilesByDate(
      {
        sessions: paths.sessionsRoot,
        archived_sessions: paths.archivedSessionsRoot
      },
      date
    );
    if (files.length === 0) {
      continue;
    }
    if (files.some((file) => file.rootKind === "sessions")) {
      sessionsDetected = true;
    }
    if (files.some((file) => file.rootKind === "archived_sessions")) {
      archivedSessionsDetected = true;
    }
    acceptedDates.push(date);
    if (Number.isFinite(maxDays) && acceptedDates.length >= maxDays) {
      break;
    }
  }

  return {
    dates: acceptedDates,
    sessionsDetected,
    archivedSessionsDetected
  };
}

export async function buildLocalSessionOnboardingData(
  paths: RuntimePaths,
  repo: RecallRepository,
  ankiAvailable: boolean,
  historyWindowDays = Number.POSITIVE_INFINITY,
  selectedDates: string[] = []
): Promise<LocalSessionOnboardingData> {
  let sessionsDetected = false;
  let archivedSessionsDetected = false;
  const historyDays: LocalSessionEstimateDay[] = [];
  const estimationSource = new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    allowHistory: true,
    loadKnownStatesByDate: (date) => repo.listLocalSessionImportStatesByDate(date),
    loadCachedThreadsByDate: (date) => repo.listThreadsByDate(date)
  });
  const candidateDates = [...new Set([
    ...listDateDirectories(paths.sessionsRoot),
    ...listDateDirectories(paths.archivedSessionsRoot)
  ])].sort().reverse();
  for (const date of candidateDates) {
    const files = await discoverSessionFilesByDate(
      {
        sessions: paths.sessionsRoot,
        archived_sessions: paths.archivedSessionsRoot
      },
      date,
      { includeUnstable: true }
    );
    if (files.length === 0) {
      continue;
    }
    if (files.some((file) => file.rootKind === "sessions")) {
      sessionsDetected = true;
    }
    if (files.some((file) => file.rootKind === "archived_sessions")) {
      archivedSessionsDetected = true;
    }
    try {
      const preview = await previewDailyPipeline(estimationSource, { date });
      const threadCount = preview.threads.length;
      if (threadCount > 0) {
        const estimatedLearningPoints = preview.extractions.reduce(
          (total, extraction) => total + extraction.learnedPoints.length,
          0
        );
        historyDays.push({
          date,
          threadCount,
          estimatedLearningPoints,
          estimatedCards: generateCards(preview.extractions).length
        });
        if (Number.isFinite(historyWindowDays) && historyDays.length >= historyWindowDays) {
          break;
        }
      }
    } catch {
      continue;
    }
  }
  historyDays.sort((left, right) => right.date.localeCompare(left.date));

  const selectableDates = new Set(historyDays.map((day) => day.date));
  const uniqueSelectedDates = [...new Set(selectedDates)].filter((date) => selectableDates.has(date)).sort();
  let preview = null;
  if (uniqueSelectedDates.length > 0) {
    try {
      preview = await previewLocalSessionDates(paths, uniqueSelectedDates);
    } catch {
      preview = null;
    }
  }

  return {
    mode: "local_session_onboarding",
    baseline: repo.getLocalSessionBaseline(),
    sessionsDetected,
    archivedSessionsDetected,
    ankiAvailable,
    historyDays,
    selectedDates: uniqueSelectedDates,
    preview: preview
      ? {
          totalDays: preview.totalDays,
          totalThreads: preview.totalThreads,
          totalEstimatedLearningPoints: preview.totalEstimatedLearningPoints,
          totalEstimatedCards: preview.totalEstimatedCards
        }
      : null,
    startFromNowDate: localCalendarDate(),
    historyImportCommand: `npm run cli -- import history --from YYYY-MM-DD --to YYYY-MM-DD --dry-run${buildStaticCliSuffix(paths)}`,
    refreshTodayCommand: `npm run cli -- refresh today${buildStaticCliSuffix(paths)}`,
    dashboardServeCommand: `npm run cli -- dashboard today --date ${localCalendarDate()} --serve${buildStaticCliSuffix(paths)}`
  };
}

export function persistLocalSessionBaseline(
  repo: RecallRepository,
  baseline: LocalSessionBaseline | null,
  date = localCalendarDate()
): LocalSessionBaseline {
  const existing = repo.getLocalSessionBaseline();
  if (existing) {
    return existing;
  }
  const value = baseline ?? createStartFromNowBaseline(date);
  repo.setLocalSessionBaseline(value);
  return value;
}

export function ensureLocalSessionBaseline(repo: RecallRepository, date = localCalendarDate()): LocalSessionBaseline {
  const existing = repo.getLocalSessionBaseline();
  if (existing) {
    return existing;
  }
  const baseline = createStartFromNowBaseline(date);
  repo.setLocalSessionBaseline(baseline);
  return baseline;
}

export function setLocalSessionBaselineToNow(repo: RecallRepository, now = nowIso()): LocalSessionBaseline {
  const baseline = createStartFromNowBaseline(localCalendarDate(new Date(now)), now);
  repo.setLocalSessionBaseline(baseline);
  return baseline;
}

export function updateHistoryImportBaseline(
  repo: RecallRepository,
  fromDate: string,
  toDate = fromDate
): LocalSessionBaseline {
  const existing = repo.getLocalSessionBaseline();
  const cutoffDate = existing?.cutoffCreatedAt ? localCalendarDate(new Date(existing.cutoffCreatedAt)) : null;
  const includesCutoffDate = cutoffDate !== null && fromDate <= cutoffDate && toDate >= cutoffDate;
  if (existing && existing.effectiveFrom <= fromDate && !includesCutoffDate) {
    return existing;
  }
  const earliestEffectiveFrom = existing && existing.effectiveFrom < fromDate
    ? existing.effectiveFrom
    : fromDate;
  const today = localCalendarDate();
  const effectiveFrom = earliestEffectiveFrom > today ? today : earliestEffectiveFrom;
  const baseline = createHistoryImportBaseline(
    effectiveFrom,
    nowIso(),
    includesCutoffDate ? null : existing?.cutoffCreatedAt ?? null
  );
  repo.setLocalSessionBaseline(baseline);
  return baseline;
}

export function updateHistoryImportBaselineForDates(
  repo: RecallRepository,
  dates: string[]
): LocalSessionBaseline | null {
  const normalizedDates = [...new Set(dates)].sort();
  if (normalizedDates.length === 0) {
    return null;
  }

  const existing = repo.getLocalSessionBaseline();
  const earliestSelectedDate = normalizedDates[0]!;
  const cutoffDate = existing?.cutoffCreatedAt ? localCalendarDate(new Date(existing.cutoffCreatedAt)) : null;
  const preservesCutoff = cutoffDate !== null && !normalizedDates.includes(cutoffDate);
  const earliestEffectiveFrom = existing && existing.effectiveFrom < earliestSelectedDate
    ? existing.effectiveFrom
    : earliestSelectedDate;
  const today = localCalendarDate();
  const effectiveFrom = earliestEffectiveFrom > today ? today : earliestEffectiveFrom;
  const baseline = createHistoryImportBaseline(
    effectiveFrom,
    nowIso(),
    preservesCutoff ? existing?.cutoffCreatedAt ?? null : null
  );
  repo.setLocalSessionBaseline(baseline);
  return baseline;
}
