import { LocalSessionThreadRecord, ThreadSource, ThreadSourceWithRecords } from "../../core/contracts.js";
import { LocalSessionBaseline, LocalSessionImportState, Thread, assertValidDate } from "../../core/domain.js";
import { localCalendarDate } from "../../core/time.js";
import { DiscoveryOptions, discoverSessionFilesByDate } from "./session-discovery.js";
import { isStableSessionFile } from "./file-stability.js";
import { normalizeSessionThread } from "./session-normalizer.js";
import { readSessionFile } from "./session-reader.js";

export interface LocalSessionSourceOptions extends DiscoveryOptions {
  sessionsRoot: string;
  archivedSessionsRoot?: string;
  baseline?: LocalSessionBaseline | null;
  allowHistory?: boolean;
  knownStatesByPath?: Map<string, LocalSessionImportState>;
  cachedThreadsById?: Map<string, Thread>;
  loadKnownStatesByDate?: (date: string) => LocalSessionImportState[];
  loadCachedThreadsByDate?: (date: string) => Thread[];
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
      this.options.baseline &&
      date < this.options.baseline.effectiveFrom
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
      {
        ...this.options,
        includeUnstable: true
      }
    );
    const knownStatesByPath = this.options.loadKnownStatesByDate
      ? new Map(this.options.loadKnownStatesByDate(date).map((state) => [state.sessionPath, state]))
      : this.options.knownStatesByPath;
    const cachedThreadsById = this.options.loadCachedThreadsByDate
      ? new Map(this.options.loadCachedThreadsByDate(date).map((thread) => [thread.threadId, thread]))
      : this.options.cachedThreadsById;
    const records = await Promise.all(files.map(async (file) => {
      const stable = isStableSessionFile(file.stats, this.options);
      const knownState = knownStatesByPath?.get(file.sessionPath);
      const cachedThread = knownState ? cachedThreadsById?.get(knownState.threadId) : null;
      if (!stable) {
        if (!knownState || !cachedThread) {
          return null;
        }
        if (!this.shouldIncludeThread(cachedThread)) {
          return null;
        }
        return {
          thread: cachedThread,
          sessionId: knownState.sessionId,
          rootKind: knownState.rootKind,
          sessionPath: knownState.sessionPath,
          fileSize: knownState.fileSize,
          fileMtimeMs: knownState.fileMtimeMs,
          contentHash: knownState.contentHash
        } satisfies LocalSessionThreadRecord;
      }
      if (
        knownState &&
        knownState.fileSize === file.stats.size &&
        knownState.fileMtimeMs === file.stats.mtimeMs
      ) {
        if (cachedThread) {
          if (!this.shouldIncludeThread(cachedThread)) {
            return null;
          }
          return {
            thread: cachedThread,
            sessionId: knownState.sessionId,
            rootKind: knownState.rootKind,
            sessionPath: knownState.sessionPath,
            fileSize: knownState.fileSize,
            fileMtimeMs: knownState.fileMtimeMs,
            contentHash: knownState.contentHash
          } satisfies LocalSessionThreadRecord;
        }
      }
      const sessionFile = await readSessionFile(file.sessionPath);
      const thread = normalizeSessionThread(file.sessionPath, file.date, sessionFile.events);
      if (!thread) {
        return null;
      }
      if (!this.shouldIncludeThread(thread)) {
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

  private shouldIncludeThread(thread: Thread): boolean {
    const baseline = this.options.baseline;
    if (this.options.allowHistory === true || !baseline) {
      return true;
    }
    if (thread.date < baseline.effectiveFrom) {
      return false;
    }
    if (!baseline.cutoffCreatedAt) {
      return true;
    }
    const cutoffDate = localCalendarDate(new Date(baseline.cutoffCreatedAt));
    if (thread.date !== cutoffDate) {
      return true;
    }
    const threadCreatedAt = Date.parse(thread.createdAt);
    const cutoffCreatedAt = Date.parse(baseline.cutoffCreatedAt);
    if (Number.isFinite(threadCreatedAt) && Number.isFinite(cutoffCreatedAt)) {
      return threadCreatedAt >= cutoffCreatedAt;
    }
    return thread.createdAt >= baseline.cutoffCreatedAt;
  }
}
