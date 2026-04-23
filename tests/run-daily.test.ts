import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonThreadSource } from "../src/adapters/codex-source/fixture-thread-source.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { RecallApp } from "../src/host/app.js";
import { collectThreads, extractThreads, previewDailyPipeline, runDailyPipeline } from "../src/core/pipeline.js";
import { ArtifactWriter, LocalSessionThreadRecord } from "../src/core/contracts.js";

class MemoryWriter implements ArtifactWriter {
  public readonly writes: Array<{ kind: string; name: string; payload: unknown }> = [];

  async write(kind: "raw" | "extracted" | "summaries" | "cards" | "sync" | "automation", name: string, payload: unknown): Promise<void> {
    this.writes.push({ kind, name, payload });
  }
}

class MixedRecordSource {
  async collectByDate(_date: string) {
    return [];
  }

  async collectRecordsByDate(_date: string, _limit?: number): Promise<LocalSessionThreadRecord[]> {
    const legacyThread = {
      threadId: "shared-thread",
      title: "Legacy thread",
      createdAt: "2026-04-03T09:00:00.000Z",
      date: "2026-04-03",
      source: "codex-export",
      messages: [{ role: "user" as const, content: "legacy" }]
    };
    const localThread = {
      threadId: "shared-thread",
      title: "Local thread",
      createdAt: "2026-04-03T10:00:00.000Z",
      date: "2026-04-03",
      source: "codex-local-session",
      messages: [{ role: "user" as const, content: "local" }]
    };
    return [
      {
        thread: legacyThread,
        sessionId: "legacy:shared-thread",
        rootKind: "sessions",
        sessionPath: "legacy:shared-thread",
        fileSize: 0,
        fileMtimeMs: 0,
        contentHash: ""
      },
      {
        thread: localThread,
        sessionId: "local-session-id",
        rootKind: "sessions",
        sessionPath: "C:\\temp\\local-session.jsonl",
        fileSize: 123,
        fileMtimeMs: 456,
        contentHash: "local"
      }
    ];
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

test("no-op runDaily reruns do not re-extract the full day", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-noop-full-rerun-"));
  const dbPath = join(workspace, "cache", "test.db");
  const inputPath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const source = new JsonThreadSource(inputPath);
  const writer = new MemoryWriter();

  try {
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const rerun = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    assert.equal(rerun.extractions.length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collectThreads batches through unseen threads when limit is used repeatedly", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-limit-batch-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "two" }]
        },
        {
          id: "t3",
          title: "Thread 3",
          createdAt: "2026-04-03T12:00:00+08:00",
          messages: [{ role: "user", content: "three" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    const firstBatch = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 2
    });
    assert.deepEqual(firstBatch.threads.map((thread) => thread.threadId), ["t1", "t2"]);

    const secondBatch = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 2
    });
    assert.deepEqual(secondBatch.threads.map((thread) => thread.threadId), ["t3"]);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collectThreads matches selected local-session records by record identity", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-record-identity-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    const source = new MixedRecordSource();
    const result = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false,
      limit: 1
    });

    assert.equal(result.threads.length, 1);
    assert.equal(result.threads[0]?.source, "codex-export");
    assert.equal(repo.listLocalSessionImportStatesByDate("2026-04-03").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collectThreads still reimports changed existing threads when limit is used", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-limit-update-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    repo.saveExtractions([
      {
        threadId: "t1",
        date: "2026-04-03",
        problem: "one",
        resolution: "done",
        learnedPoints: ["one"],
        reviewWorthyPoints: [],
        worthRecording: true,
        tags: ["tag"]
      }
    ]);

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "changed" }]
        }
      ])
    );

    const changedBatch = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(changedBatch.threads.length, 1);
    assert.equal(repo.listUnextractedThreadsByDate("2026-04-03").length, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("limited collect invalidates deferred changed threads", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-deferred-invalidate-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "two" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    repo.saveExtractions([
      {
        threadId: "t1",
        date: "2026-04-03",
        problem: "one",
        resolution: "done",
        learnedPoints: ["one"],
        reviewWorthyPoints: [],
        worthRecording: true,
        tags: ["tag"]
      },
      {
        threadId: "t2",
        date: "2026-04-03",
        problem: "two",
        resolution: "done",
        learnedPoints: ["two"],
        reviewWorthyPoints: [],
        worthRecording: true,
        tags: ["tag"]
      }
    ]);

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1 updated",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        },
        {
          id: "t2",
          title: "Thread 2 updated",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "two" }]
        }
      ])
    );

    await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(repo.listExtractionsByDate("2026-04-03").length, 0);
    const collected = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.deepEqual(collected.removedThreadIds, []);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("forced limited refresh batches advance across threads", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-force-limit-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: First thread resolved.\nLearned:\n- One useful concept.\nReview:\nQ: What is one useful concept?\nA: One useful concept."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2 updated",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Second thread resolved.\nLearned:\n- Two useful concept.\nReview:\nQ: What is two useful concept?\nA: Two useful concept."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const firstCollect = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false,
      limit: 1
    });
    assert.deepEqual(firstCollect.threads.map((thread) => thread.threadId), ["t1"]);

    const firstExtract = await extractThreads(repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false,
      limit: 1
    });
    assert.deepEqual(firstExtract.map((extraction) => extraction.threadId), ["t1"]);

    const secondCollect = await collectThreads(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false,
      limit: 1
    });
    assert.deepEqual(secondCollect.threads.map((thread) => thread.threadId), ["t2"]);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("forced limited daily runs extract the same batch they collect", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-force-match-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "two" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    const result = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: true,
      debug: false,
      limit: 1
    });

    assert.equal(result.threads.length, 1);
    assert.equal(result.extractions.length, 1);
    assert.equal(result.threads[0]?.threadId, result.extractions[0]?.threadId);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("duplicate card merges keep the earliest learned date", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-duplicate-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_newer",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Because it helps with state.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-new",
        sourceThreadIds: ["t-new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    repo.saveCards([
      {
        cardId: "card_older",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Because it helps with state.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-old",
        sourceThreadIds: ["t-old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "active"
      }
    ]);

    const card = repo.getCardById("card_newer");
    assert.equal(card?.firstLearnedAt, "2026-04-03");
    assert.equal(card?.nextReviewAt, "2026-04-04");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("duplicate card merges preserve suspended status", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-suspended-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_existing",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-old",
        sourceThreadIds: ["t-old"],
        firstLearnedAt: "2026-04-03",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-04",
        difficulty: "good",
        status: "suspended"
      }
    ]);

    repo.saveCards([
      {
        cardId: "card_new",
        canonicalKey: "same concept",
        question: "Why use SQLite?",
        answer: "Because.",
        keyPoints: ["Point"],
        tags: ["sqlite"],
        sourceThreadId: "t-new",
        sourceThreadIds: ["t-new"],
        firstLearnedAt: "2026-04-05",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-06",
        difficulty: "good",
        status: "active"
      }
    ]);

    assert.equal(repo.getCardById("card_existing")?.status, "suspended");
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("updating an existing thread resets extraction state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-thread-update-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([
      {
        threadId: "t_update",
        title: "Original",
        createdAt: "2026-04-03T10:00:00+08:00",
        date: "2026-04-03",
        source: "codex-export",
        messages: [{ role: "user", content: "first" }]
      }
    ]);
    repo.saveExtractions([
      {
        threadId: "t_update",
        date: "2026-04-03",
        problem: "first",
        resolution: "done",
        learnedPoints: ["one"],
        reviewWorthyPoints: [],
        worthRecording: true,
        tags: ["tag"]
      }
    ]);

    repo.upsertThreads([
      {
        threadId: "t_update",
        title: "Original",
        createdAt: "2026-04-03T10:00:00+08:00",
        date: "2026-04-03",
        source: "codex-export",
        messages: [{ role: "user", content: "changed" }]
      }
    ]);

    assert.equal(repo.listUnextractedThreadsByDate("2026-04-03").length, 1);
    assert.equal(repo.listExtractionsByDate("2026-04-03").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("regenerating a changed thread removes obsolete cards", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-stale-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t_oauth",
          title: "OAuth thread",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [
            { role: "user", content: "How should I handle callback state?" },
            {
              role: "assistant",
              content: "Resolution: Validate state.\nLearned:\n- State prevents CSRF.\nReview:\nQ: Why validate state?\nA: To prevent CSRF.\nQ: Why avoid localStorage?\nA: Because it is risky.\nTags: oauth"
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listCardsByDate("2026-04-03").length, 2);
    assert.ok(repo.getDailySummary("2026-04-03"));

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t_oauth",
          title: "OAuth thread",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [
            { role: "user", content: "How should I handle callback state?" },
            {
              role: "assistant",
              content: "Resolution: Validate state.\nLearned:\n- State prevents CSRF.\nReview:\nQ: Why validate state?\nA: To prevent CSRF.\nTags: oauth"
            }
          ]
        }
      ])
    );

    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listCardsByDate("2026-04-03").length, 1);
    assert.ok(repo.getDailySummary("2026-04-03"));

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t_oauth",
          title: "OAuth thread",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [
            { role: "user", content: "How should I handle callback state?" },
            {
              role: "assistant",
              content: "Resolution: Renamed a local variable."
            }
          ]
        }
      ])
    );

    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listCardsByDate("2026-04-03").length, 0);
    assert.equal(repo.getDailySummary("2026-04-03"), null);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("runDaily removes threads that disappear from the source export", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-missing-thread-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t_keep",
          title: "Keep",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "keep" }]
        },
        {
          id: "t_remove",
          title: "Remove",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "remove" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.equal(repo.listThreadsByDate("2026-04-03").length, 2);

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t_keep",
          title: "Keep",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "keep" }]
        }
      ])
    );

    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    assert.deepEqual(repo.listThreadsByDate("2026-04-03").map((thread) => thread.threadId), ["t_keep"]);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("moving a thread to a new day invalidates the old day's summary", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-move-thread-day-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([
      {
        threadId: "t_move",
        title: "Move me",
        createdAt: "2026-04-03T10:00:00+08:00",
        date: "2026-04-03",
        source: "codex-export",
        messages: [{ role: "user", content: "hello" }]
      }
    ]);
    repo.saveExtractions([
      {
        threadId: "t_move",
        date: "2026-04-03",
        problem: "hello",
        resolution: "done",
        learnedPoints: ["one"],
        reviewWorthyPoints: [{ question: "Why?", answer: "Because." }],
        worthRecording: true,
        tags: ["tag"]
      }
    ]);
    repo.saveDailySummary({
      date: "2026-04-03",
      title: "Daily Learning Log - 2026-04-03",
      summary: "Summary",
      topics: ["tag"],
      keyLearnings: ["one"],
      problemsSolved: ["hello"],
      weakPoints: [],
      reviewSuggestions: [],
      threadsCount: 1,
      generatedAt: "2026-04-03T00:00:00.000Z"
    });

    repo.upsertThreads([
      {
        threadId: "t_move",
        title: "Move me",
        createdAt: "2026-04-04T10:00:00+08:00",
        date: "2026-04-04",
        source: "codex-export",
        messages: [{ role: "user", content: "hello" }]
      }
    ]);

    assert.equal(repo.getDailySummary("2026-04-03"), null);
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
    assert.equal(result.ankiSync?.status, "dry_run");
    assert.equal(repo.listThreadsByDate("2026-04-03").length, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("runDailyPipeline marks partial refreshes when limited batches remain", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-partial-refresh-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: First thread resolved.\nLearned:\n- One useful concept.\nReview:\nQ: What is one useful concept?\nA: One useful concept."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2 updated",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Second thread resolved.\nLearned:\n- Two useful concept.\nReview:\nQ: What is two useful concept?\nA: Two useful concept."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    const result = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });

    assert.equal(result.partialRefresh, true);
    assert.equal(result.remainingThreadCount, 1);
    assert.equal(result.summary, null);
    assert.equal(result.cards.length, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("partial refresh keeps the last complete summary intact", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-partial-summary-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: First thread resolved.\nLearned:\n- One useful concept.\nReview:\nQ: What is one useful concept?\nA: One useful concept."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2 updated",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Second thread resolved.\nLearned:\n- Two useful concept.\nReview:\nQ: What is two useful concept?\nA: Two useful concept."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });
    const previousSummary = repo.getDailySummary("2026-04-03");
    assert.ok(previousSummary);

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1 updated",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: First thread resolved.\nLearned:\n- One useful concept.\nReview:\nQ: What is one useful concept?\nA: One useful concept."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Second thread resolved.\nLearned:\n- Two useful concept.\nReview:\nQ: What is two useful concept?\nA: Two useful concept."
            }
          ]
        }
      ])
    );

    const partial = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(partial.partialRefresh, true);
    assert.deepEqual(repo.getDailySummary("2026-04-03"), previousSummary);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("partial refresh keeps cards supported only by deferred threads", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-deferred-card-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(workspace, "fixture.json");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: Shared.\nLearned:\n- Shared concept.\nReview:\nQ: Shared?\nA: Shared."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Shared later.\nLearned:\n- Shared concept.\nReview:\nQ: Shared?\nA: Shared."
            }
          ]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false
    });

    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1 updated",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [
            { role: "user", content: "one" },
            {
              role: "assistant",
              content: "Resolution: Changed.\nLearned:\n- Different concept.\nReview:\nQ: Different?\nA: Different."
            }
          ]
        },
        {
          id: "t2",
          title: "Thread 2 updated",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [
            { role: "user", content: "two" },
            {
              role: "assistant",
              content: "Resolution: Shared later.\nLearned:\n- Shared concept.\nReview:\nQ: Shared?\nA: Shared."
            }
          ]
        }
      ])
    );

    const partial = await runDailyPipeline(source, repo, writer, {
      date: "2026-04-03",
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });
    assert.equal(partial.partialRefresh, true);
    assert.ok(repo.listCardsByDate("2026-04-03").length > 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("previewDailyPipeline marks partial refreshes for limited dry-runs", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-preview-partial-"));
  const fixturePath = join(workspace, "fixture.json");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "t1",
          title: "Thread 1",
          createdAt: "2026-04-03T10:00:00+08:00",
          messages: [{ role: "user", content: "one" }]
        },
        {
          id: "t2",
          title: "Thread 2",
          createdAt: "2026-04-03T11:00:00+08:00",
          messages: [{ role: "user", content: "two" }]
        }
      ])
    );

    const source = new JsonThreadSource(fixturePath);
    const result = await previewDailyPipeline(source, {
      date: "2026-04-03",
      limit: 1
    });

    assert.equal(result.partialRefresh, true);
    assert.equal(result.remainingThreadCount, 1);
    assert.equal(result.summary, null);
    assert.equal(result.cards.length, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("previewDailyPipeline ignores cached unchanged local-session records", async () => {
  const source = {
    async collectByDate() {
      return [];
    },
    async collectRecordsByDate(): Promise<LocalSessionThreadRecord[]> {
      return [
        {
          thread: {
            threadId: "cached-local-thread",
            title: "Cached local thread",
            createdAt: "2026-04-03T10:00:00.000Z",
            date: "2026-04-03",
            source: "codex-local-session",
            messages: [
              { role: "user", content: "already imported" },
              {
                role: "assistant",
                content: "Resolution: Already imported.\nLearned:\n- Cached work should stay a no-op.\nReview:\nQ: What should cached unchanged work do in dry-run?\nA: It should stay a no-op."
              }
            ]
          },
          sessionId: "cached-local-thread",
          rootKind: "sessions",
          sessionPath: "C:\\temp\\cached-local-thread.jsonl",
          fileSize: 123,
          fileMtimeMs: 456,
          contentHash: "cached-local-thread",
          isCachedReuse: true
        }
      ];
    }
  };

  const result = await previewDailyPipeline(source, {
    date: "2026-04-03"
  });

  assert.equal(result.threads.length, 0);
  assert.equal(result.extractions.length, 0);
  assert.equal(result.cards.length, 0);
  assert.equal(result.summary, null);
  assert.equal(result.partialRefresh, false);
  assert.equal(result.remainingThreadCount, 0);
});

test("previewDailyPipeline marks record-based limits as partial refreshes", async () => {
  const source = {
    async collectByDate() {
      return [];
    },
    async collectRecordsByDate(): Promise<LocalSessionThreadRecord[]> {
      return [
        {
          thread: {
            threadId: "legacy-thread",
            title: "Legacy thread",
            createdAt: "2026-04-03T09:00:00.000Z",
            date: "2026-04-03",
            source: "codex-export",
            messages: [{ role: "user", content: "legacy" }]
          },
          sessionId: "legacy:legacy-thread",
          rootKind: "sessions",
          sessionPath: "legacy:legacy-thread",
          fileSize: 0,
          fileMtimeMs: 0,
          contentHash: ""
        },
        {
          thread: {
            threadId: "local-thread",
            title: "Local thread",
            createdAt: "2026-04-03T10:00:00.000Z",
            date: "2026-04-03",
            source: "codex-local-session",
            messages: [{ role: "user", content: "local" }]
          },
          sessionId: "local-thread",
          rootKind: "sessions",
          sessionPath: "C:\\temp\\local-thread.jsonl",
          fileSize: 123,
          fileMtimeMs: 456,
          contentHash: "local-thread"
        }
      ];
    }
  };

  const result = await previewDailyPipeline(source, {
    date: "2026-04-03",
    limit: 1
  });

  assert.equal(result.threads.length, 1);
  assert.equal(result.partialRefresh, true);
  assert.equal(result.remainingThreadCount, 1);
  assert.equal(result.summary, null);
  assert.equal(result.cards.length, 0);
});

test("collectThreads applies record limits after filtering unchanged local sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-record-limit-filter-"));
  const dbPath = join(workspace, "cache", "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);
  const writer = new MemoryWriter();
  const date = "2026-04-03";
  const unchangedThread = {
    threadId: "legacy-thread",
    title: "Legacy thread",
    createdAt: `${date}T09:00:00.000Z`,
    date,
    source: "codex-export" as const,
    messages: [{ role: "user" as const, content: "same legacy content" }]
  };
  const newThread = {
    threadId: "new-local",
    title: "New local",
    createdAt: `${date}T10:00:00.000Z`,
    date,
    source: "codex-local-session" as const,
    messages: [{ role: "user" as const, content: "new actionable local content" }]
  };
  const source = {
    async collectByDate() {
      return [];
    },
    async collectRecordsByDate(_date: string, limit?: number): Promise<LocalSessionThreadRecord[]> {
      const records: LocalSessionThreadRecord[] = [
        {
          thread: unchangedThread,
          sessionId: `legacy:${unchangedThread.threadId}`,
          rootKind: "sessions",
          sessionPath: `legacy:${unchangedThread.threadId}`,
          fileSize: 100,
          fileMtimeMs: 1,
          contentHash: "unchanged"
        },
        {
          thread: newThread,
          sessionId: newThread.threadId,
          rootKind: "sessions",
          sessionPath: "C:\\temp\\new-local.jsonl",
          fileSize: 120,
          fileMtimeMs: 2,
          contentHash: "new"
        }
      ];
      return typeof limit === "number" ? records.slice(0, limit) : records;
    }
  };

  try {
    repo.upsertThreads([unchangedThread]);

    const result = await collectThreads(source, repo, writer, {
      date,
      dryRun: false,
      force: false,
      debug: false,
      limit: 1
    });

    assert.deepEqual(result.threads.map((thread) => thread.threadId), ["new-local"]);
    assert.equal(result.remainingThreadCount, 0);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
