import { ThreadSource } from "../../core/contracts.js";
import { Thread } from "../../core/domain.js";
import { normalizeThreads, readRawExport } from "./file-source.js";

export class JsonThreadSource implements ThreadSource {
  constructor(private readonly inputPath: string) {}

  async collectByDate(date: string, limit?: number): Promise<Thread[]> {
    const rawThreads = await readRawExport(this.inputPath);
    const threads = normalizeThreads(rawThreads, date);
    return typeof limit === "number" ? threads.slice(0, limit) : threads;
  }
}
