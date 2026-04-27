import { AnkiAdapter, getAnkiConfigFromEnv } from "../adapters/anki/client.js";
import { dirname, join, resolve } from "node:path";
import { FileArtifactWriter } from "../adapters/artifacts/file-artifact-writer.js";
import { createStartFromNowBaseline } from "../adapters/codex-local-source/import-state.js";
import { discoverSessionFilesByDate } from "../adapters/codex-local-source/session-discovery.js";
import { LocalSessionThreadSource } from "../adapters/codex-local-source/thread-source.js";
import { JsonThreadSource } from "../adapters/codex-source/fixture-thread-source.js";
import { NotionAdapter, getNotionConfigFromEnv } from "../adapters/notion/client.js";
import { openDatabase } from "../adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";
import { LocalSessionThreadRecord } from "../core/contracts.js";
import { LocalSessionBaseline, nowIso } from "../core/domain.js";
import { localCalendarDate } from "../core/time.js";
import { RecallApp } from "./app.js";
import { homedir } from "node:os";

export interface RuntimePaths {
  inputPath: string;
  sessionsRoot: string;
  archivedSessionsRoot: string;
  dbPath: string;
  outputDir: string;
  useJsonInput: boolean;
}

export interface RuntimeSourceOptions {
  allowHistory?: boolean;
  baselineDate?: string | null;
  forceMode?: boolean;
  persistEmptyBaseline?: boolean;
}

function defaultCodexRoot(): string {
  return join(homedir(), ".codex");
}

function resolveLocalSessionBaseline(
  repo: SqliteRepository,
  options: RuntimeSourceOptions = {}
): LocalSessionBaseline | null {
  if (options.allowHistory) {
    return options.baselineDate
      ? createStartFromNowBaseline(options.baselineDate, `${options.baselineDate}T00:00:00.000Z`)
      : null;
  }
  const existing = repo.getLocalSessionBaseline();
  if (existing) {
    return existing;
  }
  const today = localCalendarDate();
  if (options.baselineDate) {
    const effectiveFrom = options.baselineDate <= today ? options.baselineDate : today;
    const cutoffCreatedAt = effectiveFrom < today ? `${effectiveFrom}T00:00:00.000Z` : nowIso();
    return createStartFromNowBaseline(effectiveFrom, cutoffCreatedAt);
  }
  const baselineDate = options.baselineDate ?? today;
  return createStartFromNowBaseline(baselineDate);
}

function shouldPersistFromLocalRecords(records: LocalSessionThreadRecord[]) {
  return records.some((record) =>
    record.thread.source === "codex-local-session" ||
    record.thread.source === "codex-local-session-placeholder"
  );
}

async function hasLocalSessionFilesByDate(paths: RuntimePaths, date: string) {
  const files = await discoverSessionFilesByDate(
    {
      sessions: paths.sessionsRoot,
      archived_sessions: paths.archivedSessionsRoot
    },
    date,
    { includeUnstable: true }
  );
  return files.length > 0;
}

function createThreadSource(paths: RuntimePaths, repo: SqliteRepository, options: RuntimeSourceOptions = {}) {
  if (paths.useJsonInput) {
    return {
      source: new JsonThreadSource(paths.inputPath),
      localSessionBaseline: null,
      shouldPersistLocalSessionBaseline: () => false
    };
  }

  const hadLocalSessionBaseline = repo.getLocalSessionBaseline() !== null;
  const baseline = resolveLocalSessionBaseline(repo, options);
  const localSource = new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    baseline,
    allowHistory: options.allowHistory === true,
    loadKnownStatesByDate: (date) => repo.listLocalSessionImportStatesByDate(date),
    loadCachedThreadsByDate: (date) => repo.listThreadsByDate(date)
  });
  if (
    repo.hasNonLocalThreads()
  ) {
    let shouldPersistBaseline = false;
    const dedupeMergedThreads = (threads: Array<{ thread: import("../core/domain.js").Thread }>) => {
      const ordered: Array<{ thread: import("../core/domain.js").Thread }> = [];
      const indexByThreadId = new Map<string, number>();
      for (const entry of threads) {
        const existingIndex = indexByThreadId.get(entry.thread.threadId);
        if (existingIndex === undefined) {
          indexByThreadId.set(entry.thread.threadId, ordered.length);
          ordered.push(entry);
          continue;
        }
        const current = ordered[existingIndex]!;
        const currentIsPlaceholder = current.thread.source === "codex-local-session-placeholder";
        const entryIsPlaceholder = entry.thread.source === "codex-local-session-placeholder";
        const currentIsLocal = current.thread.source === "codex-local-session";
        const entryIsLocal = entry.thread.source === "codex-local-session";
        const preferred =
          currentIsPlaceholder && !entryIsPlaceholder ? (entryIsLocal ? entry : current)
            : entryIsPlaceholder && !currentIsPlaceholder ? (currentIsLocal ? current : entry)
            : currentIsLocal ? current
              : entryIsLocal ? entry
                : current.thread.createdAt <= entry.thread.createdAt ? current : entry;
        ordered[existingIndex] = preferred;
      }
      return ordered;
    };
    const buildLegacyRecords = (date: string) =>
      repo.listThreadsByDate(date)
        .filter((thread) => thread.source !== "codex-local-session")
        .map((thread) => ({
          thread,
          sessionId: `legacy:${thread.threadId}`,
          rootKind: "sessions" as const,
          sessionPath: `legacy:${thread.threadId}`,
          fileSize: 0,
          fileMtimeMs: 0,
          contentHash: ""
        }));
    return {
      source: {
        collectRecordsByDate: async (date: string, limit?: number) => {
          const legacyRecords = buildLegacyRecords(date);
          const sortMergedRecords = (records: LocalSessionThreadRecord[]) =>
            dedupeMergedThreads(records)
              .sort((left, right) => left.thread.createdAt.localeCompare(right.thread.createdAt) || left.thread.threadId.localeCompare(right.thread.threadId));
          if (typeof limit === "number" && options.forceMode === true) {
            const localRecords = await localSource.collectRecordsByDate(date, limit);
            shouldPersistBaseline = shouldPersistFromLocalRecords(localRecords);
            return sortMergedRecords([...legacyRecords, ...localRecords]);
          }
          if (typeof limit === "number") {
            const previewLocalRecords = await localSource.collectRecordsByDate(date, 0);
            const parseBudget = Math.min(
              limit,
              previewLocalRecords.filter((record) => record.thread.source === "codex-local-session-placeholder").length
            );
            if (parseBudget === 0) {
              shouldPersistBaseline = shouldPersistFromLocalRecords(previewLocalRecords);
              return sortMergedRecords([...legacyRecords, ...previewLocalRecords]);
            }
            const localRecords = await localSource.collectRecordsByDate(date, parseBudget);
            shouldPersistBaseline = shouldPersistFromLocalRecords(localRecords);
            return sortMergedRecords([...legacyRecords, ...localRecords]);
          }
          const localRecords = await localSource.collectRecordsByDate(date, limit);
          shouldPersistBaseline = shouldPersistFromLocalRecords(localRecords);
          return sortMergedRecords([...legacyRecords, ...localRecords]);
        },
        collectByDate: async (date: string, limit?: number) => {
          const legacyThreads = buildLegacyRecords(date).map((record) => record.thread);
          const localThreads = await localSource.collectByDate(date, limit);
          shouldPersistBaseline = localThreads.some((thread) => thread.source === "codex-local-session");
          const merged = dedupeMergedThreads([...legacyThreads.map((thread) => ({ thread })), ...localThreads.map((thread) => ({ thread }))]).map((entry) => entry.thread);
          const seen = new Set<string>();
          return merged
            .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.threadId.localeCompare(right.threadId))
            .filter((thread) => {
              if (seen.has(thread.threadId)) {
                return false;
              }
              seen.add(thread.threadId);
              return true;
            });
        }
      },
      localSessionBaseline: baseline,
      shouldPersistLocalSessionBaseline: () => shouldPersistBaseline
    };
  }
  let shouldPersistBaseline = false;
  const shouldPersistEmptyFirstRun = async (date: string, recordsLength: number) =>
    options.persistEmptyBaseline === true &&
    recordsLength === 0 &&
    !hadLocalSessionBaseline &&
    !(await hasLocalSessionFilesByDate(paths, date));
  return {
    source: {
      collectRecordsByDate: async (date: string, limit?: number) => {
        const records = await localSource.collectRecordsByDate(date, limit);
        shouldPersistBaseline = shouldPersistFromLocalRecords(records) || await shouldPersistEmptyFirstRun(date, records.length);
        return records;
      },
      collectByDate: async (date: string, limit?: number) => {
        const threads = await localSource.collectByDate(date, limit);
        shouldPersistBaseline = threads.some((thread) => thread.source === "codex-local-session") || await shouldPersistEmptyFirstRun(date, threads.length);
        return threads;
      }
    },
    localSessionBaseline: baseline,
    shouldPersistLocalSessionBaseline: () => shouldPersistBaseline
  };
}

export function createRuntime(paths: RuntimePaths, env: NodeJS.ProcessEnv, sourceOptions: RuntimeSourceOptions = {}) {
  const db = openDatabase(paths.dbPath);
  const repo = new SqliteRepository(db);
  const { source, localSessionBaseline, shouldPersistLocalSessionBaseline } = createThreadSource(paths, repo, sourceOptions);
  const writer = new FileArtifactWriter(paths.outputDir);
  const ankiConfig = getAnkiConfigFromEnv(env);
  const ankiSync = ankiConfig ? new AnkiAdapter(ankiConfig) : null;
  const notionConfig = getNotionConfigFromEnv(env);
  const notionSync = notionConfig ? new NotionAdapter(notionConfig) : null;
  const app = new RecallApp(source, repo, writer, notionSync, ankiSync);

  return {
    app,
    repo,
    localSessionBaseline,
    shouldPersistLocalSessionBaseline,
    close: () => db.close()
  };
}

export function defaultPaths(date: string, overrides: Record<string, string | boolean>) {
  const codexRoot = defaultCodexRoot();
  const useJsonInput = typeof overrides.input === "string";
  const sessionsRoot =
    typeof overrides["sessions-root"] === "string"
      ? String(overrides["sessions-root"])
      : join(codexRoot, "sessions");
  return {
    inputPath:
      useJsonInput
        ? String(overrides.input)
        : sessionsRoot,
    sessionsRoot,
    archivedSessionsRoot:
      typeof overrides["archived-sessions-root"] === "string"
        ? String(overrides["archived-sessions-root"])
        : typeof overrides["sessions-root"] === "string"
          ? join(dirname(sessionsRoot), "archived_sessions")
          : join(codexRoot, "archived_sessions"),
    dbPath:
      typeof overrides.db === "string"
        ? String(overrides.db)
        : resolve("data", "cache", "codex-recall.db"),
    outputDir:
      typeof overrides["output-dir"] === "string"
        ? String(overrides["output-dir"])
        : resolve("data"),
    useJsonInput
  };
}
