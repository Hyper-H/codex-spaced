import { readFile } from "node:fs/promises";
import { RawExportThread, Thread, assertValidTimestamp, normalizeDate } from "../../core/domain.js";

function validateMessages(messages: unknown, index: number): asserts messages is RawExportThread["messages"] {
  if (!Array.isArray(messages)) {
    throw new Error(`Thread at index ${index} is missing a valid messages array.`);
  }

  for (const [messageIndex, message] of messages.entries()) {
    if (!message || typeof message !== "object") {
      throw new Error(`Thread at index ${index} has an invalid message at position ${messageIndex}.`);
    }

    const candidate = message as { role?: unknown; content?: unknown };
    if (!["user", "assistant", "system"].includes(String(candidate.role))) {
      throw new Error(`Thread at index ${index} has an unsupported role at message ${messageIndex}.`);
    }
    if (typeof candidate.content !== "string") {
      throw new Error(`Thread at index ${index} has a non-string content field at message ${messageIndex}.`);
    }
  }
}

export async function readRawExport(inputPath: string): Promise<RawExportThread[]> {
  const raw = await readFile(inputPath, "utf8");
  const parsed = JSON.parse(raw) as unknown;

  if (!Array.isArray(parsed)) {
    throw new Error(`Expected an array of threads in ${inputPath}.`);
  }

  const normalizedThreads = parsed.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`Invalid thread at index ${index}.`);
    }

    const thread = item as Partial<RawExportThread>;
    if (
      typeof thread.id !== "string" ||
      thread.id.trim().length === 0 ||
      typeof thread.title !== "string" ||
      thread.title.trim().length === 0 ||
      typeof thread.createdAt !== "string" ||
      !Array.isArray(thread.messages)
    ) {
      throw new Error(`Thread at index ${index} is missing required fields.`);
    }
    assertValidTimestamp(thread.createdAt);
    validateMessages(thread.messages, index);
    const normalizedId = thread.id.trim();
    const normalizedTitle = thread.title.trim();

    const normalized: RawExportThread = {
      id: normalizedId,
      title: normalizedTitle,
      createdAt: thread.createdAt,
      messages: thread.messages
    };

    if (typeof thread.source === "string" && thread.source.trim().length > 0) {
      normalized.source = thread.source.trim();
    } else if (thread.source !== undefined) {
      throw new Error(`Thread at index ${index} has an invalid source field.`);
    }

    return normalized;
  });

  const seenIds = new Set<string>();
  for (const thread of normalizedThreads) {
    if (seenIds.has(thread.id)) {
      throw new Error(`Duplicate normalized thread_id detected in export: ${thread.id}.`);
    }
    seenIds.add(thread.id);
  }

  return normalizedThreads;
}

export function normalizeThreads(rawThreads: RawExportThread[], targetDate: string): Thread[] {
  const threads = rawThreads
    .map((thread) => ({
      threadId: thread.id,
      title: thread.title,
      createdAt: thread.createdAt,
      date: normalizeDate(thread.createdAt),
      messages: thread.messages,
      source: thread.source ?? "codex-export"
    }))
    .filter((thread) => thread.date === targetDate);
  const seen = new Set<string>();

  for (const thread of threads) {
    if (seen.has(thread.threadId)) {
      throw new Error(`Duplicate normalized thread_id detected for ${thread.threadId}.`);
    }
    seen.add(thread.threadId);
  }

  return threads;
}
