import { Card, LearningExtraction, stableCardId } from "./domain.js";
import { scheduleNextReview } from "./scheduler.js";

function dedupeCards(cards: Card[]): Card[] {
  const seen = new Set<string>();
  const results: Card[] = [];

  for (const card of cards) {
    const key = `${card.sourceThreadId}:${card.question.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push(card);
  }

  return results;
}

export function generateCards(extractions: LearningExtraction[]): Card[] {
  const cards = extractions
    .filter((extraction) => extraction.worthRecording)
    .flatMap((extraction) =>
      extraction.reviewWorthyPoints.map((point) => ({
        cardId: stableCardId(extraction.threadId, point.question),
        question: point.question,
        answer: point.answer,
        keyPoints: extraction.learnedPoints.slice(0, 3),
        tags: extraction.tags,
        sourceThreadId: extraction.threadId,
        firstLearnedAt: extraction.date,
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: scheduleNextReview(extraction.date, 0),
        difficulty: "good" as const,
        status: "active" as const
      }))
    );

  return dedupeCards(cards);
}
