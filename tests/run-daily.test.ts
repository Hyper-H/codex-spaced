import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { runDaily } from "../src/core/pipeline.js";

test("runDaily builds a local learning loop from fixture input", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-"));
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "data");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    const result = await runDaily(repo, {
      date: "2026-04-03",
      inputPath,
      outputDir,
      dryRun: false
    });

    assert.equal(result.threadsCollected, 3);
    assert.equal(result.extractionsGenerated, 3);
    assert.equal(result.cardsGenerated, 3);
    assert.equal(result.summary.threadsCount, 2);

    const cardsArtifact = JSON.parse(
      await readFile(join(outputDir, "cards", "2026-04-03.json"), "utf8")
    ) as Array<{ question: string }>;
    assert.equal(cardsArtifact.length, 3);
    const firstQuestion = cardsArtifact[0]?.question ?? "";
    assert.match(firstQuestion, /OAuth|SQLite/i);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
