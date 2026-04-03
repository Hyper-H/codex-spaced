import { readFile } from "node:fs/promises";
import { RawExportThread, Thread, assertValidTimestamp, normalizeDate } from "../../core/domain.js";

export async function readRawExport(inputPath: string): Promise<RawExportThread[]> {
  const raw = await readFile(inputPath, "utf8");
  const parsed = JSON.parse(raw) as unknown;

  if (!Array.isArray(parsed)) {
    throw new Error(`Expected an array of threads in ${inputPath}.`);
  }

  return parsed.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`Invalid thread at index ${index}.`);
    }

    const thread = item as Partial<RawExportThread>;
    if (!thread.id || !thread.title || !thread.createdAt || !Array.isArray(thread.messages)) {
      throw new Error(`Thread at index ${index} is missing required fields.`);
    }
    assertValidTimestamp(thread.createdAt);

    const normalized: RawExportThread = {
      id: thread.id,
      title: thread.title,
      createdAt: thread.createdAt,
      messages: thread.messages
    };

    if (typeof thread.source === "string" && thread.source.length > 0) {
      normalized.source = thread.source;
    }

    return normalized;
  });
}

export function normalizeThreads(rawThreads: RawExportThread[], targetDate: string): Thread[] {
  return rawThreads
    .map((thread) => ({
      threadId: thread.id,
      title: thread.title,
      createdAt: thread.createdAt,
      date: normalizeDate(thread.createdAt),
      messages: thread.messages,
      source: thread.source ?? "codex-export"
    }))
    .filter((thread) => thread.date === targetDate);
}
