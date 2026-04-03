import { Card } from "./domain.js";

export const REVIEW_INTERVAL_DAYS = [1, 2, 4, 7, 15, 30] as const;

export function scheduleNextReview(firstLearnedAt: string, reviewStage: number): string {
  const clampedStage = Math.max(0, Math.min(reviewStage, REVIEW_INTERVAL_DAYS.length - 1));
  const baseDate = new Date(`${firstLearnedAt}T00:00:00Z`);
  baseDate.setUTCDate(baseDate.getUTCDate() + REVIEW_INTERVAL_DAYS[clampedStage]!);
  return baseDate.toISOString().slice(0, 10);
}

export function dueCards(cards: Card[], date: string): Card[] {
  return cards.filter((card) => card.status === "active" && card.nextReviewAt <= date);
}

export function advanceStage(currentStage: number, grade: Card["difficulty"]): number {
  if (grade === "forgot") {
    return 0;
  }

  if (grade === "hard") {
    return Math.max(0, currentStage);
  }

  if (grade === "easy") {
    return Math.min(currentStage + 2, REVIEW_INTERVAL_DAYS.length - 1);
  }

  return Math.min(currentStage + 1, REVIEW_INTERVAL_DAYS.length - 1);
}
