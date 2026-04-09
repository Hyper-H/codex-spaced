import { LocalSessionThreadRecord, ThreadSource, ThreadSourceWithRecords } from "../../core/contracts.js";
import { Thread, assertValidDate } from "../../core/domain.js";
import { DiscoveryOptions, discoverSessionFilesByDate } from "./session-discovery.js";
import { normalizeSessionThread } from "./session-normalizer.js";
import { readSessionFile } from "./session-reader.js";

export interface LocalSessionSourceOptions extends DiscoveryOptions {
  sessionsRoot: string;
  archivedSessionsRoot?: string;
  baselineDate?: string | null;
  allowHistory?: boolean;
}

export class LocalSessionThreadSource implements ThreadSourceWithRecords {
  constructor(private readonly options: LocalSessionSourceOptions) {}

  async collectByDate(date: string, limit?: number): Promise<Thread[]> {
    const records = await this.collectRecordsByDate(date, limit);
    return records.map((record) => record.thread);
  }

  async collectRecordsByDate(date: string, limit?: number): Promise<LocalSessionThreadRecord[]> {
    assertValidDate(date);
    if (
      this.options.allowHistory !== true &&
      this.options.baselineDate &&
      date < this.options.baselineDate
    ) {
      return [];
    }
    const roots = {
      sessions: this.options.sessionsRoot,
      ...(this.options.archivedSessionsRoot
        ? { archived_sessions: this.options.archivedSessionsRoot }
        : {})
    };
    const files = await discoverSessionFilesByDate(
      roots,
      date,
      this.options
    );
    const selectedFiles = typeof limit === "number" ? files.slice(0, limit) : files;
    const records = await Promise.all(selectedFiles.map(async (file) => {
      const sessionFile = await readSessionFile(file.sessionPath);
      const thread = normalizeSessionThread(file.sessionPath, file.date, sessionFile.events);
      if (!thread) {
        return null;
      }
      return {
        thread,
        sessionId: thread.threadId,
        rootKind: file.rootKind,
        sessionPath: file.sessionPath,
        fileSize: file.stats.size,
        fileMtimeMs: file.stats.mtimeMs,
        contentHash: sessionFile.contentHash
      } satisfies LocalSessionThreadRecord;
    }));

    return records.filter((record): record is LocalSessionThreadRecord => record !== null);
  }
}
