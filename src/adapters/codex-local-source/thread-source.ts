import { LocalSessionThreadRecord, ThreadSource, ThreadSourceWithRecords } from "../../core/contracts.js";
import { LocalSessionBaseline, LocalSessionImportState, Thread, assertValidDate } from "../../core/domain.js";
import type { SessionFileContents } from "./session-reader.js";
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

type DiscoveredSessionFile = Awaited<ReturnType<typeof discoverSessionFilesByDate>>[number];

export class LocalSessionThreadSource implements ThreadSourceWithRecords {
  constructor(private readonly options: LocalSessionSourceOptions) {}

  private choosePreferredFile(
    current: DiscoveredSessionFile,
    candidate: DiscoveredSessionFile
  ) {
    const currentStable = isStableSessionFile(current.stats, this.options);
    const candidateStable = isStableSessionFile(candidate.stats, this.options);
    if (currentStable !== candidateStable) {
      return currentStable ? current : candidate;
    }
    if (current.stats.mtimeMs !== candidate.stats.mtimeMs) {
      return current.stats.mtimeMs >= candidate.stats.mtimeMs ? current : candidate;
    }
    if (current.stats.size !== candidate.stats.size) {
      return current.stats.size >= candidate.stats.size ? current : candidate;
    }
    if (current.rootKind !== candidate.rootKind) {
      return current.rootKind === "sessions" ? current : candidate;
    }
    return current.sessionPath <= candidate.sessionPath ? current : candidate;
  }

  private dedupeFiles(
    files: Awaited<ReturnType<typeof discoverSessionFilesByDate>>
  ): Awaited<ReturnType<typeof discoverSessionFilesByDate>> {
    const ordered: Awaited<ReturnType<typeof discoverSessionFilesByDate>> = [];
    const indexBySessionId = new Map<string, number>();
    for (const file of files) {
      const sessionId = this.deriveThreadIdFromPath(file.sessionPath);
      const existingIndex = indexBySessionId.get(sessionId);
      if (existingIndex === undefined) {
        indexBySessionId.set(sessionId, ordered.length);
        ordered.push(file);
        continue;
      }
      ordered[existingIndex] = this.choosePreferredFile(ordered[existingIndex]!, file);
    }
    return ordered;
  }

  private deferredPlaceholderThread(
    file: DiscoveredSessionFile,
    knownState?: LocalSessionImportState,
    cachedThread?: Thread | null
  ): Thread {
    const threadId = knownState?.threadId ?? this.deriveThreadIdFromPath(file.sessionPath);
    const filename = file.sessionPath.replaceAll("\\", "/").split("/").pop() ?? "";
    const timestampMatch = filename.match(/^rollout-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-/);
    const placeholderCreatedAt = timestampMatch
      ? this.localFilenameTimestampToIso(timestampMatch[1]!, timestampMatch[2]!, timestampMatch[3]!, timestampMatch[4]!)
      : this.localFilenameTimestampToIso(file.date, "00", "00", "00");
    return {
      threadId,
      title: cachedThread?.title ?? threadId,
      createdAt: cachedThread?.createdAt ?? placeholderCreatedAt,
      date: file.date,
      messages: [],
      source: "codex-local-session-placeholder"
    };
  }

  private knownFallbackRecord(
    file: DiscoveredSessionFile,
    knownState: LocalSessionImportState,
    cachedThread?: Thread | null
  ): LocalSessionThreadRecord | null {
    if (cachedThread) {
      if (!this.shouldIncludeThread(cachedThread)) {
        return null;
      }
      return {
        thread: cachedThread,
        sessionId: knownState.sessionId,
        rootKind: file.rootKind,
        sessionPath: file.sessionPath,
        fileSize: file.stats.size,
        fileMtimeMs: file.stats.mtimeMs,
        contentHash: knownState.contentHash,
        isCachedReuse: true
      };
    }
    const deferredThread = this.deferredPlaceholderThread(file, knownState, cachedThread);
    if (!this.shouldIncludeThread(deferredThread)) {
      return null;
    }
    return {
      thread: deferredThread,
      sessionId: knownState.sessionId,
      rootKind: file.rootKind,
      sessionPath: file.sessionPath,
      fileSize: file.stats.size,
      fileMtimeMs: file.stats.mtimeMs,
      contentHash: knownState.contentHash
    };
  }

  private localFilenameTimestampToIso(date: string, hour: string, minute: string, second: string): string {
    const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
    const localDate = new Date(
      year ?? 0,
      (month ?? 1) - 1,
      day ?? 1,
      Number.parseInt(hour, 10),
      Number.parseInt(minute, 10),
      Number.parseInt(second, 10)
    );
    return Number.isNaN(localDate.getTime()) ? `${date}T00:00:00.000Z` : localDate.toISOString();
  }

  private deriveThreadIdFromPath(sessionPath: string): string {
    const normalizedPath = sessionPath.replaceAll("\\", "/");
    const filename = normalizedPath.split("/").pop()?.replace(/\.jsonl$/i, "") ?? normalizedPath;
    const sessionIdMatch = filename.match(/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)$/);
    return sessionIdMatch ? sessionIdMatch[1]! : filename;
  }

  private choosePreferredRecord(current: LocalSessionThreadRecord, candidate: LocalSessionThreadRecord): LocalSessionThreadRecord {
    if (current.fileMtimeMs !== candidate.fileMtimeMs) {
      return current.fileMtimeMs >= candidate.fileMtimeMs ? current : candidate;
    }
    if (current.fileSize !== candidate.fileSize) {
      return current.fileSize >= candidate.fileSize ? current : candidate;
    }
    if (current.rootKind !== candidate.rootKind) {
      return current.rootKind === "sessions" ? current : candidate;
    }
    return current.sessionPath <= candidate.sessionPath ? current : candidate;
  }

  private dedupeRecords(records: LocalSessionThreadRecord[]): LocalSessionThreadRecord[] {
    const ordered: LocalSessionThreadRecord[] = [];
    const indexBySessionId = new Map<string, number>();
    for (const record of records) {
      const existingIndex = indexBySessionId.get(record.sessionId);
      if (existingIndex === undefined) {
        indexBySessionId.set(record.sessionId, ordered.length);
        ordered.push(record);
        continue;
      }
      ordered[existingIndex] = this.choosePreferredRecord(ordered[existingIndex]!, record);
    }
    return ordered;
  }

  private async readSessionFileOrNull(sessionPath: string): Promise<SessionFileContents | null> {
    try {
      return await readSessionFile(sessionPath);
    } catch {
      return null;
    }
  }

  async collectByDate(date: string, limit?: number): Promise<Thread[]> {
    const records = await this.collectRecordsByDate(date, limit);
    return records
      .map((record) => record.thread)
      .filter((thread) => thread.source !== "codex-local-session-placeholder");
  }

  async collectRecordsByDate(date: string, limit?: number): Promise<LocalSessionThreadRecord[]> {
    assertValidDate(date);
    if (
      this.options.allowHistory !== true &&
      this.options.baseline &&
      date < this.options.baseline.effectiveFrom
    ) {
      const knownStates = this.options.loadKnownStatesByDate?.(date)
        ?? [...(this.options.knownStatesByPath?.values() ?? [])].filter((state) => state.date === date);
      const cachedThreads = this.options.loadCachedThreadsByDate?.(date)
        ?? [...(this.options.cachedThreadsById?.values() ?? [])].filter((thread) => thread.date === date);
      const threadById = new Map(cachedThreads.map((thread) => [thread.threadId, thread]));
      return knownStates.flatMap((state) => {
        const thread = threadById.get(state.threadId);
        return thread ? [{
          thread,
          sessionId: state.sessionId,
          rootKind: state.rootKind,
          sessionPath: state.sessionPath,
          fileSize: state.fileSize,
          fileMtimeMs: state.fileMtimeMs,
          contentHash: state.contentHash
        } satisfies LocalSessionThreadRecord] : [];
      });
    }
    const roots = {
      sessions: this.options.sessionsRoot,
      ...(this.options.archivedSessionsRoot
        ? { archived_sessions: this.options.archivedSessionsRoot }
        : {})
    };
    const files = this.dedupeFiles(await discoverSessionFilesByDate(
      roots,
      date,
      {
        ...this.options,
        includeUnstable: true
      }
    ));
    const knownStatesByPath = this.options.loadKnownStatesByDate
      ? new Map(this.options.loadKnownStatesByDate(date).map((state) => [state.sessionPath, state]))
      : this.options.knownStatesByPath;
    const knownStatesBySessionId = this.options.loadKnownStatesByDate
      ? new Map(this.options.loadKnownStatesByDate(date).map((state) => [state.sessionId, state]))
      : this.options.knownStatesByPath
        ? new Map([...this.options.knownStatesByPath.values()].map((state) => [state.sessionId, state]))
        : undefined;
    const cachedThreadsById = this.options.loadCachedThreadsByDate
      ? new Map(this.options.loadCachedThreadsByDate(date)
        .filter((thread) => thread.source === "codex-local-session")
        .map((thread) => [thread.threadId, thread]))
      : this.options.cachedThreadsById
        ? new Map([...this.options.cachedThreadsById.entries()].filter(([, thread]) => thread.source === "codex-local-session"))
        : undefined;
    let remainingParseBudget = typeof limit === "number" ? limit : Number.POSITIVE_INFINITY;
    const records: LocalSessionThreadRecord[] = [];
    for (const file of files) {
      const stable = isStableSessionFile(file.stats, this.options);
      const knownState = knownStatesByPath?.get(file.sessionPath)
        ?? knownStatesBySessionId?.get(this.deriveThreadIdFromPath(file.sessionPath));
      const cachedThread = knownState ? cachedThreadsById?.get(knownState.threadId) : null;
      if (!stable) {
        const deferredThread = this.deferredPlaceholderThread(file, knownState, cachedThread);
        if (!this.shouldIncludeThread(deferredThread)) {
          continue;
        }
        records.push({
          thread: deferredThread,
          sessionId: knownState?.sessionId ?? deferredThread.threadId,
          rootKind: knownState?.rootKind ?? file.rootKind,
          sessionPath: knownState?.sessionPath ?? file.sessionPath,
          fileSize: knownState?.fileSize ?? file.stats.size,
          fileMtimeMs: knownState?.fileMtimeMs ?? file.stats.mtimeMs,
          contentHash: knownState?.contentHash ?? "",
          ...(cachedThread ? { isCachedReuse: true } : {})
        } satisfies LocalSessionThreadRecord);
        continue;
      }
      if (
        knownState &&
        knownState.fileSize === file.stats.size &&
        knownState.fileMtimeMs === file.stats.mtimeMs
      ) {
        if (cachedThread) {
          const sessionFile = await this.readSessionFileOrNull(file.sessionPath);
          if (!sessionFile) {
            const fallbackRecord = this.knownFallbackRecord(file, knownState, cachedThread);
            if (fallbackRecord) {
              records.push(fallbackRecord);
            }
            continue;
          }
          if (sessionFile.contentHash !== knownState.contentHash) {
            const thread = normalizeSessionThread(file.sessionPath, file.date, sessionFile.events);
            if (!thread) {
              const fallbackRecord = this.knownFallbackRecord(file, knownState, cachedThread);
              if (fallbackRecord) {
                records.push(fallbackRecord);
              }
              continue;
            }
            if (!this.shouldIncludeThread(thread)) {
              continue;
            }
            records.push({
              thread,
              sessionId: thread.threadId,
              rootKind: file.rootKind,
              sessionPath: file.sessionPath,
              fileSize: file.stats.size,
              fileMtimeMs: file.stats.mtimeMs,
              contentHash: sessionFile.contentHash
            } satisfies LocalSessionThreadRecord);
            continue;
          }
          if (!this.shouldIncludeThread(cachedThread)) {
            continue;
          }
          records.push({
            thread: cachedThread,
            sessionId: knownState.sessionId,
            rootKind: file.rootKind,
            sessionPath: file.sessionPath,
            fileSize: file.stats.size,
            fileMtimeMs: file.stats.mtimeMs,
            contentHash: knownState.contentHash,
            isCachedReuse: true
          } satisfies LocalSessionThreadRecord);
          continue;
        }
      }
      if (remainingParseBudget <= 0) {
        const deferredThread = this.deferredPlaceholderThread(file, knownState, cachedThread);
        if (!this.shouldIncludeThread(deferredThread)) {
          continue;
        }
        records.push({
          thread: deferredThread,
          sessionId: deferredThread.threadId,
          rootKind: file.rootKind,
          sessionPath: file.sessionPath,
          fileSize: file.stats.size,
          fileMtimeMs: file.stats.mtimeMs,
          contentHash: knownState?.contentHash ?? ""
        } satisfies LocalSessionThreadRecord);
        continue;
      }
      const sessionFile = await this.readSessionFileOrNull(file.sessionPath);
      if (!sessionFile) {
        if (knownState) {
          const fallbackRecord = this.knownFallbackRecord(file, knownState, cachedThread);
          if (fallbackRecord) {
            records.push(fallbackRecord);
          }
        }
        continue;
      }
      const thread = normalizeSessionThread(file.sessionPath, file.date, sessionFile.events);
      if (!thread) {
        if (knownState) {
          const fallbackRecord = this.knownFallbackRecord(file, knownState, cachedThread);
          if (fallbackRecord) {
            records.push(fallbackRecord);
          }
        }
        continue;
      }
      if (!this.shouldIncludeThread(thread)) {
        continue;
      }
      remainingParseBudget -= 1;
      records.push({
        thread,
        sessionId: thread.threadId,
        rootKind: file.rootKind,
        sessionPath: file.sessionPath,
        fileSize: file.stats.size,
        fileMtimeMs: file.stats.mtimeMs,
        contentHash: sessionFile.contentHash
      } satisfies LocalSessionThreadRecord);
    }

    return this.dedupeRecords(records);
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
