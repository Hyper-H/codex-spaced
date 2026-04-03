import { DailySummary, LearningExtraction, nowIso } from "./domain.js";

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function summarizeDay(date: string, extractions: LearningExtraction[]): DailySummary {
  const retained = extractions.filter((extraction) => extraction.worthRecording);
  const topics = unique(retained.flatMap((extraction) => extraction.tags)).slice(0, 8);
  const keyLearnings = unique(retained.flatMap((extraction) => extraction.learnedPoints)).slice(0, 6);
  const problemsSolved = retained.map((extraction) => extraction.problem).slice(0, 6);
  const weakPoints = retained
    .filter((extraction) => extraction.reviewWorthyPoints.length > 0)
    .flatMap((extraction) => extraction.reviewWorthyPoints.map((point) => point.question))
    .slice(0, 4);
  const reviewSuggestions =
    weakPoints.length > 0
      ? weakPoints.map((question) => `Review: ${question}`)
      : ["No review-worthy concepts were extracted for this date."];

  return {
    date,
    title: `Daily Learning Log - ${date}`,
    summary:
      retained.length > 0
        ? `Captured ${retained.length} high-value learning threads across ${Math.max(topics.length, 1)} topic areas.`
        : "No high-value learning threads were identified for this date.",
    topics,
    keyLearnings,
    problemsSolved,
    weakPoints,
    reviewSuggestions,
    threadsCount: retained.length,
    generatedAt: nowIso()
  };
}
