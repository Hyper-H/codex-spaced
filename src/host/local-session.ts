import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  LocalSessionBaseline,
  LocalSessionEstimateDay,
  LocalSessionOnboardingData,
  assertValidDate,
  nowIso
} from "../core/domain.js";
import { LocalSessionHistoryPreviewResult, RecallRepository } from "../core/contracts.js";
import { previewDailyPipeline } from "../core/pipeline.js";
import { LocalSessionThreadSource } from "../adapters/codex-local-source/thread-source.js";
import { createHistoryImportBaseline, createStartFromNowBaseline } from "../adapters/codex-local-source/import-state.js";
import { RuntimePaths } from "./runtime.js";
import { localCalendarDate } from "../core/time.js";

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

function createLocalSessionSource(paths: RuntimePaths, baselineDate: string | null, allowHistory: boolean) {
  return new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    baselineDate,
    allowHistory
  });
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
  const source = createLocalSessionSource(paths, null, true);
  const dates = enumerateDates(from, to);
  const days: LocalSessionEstimateDay[] = [];

  for (const date of dates) {
    const preview = await previewDailyPipeline(source, {
      date,
      ...(typeof limit === "number" ? { limit } : {})
    });
    days.push(toEstimateDay(date, preview));
  }

  return {
    from,
    to,
    days,
    totalDays: days.length,
    totalThreads: days.reduce((total, day) => total + day.threadCount, 0),
    totalEstimatedLearningPoints: days.reduce((total, day) => total + day.estimatedLearningPoints, 0),
    totalEstimatedCards: days.reduce((total, day) => total + day.estimatedCards, 0),
    generatedAt: nowIso()
  };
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

function mergeAvailableDates(paths: RuntimePaths, maxDays = 30): string[] {
  return [...new Set([
    ...listDateDirectories(paths.sessionsRoot),
    ...listDateDirectories(paths.archivedSessionsRoot)
  ])].sort().reverse().slice(0, maxDays);
}

export async function buildLocalSessionOnboardingData(
  paths: RuntimePaths,
  repo: RecallRepository,
  ankiAvailable: boolean,
  historyWindowDays = 30
): Promise<LocalSessionOnboardingData> {
  const availableDates = mergeAvailableDates(paths, historyWindowDays);
  const historyDays: LocalSessionEstimateDay[] = [];

  if (availableDates.length > 0) {
    const source = createLocalSessionSource(paths, null, true);
    for (const date of [...availableDates].sort()) {
      const preview = await previewDailyPipeline(source, { date });
      historyDays.push(toEstimateDay(date, preview));
    }
    historyDays.sort((left, right) => right.date.localeCompare(left.date));
  }

  return {
    mode: "local_session_onboarding",
    baseline: repo.getLocalSessionBaseline(),
    sessionsDetected: existsSync(paths.sessionsRoot),
    archivedSessionsDetected: existsSync(paths.archivedSessionsRoot),
    ankiAvailable,
    historyDays,
    startFromNowDate: localCalendarDate()
  };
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

export function updateHistoryImportBaseline(repo: RecallRepository, fromDate: string): LocalSessionBaseline {
  const existing = repo.getLocalSessionBaseline();
  if (existing && existing.effectiveFrom <= fromDate) {
    return existing;
  }
  const baseline = createHistoryImportBaseline(fromDate);
  repo.setLocalSessionBaseline(baseline);
  return baseline;
}
