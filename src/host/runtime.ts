import { AnkiAdapter, getAnkiConfigFromEnv } from "../adapters/anki/client.js";
import { resolve } from "node:path";
import { FileArtifactWriter } from "../adapters/artifacts/file-artifact-writer.js";
import { JsonThreadSource } from "../adapters/codex-source/fixture-thread-source.js";
import { NotionAdapter, getNotionConfigFromEnv } from "../adapters/notion/client.js";
import { openDatabase } from "../adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";
import { RecallApp } from "./app.js";

export interface RuntimePaths {
  inputPath: string;
  dbPath: string;
  outputDir: string;
}

export function createRuntime(paths: RuntimePaths, env: NodeJS.ProcessEnv) {
  const db = openDatabase(paths.dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(paths.inputPath);
  const writer = new FileArtifactWriter(paths.outputDir);
  const ankiConfig = getAnkiConfigFromEnv(env);
  const ankiSync = ankiConfig ? new AnkiAdapter(ankiConfig) : null;
  const notionConfig = getNotionConfigFromEnv(env);
  const notionSync = notionConfig ? new NotionAdapter(notionConfig) : null;
  const app = new RecallApp(source, repo, writer, notionSync, ankiSync);

  return {
    app,
    close: () => db.close()
  };
}

export function defaultPaths(date: string, overrides: Record<string, string | boolean>) {
  return {
    inputPath:
      typeof overrides.input === "string"
        ? String(overrides.input)
        : resolve("data", "fixtures", `codex-export-${date}.json`),
    dbPath:
      typeof overrides.db === "string"
        ? String(overrides.db)
        : resolve("data", "cache", "codex-recall.db"),
    outputDir:
      typeof overrides["output-dir"] === "string"
        ? String(overrides["output-dir"])
        : resolve("data")
  };
}
