import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";
import { Card, DailyRunResult, LearningExtraction, ReviewQueue, Thread, assertValidDate } from "./domain.js";
import { extractLearning } from "./extractor.js";
import { generateCards } from "./cards.js";
import { dueCards } from "./scheduler.js";
import { summarizeDay } from "./summarizer.js";
import { normalizeThreads, readRawExport } from "../adapters/codex-source/file-source.js";

export interface PipelineOptions {
  date: string;
  inputPath: string;
  outputDir: string;
  dryRun: boolean;
}

async function writeJsonArtifact(outputPath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(payload, null, 2));
}

export async function collectThreads(
  repo: SqliteRepository,
  options: PipelineOptions
): Promise<Thread[]> {
  assertValidDate(options.date);
  const rawThreads = await readRawExport(options.inputPath);
  const normalizedThreads = normalizeThreads(rawThreads, options.date);

  if (!options.dryRun) {
    repo.upsertThreads(normalizedThreads);
    await writeJsonArtifact(
      resolve(options.outputDir, "raw", `${options.date}.json`),
      normalizedThreads
    );
  }

  return normalizedThreads;
}

export async function extractThreads(
  repo: SqliteRepository,
  options: PipelineOptions
): Promise<LearningExtraction[]> {
  assertValidDate(options.date);
  const threads = repo.listUnextractedThreadsByDate(options.date);
  const extractions = threads.map((thread) => extractLearning(thread));

  if (!options.dryRun && extractions.length > 0) {
    repo.saveExtractions(extractions);
    await writeJsonArtifact(
      resolve(options.outputDir, "extracted", `${options.date}.json`),
      extractions
    );
  }

  return extractions;
}

export async function summarizeThreads(repo: SqliteRepository, options: PipelineOptions) {
  assertValidDate(options.date);
  const extractions = repo.listExtractionsByDate(options.date);
  const summary = summarizeDay(options.date, extractions);

  if (!options.dryRun) {
    repo.saveDailySummary(summary);
    await writeJsonArtifact(
      resolve(options.outputDir, "summaries", `${options.date}.json`),
      summary
    );
  }

  return summary;
}

export async function generateReviewCards(repo: SqliteRepository, options: PipelineOptions): Promise<Card[]> {
  assertValidDate(options.date);
  const extractions = repo.listExtractionsByDate(options.date);
  const cards = generateCards(extractions);

  if (!options.dryRun && cards.length > 0) {
    repo.saveCards(cards);
    await writeJsonArtifact(resolve(options.outputDir, "cards", `${options.date}.json`), cards);
  }

  return cards;
}

export async function runDaily(repo: SqliteRepository, options: PipelineOptions): Promise<DailyRunResult> {
  const threads = await collectThreads(repo, options);
  const extractions = await extractThreads(repo, options);
  const summary = await summarizeThreads(repo, options);
  const cards = await generateReviewCards(repo, options);

  return {
    threadsCollected: threads.length,
    extractionsGenerated: extractions.length,
    cardsGenerated: cards.length,
    summary
  };
}

export function buildReviewQueue(repo: SqliteRepository, date: string): ReviewQueue {
  assertValidDate(date);
  const cards = dueCards(repo.listDueCards(date), date);

  return {
    date,
    dueCards: cards,
    generatedAt: new Date().toISOString()
  };
}
