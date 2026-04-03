import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { RecallApp } from "../src/host/app.js";
import { runDailyPipeline } from "../src/core/pipeline.js";
import { ArtifactWriter } from "../src/core/contracts.js";

class MemoryWriter implements ArtifactWriter {
  public readonly writes: Array<{ kind: string; name: string; payload: unknown }> = [];

  async write(kind: "raw" | "extracted" | "summaries" | "cards" | "sync" | "automation", name: string, payload: unknown): Promise<void> {
    this.writes.push({ kind, name, payload });
  }
}

test("runDaily builds a local learning loop from fixture input", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();

  try {
    const result = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    assert.equal(result.threads.length, 3);
    assert.equal(result.extractions.length, 3);
    assert.equal(result.cards.length, 3);
    assert.equal(result.summary?.threadsCount, 2);
    assert.equal(writer.writes.length, 4);

    const cardsArtifact = writer.writes.find((entry) => entry.kind === "cards")?.payload as Array<{ question: string }>;
    assert.equal(cardsArtifact.length, 3);
    const firstQuestion = cardsArtifact[0]?.question ?? "";
    assert.match(firstQuestion, /OAuth|SQLite/i);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("RecallApp.runDaily dry-run uses the in-memory preview pipeline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-app-dry-run-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();
  const app = new RecallApp(new JsonThreadSource(inputPath), repo, writer, null);

  try {
    const result = await app.runDaily({
      date: "2026-04-03",
      dryRun: true,
      force: false,
      debug: false
    });

    assert.equal(result.threadsCollected, 3);
    assert.equal(result.extractionsGenerated, 3);
    assert.equal(result.cardsGenerated, 3);
    assert.equal(result.summary?.threadsCount, 2);
    assert.equal(result.sync?.status, "dry_run");
    assert.equal(repo.listThreadsByDate("2026-04-03").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
