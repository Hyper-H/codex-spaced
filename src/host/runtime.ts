import { AnkiAdapter, getAnkiConfigFromEnv } from "../adapters/anki/client.js";
import { join, resolve } from "node:path";
import { FileArtifactWriter } from "../adapters/artifacts/file-artifact-writer.js";
import { createStartFromNowBaseline } from "../adapters/codex-local-source/import-state.js";
import { LocalSessionThreadSource } from "../adapters/codex-local-source/thread-source.js";
import { JsonThreadSource } from "../adapters/codex-source/fixture-thread-source.js";
import { NotionAdapter, getNotionConfigFromEnv } from "../adapters/notion/client.js";
import { openDatabase } from "../adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";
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
  persistBaselineIfMissing?: boolean;
}

function defaultCodexRoot(): string {
  return join(homedir(), ".codex");
}

function resolveLocalSessionBaseline(
  repo: SqliteRepository,
  options: RuntimeSourceOptions = {},
  persistIfMissing = true
): string | null {
  if (options.allowHistory) {
    return options.baselineDate ?? null;
  }
  if (options.baselineDate) {
    return options.baselineDate;
  }
  const existing = repo.getLocalSessionBaseline();
  if (existing) {
    return existing.effectiveFrom;
  }
  const baselineDate = localCalendarDate();
  if (persistIfMissing) {
    repo.setLocalSessionBaseline(createStartFromNowBaseline(baselineDate));
  }
  return baselineDate;
}

function createThreadSource(paths: RuntimePaths, repo: SqliteRepository, options: RuntimeSourceOptions = {}) {
  if (paths.useJsonInput) {
    return new JsonThreadSource(paths.inputPath);
  }

  return new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    baselineDate: resolveLocalSessionBaseline(repo, options, options.persistBaselineIfMissing !== false),
    allowHistory: options.allowHistory === true
  });
}

export function createRuntime(paths: RuntimePaths, env: NodeJS.ProcessEnv, sourceOptions: RuntimeSourceOptions = {}) {
  const db = openDatabase(paths.dbPath);
  const repo = new SqliteRepository(db);
  const source = createThreadSource(paths, repo, sourceOptions);
  const writer = new FileArtifactWriter(paths.outputDir);
  const ankiConfig = getAnkiConfigFromEnv(env);
  const ankiSync = ankiConfig ? new AnkiAdapter(ankiConfig) : null;
  const notionConfig = getNotionConfigFromEnv(env);
  const notionSync = notionConfig ? new NotionAdapter(notionConfig) : null;
  const app = new RecallApp(source, repo, writer, notionSync, ankiSync);

  return {
    app,
    repo,
    close: () => db.close()
  };
}

export function defaultPaths(date: string, overrides: Record<string, string | boolean>) {
  const codexRoot = defaultCodexRoot();
  const useJsonInput = typeof overrides.input === "string";
  return {
    inputPath:
      useJsonInput
        ? String(overrides.input)
        : join(codexRoot, "sessions"),
    sessionsRoot:
      typeof overrides["sessions-root"] === "string"
        ? String(overrides["sessions-root"])
        : join(codexRoot, "sessions"),
    archivedSessionsRoot:
      typeof overrides["archived-sessions-root"] === "string"
        ? String(overrides["archived-sessions-root"])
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
