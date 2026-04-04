import { Card, LearningExtraction, canonicalizeText, stableCardId } from "./domain.js";
import { scheduleNextReview } from "./scheduler.js";

function isContextIndependent(question: string): boolean {
  return !/^(this|that|these|those|it)\b/i.test(question.trim());
}

function isSingleConcept(question: string): boolean {
  return !/\b(and|or)\b/i.test(question);
}

function isAnswerReasonable(answer: string): boolean {
  return answer.length > 0 && answer.length <= 280;
}

function buildCanonicalKey(question: string): string {
  return canonicalizeText(question);
}

function dedupeCards(cards: Card[]): Card[] {
  const seen = new Map<string, Card>();

  for (const card of cards) {
    const key = card.canonicalKey;
    const existing = seen.get(key);
    if (existing) {
      const earliest =
        existing.firstLearnedAt <= card.firstLearnedAt
          ? existing
          : card;
      const latest =
        existing.firstLearnedAt <= card.firstLearnedAt
          ? card
          : existing;
      seen.set(key, {
        ...latest,
        firstLearnedAt: earliest.firstLearnedAt,
        sourceThreadId: earliest.sourceThreadId,
        sourceThreadIds: [...new Set([...existing.sourceThreadIds, ...card.sourceThreadIds])],
        nextReviewAt: earliest.nextReviewAt
      });
      continue;
    }
    seen.set(key, card);
  }

  return [...seen.values()];
}

export function generateCards(extractions: LearningExtraction[]): Card[] {
  const cards = extractions.flatMap((extraction) =>
    extraction.reviewWorthyPoints.flatMap((point) => {
      const question = point.question.trim();
      const answer = point.answer.trim();
      const canonicalKey = buildCanonicalKey(question);

      if (
        !extraction.worthRecording ||
        !question.endsWith("?") ||
        !isContextIndependent(question) ||
        !isSingleConcept(question) ||
        !isAnswerReasonable(answer)
      ) {
        return [];
      }

      return [
        {
          cardId: stableCardId(question),
          canonicalKey,
          question,
          answer,
          keyPoints: extraction.learnedPoints.slice(0, 3).filter((pointText) => pointText.length <= 160),
          tags: extraction.tags,
          sourceThreadId: extraction.threadId,
          sourceThreadIds: [extraction.threadId],
          firstLearnedAt: extraction.date,
          reviewStage: 0,
          lastReviewedAt: null,
          nextReviewAt: scheduleNextReview(extraction.date, 0),
          difficulty: "good" as const,
          status: "active" as const
        }
      ];
    })
  );

  return dedupeCards(cards);
}
