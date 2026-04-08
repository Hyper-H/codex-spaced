import { basename } from "node:path";
import { Message, Thread, assertValidDate, sentenceCaseSummary } from "../../core/domain.js";

interface SessionEventEnvelope {
  type?: unknown;
  timestamp?: unknown;
  payload?: unknown;
}

interface SessionPayload {
  type?: unknown;
  role?: unknown;
  message?: unknown;
  content?: unknown;
}

function topLevelTimestamp(event: unknown): string | null {
  if (!event || typeof event !== "object") {
    return null;
  }
  const timestamp = (event as SessionEventEnvelope).timestamp;
  return typeof timestamp === "string" && timestamp.length > 0 ? timestamp : null;
}

function parseUserMessage(payload: SessionPayload): Message | null {
  if (payload.type !== "user_message" || typeof payload.message !== "string") {
    return null;
  }
  const content = payload.message.trim();
  return content.length > 0 ? { role: "user", content } : null;
}

function parseAssistantMessage(payload: SessionPayload): Message | null {
  if (payload.type !== "message" || payload.role !== "assistant" || !Array.isArray(payload.content)) {
    return null;
  }

  const text = payload.content
    .flatMap((item) => {
      if (!item || typeof item !== "object") {
        return [];
      }
      const value = (item as { text?: unknown }).text;
      return typeof value === "string" && value.trim().length > 0 ? [value.trim()] : [];
    })
    .join("\n")
    .trim();

  return text.length > 0 ? { role: "assistant", content: text } : null;
}

function parseMessage(event: unknown): Message | null {
  if (!event || typeof event !== "object") {
    return null;
  }

  const envelope = event as SessionEventEnvelope;
  if (!envelope.payload || typeof envelope.payload !== "object") {
    return null;
  }

  const payload = envelope.payload as SessionPayload;
  return parseUserMessage(payload) ?? parseAssistantMessage(payload);
}

function deriveThreadId(sessionPath: string): string {
  const filename = basename(sessionPath, ".jsonl");
  const sessionIdMatch = filename.match(/rollout-[^-]+-(.+)$/);
  return sessionIdMatch ? sessionIdMatch[1]! : filename;
}

function deriveTitle(messages: Message[], fallbackId: string): string {
  const firstUser = messages.find((message) => message.role === "user");
  if (!firstUser) {
    return fallbackId;
  }
  return sentenceCaseSummary(firstUser.content, 80);
}

function deriveCreatedAt(events: unknown[], date: string): string {
  for (const event of events) {
    const timestamp = topLevelTimestamp(event);
    if (timestamp) {
      return timestamp;
    }
  }

  assertValidDate(date);
  return `${date}T00:00:00.000Z`;
}

export function normalizeSessionThread(sessionPath: string, date: string, events: unknown[]): Thread | null {
  assertValidDate(date);
  const messages = events.flatMap((event) => {
    const message = parseMessage(event);
    return message ? [message] : [];
  });

  if (messages.length === 0) {
    return null;
  }

  const threadId = deriveThreadId(sessionPath);
  return {
    threadId,
    title: deriveTitle(messages, threadId),
    createdAt: deriveCreatedAt(events, date),
    date,
    messages,
    source: "codex-local-session"
  };
}
