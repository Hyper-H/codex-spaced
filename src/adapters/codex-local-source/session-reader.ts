import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export interface SessionFileContents {
  raw: string;
  events: unknown[];
  contentHash: string;
}

export async function readSessionFile(sessionPath: string): Promise<SessionFileContents> {
  const raw = await readFile(sessionPath, "utf8");
  const events = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line) as unknown;
      } catch (error) {
        throw new Error(`Invalid JSONL event at ${sessionPath}:${index + 1} (${String(error)})`);
      }
    });

  return {
    raw,
    events,
    contentHash: createHash("sha1").update(raw).digest("hex")
  };
}

export async function readSessionEvents(sessionPath: string): Promise<unknown[]> {
  return (await readSessionFile(sessionPath)).events;
}
