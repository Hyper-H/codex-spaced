import { readFile } from "node:fs/promises";

export async function readSessionEvents(sessionPath: string): Promise<unknown[]> {
  const raw = await readFile(sessionPath, "utf8");
  return raw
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
}
