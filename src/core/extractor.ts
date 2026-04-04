import { LearningExtraction, ReviewPoint, Thread, sentenceCaseSummary } from "./domain.js";

function cleanLine(value: string): string {
  return value.replace(/^(?:[-*]\s+|\d+\.\s+)/, "").trim();
}

function parseSection(message: string, name: string): string | null {
  const lines = message.split(/\r?\n/);
  const prefix = `${name.toLowerCase()}:`;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (typeof line !== "string") {
      continue;
    }
    if (line.toLowerCase().startsWith(prefix)) {
      const inline = line.slice(prefix.length).trim();
      if (inline) {
        return inline;
      }

      const collected: string[] = [];
      for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
        const nextLine = lines[nextIndex];
        if (typeof nextLine !== "string") {
          continue;
        }
        const trimmedNextLine = nextLine.trim();
        if (!trimmedNextLine) {
          if (collected.length > 0) {
            break;
          }
          continue;
        }
        if (/^[A-Za-z][A-Za-z ]+:/.test(trimmedNextLine)) {
          break;
        }
        collected.push(trimmedNextLine);
      }
      return collected.length > 0 ? collected.join(" ") : null;
    }
  }
  return null;
}

function parseBulletSection(message: string, sectionName: string): string[] {
  const lines = message.split(/\r?\n/);
  const results: string[] = [];
  let inSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!inSection) {
      if (line.toLowerCase() === `${sectionName.toLowerCase()}:`) {
        inSection = true;
      }
      continue;
    }

    if (!line) {
      if (results.length > 0) {
        break;
      }
      continue;
    }

    if (/^[A-Za-z][A-Za-z ]+:/.test(line) && !line.startsWith("-") && !line.startsWith("*")) {
      break;
    }

    if (line.startsWith("-") || line.startsWith("*") || /^\d+\.\s+/.test(line)) {
      results.push(cleanLine(line));
    }
  }

  return results;
}

function parseReviewPoints(message: string): ReviewPoint[] {
  const lines = message.split(/\r?\n/);
  const reviewPoints: ReviewPoint[] = [];
  let inReview = false;
  let question: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!inReview) {
      if (line.toLowerCase() === "review:") {
        inReview = true;
      }
      continue;
    }

    if (!line) {
      continue;
    }

    if (/^[A-Za-z][A-Za-z ]+:/.test(line) && !/^Q:/i.test(line) && !/^A:/i.test(line)) {
      break;
    }

    if (/^Q:/i.test(line)) {
      question = line.replace(/^Q:/i, "").trim();
      continue;
    }

    if (/^A:/i.test(line) && question) {
      reviewPoints.push({
        question,
        answer: line.replace(/^A:/i, "").trim()
      });
      question = null;
    }
  }

  return reviewPoints;
}

function parseTags(message: string): string[] {
  const tagsValue = parseSection(message, "Tags");
  if (!tagsValue) {
    return [];
  }

  return tagsValue
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function inferWorthRecording(thread: Thread, learnedPoints: string[], reviewPoints: ReviewPoint[]): boolean {
  const combined = `${thread.title} ${thread.messages.map((message) => message.content).join(" ")}`.toLowerCase();
  const transactionalKeywords = ["rename", "typo", "format", "lint fix", "bump version"];
  const looksTransactional = transactionalKeywords.some((keyword) => combined.includes(keyword));

  if (reviewPoints.length > 0 || learnedPoints.length >= 2) {
    return true;
  }

  return !looksTransactional && learnedPoints.length > 0;
}

export function extractLearning(thread: Thread): LearningExtraction {
  const userMessages = thread.messages.filter((message) => message.role === "user");
  const assistantMessages = thread.messages.filter((message) => message.role === "assistant");
  const firstUserMessage = userMessages[0]?.content.trim();
  const allAssistantContent = assistantMessages.map((message) => message.content);
  const learnedPoints = unique(
    assistantMessages.flatMap((message) => parseBulletSection(message.content, "Learned"))
  );
  const reviewWorthyPoints = assistantMessages.flatMap((message) => parseReviewPoints(message.content));
  const tags = unique(assistantMessages.flatMap((message) => parseTags(message.content)));
  const resolution =
    allAssistantContent
      .map((message) => parseSection(message, "Resolution"))
      .find((candidate): candidate is string => Boolean(candidate)) ??
    sentenceCaseSummary(allAssistantContent.join(" ") || thread.title, 240);

  return {
    threadId: thread.threadId,
    date: thread.date,
    problem: firstUserMessage ? sentenceCaseSummary(firstUserMessage, 240) : thread.title,
    resolution,
    learnedPoints: learnedPoints.length > 0 ? learnedPoints : [sentenceCaseSummary(resolution)],
    reviewWorthyPoints,
    worthRecording: inferWorthRecording(thread, learnedPoints, reviewWorthyPoints),
    tags
  };
}
