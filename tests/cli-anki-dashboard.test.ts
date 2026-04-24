import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { executeCli } from "../src/host/cli.js";
import { CliExecutionError } from "../src/host/errors.js";

function okResult(result: unknown): Response {
  return new Response(JSON.stringify({ result, error: null }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

function buildAnkiFetchStub(deckName = "Codex Recall") {
  const requestedOrdinal = Math.floor(Date.parse("2026-04-07T00:00:00Z") / 86_400_000);
  return async (_url: string | URL | Request, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
    switch (payload.action) {
      case "deckNames":
        return okResult([deckName]);
      case "modelNames":
        return okResult(["Codex Recall Basic"]);
      case "modelFieldNames":
        return okResult(["Question", "Answer", "Key Points", "Source Thread IDs", "First Learned At", "Canonical Key"]);
      case "findCards":
        return okResult([11]);
      case "cardsInfo":
        return okResult([{ cardId: 11, note: 501, deckName, due: requestedOrdinal - 1 }]);
      case "notesInfo":
        return okResult([
          {
            noteId: 501,
            cards: [11],
            fields: {
              Question: { value: "Why use SQLite?" },
              Answer: { value: "It keeps the MVP local-first." }
            },
            tags: ["sqlite", "storage"]
          }
        ]);
      case "addNote":
        return okResult(501);
      default:
        throw new Error(`Unexpected Anki action: ${payload.action}`);
    }
  };
}

test("review remind CLI uses Anki due data", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-remind-"));
  const dbPath = join(workspace, "test.db");

  try {
    globalThis.fetch = buildAnkiFetchStub() as typeof fetch;
    const result = await executeCli(
      ["review", "remind", "--date", "2026-04-07", "--db", dbPath],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    ) as { due_count: number; topics: string[]; open_in_anki_url: string };

    assert.equal(result.due_count, 1);
    assert.deepEqual(result.topics, ["sqlite", "storage"]);
    assert.match(result.open_in_anki_url, /Codex%20Recall/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("anki sync CLI persists note ids on local cards", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-anki-sync-"));
  const dbPath = join(workspace, "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_sync",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "It keeps the MVP local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_sync",
        sourceThreadIds: ["thread_sync"],
        firstLearnedAt: "2026-04-07",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-08",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-07");

    globalThis.fetch = buildAnkiFetchStub() as typeof fetch;
    const result = await executeCli(
      ["anki", "sync", "--date", "2026-04-07", "--db", dbPath],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    ) as { status: string; items: Array<{ card_id: string; note_id: string | null }> };

    assert.equal(result.status, "success");
    const syncedCardId = result.items[0]?.card_id;
    assert.ok(syncedCardId);
    assert.equal(repo.getCardById(syncedCardId)?.ankiNoteId, "501");
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today CLI writes a snapshot html file", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-dashboard-cli-"));
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveDailySummary({
      date: "2026-04-07",
      title: "Daily Learning Log - 2026-04-07",
      summary: "Today focused on storage and auth edges.",
      topics: ["sqlite", "oauth"],
      keyLearnings: ["SQLite keeps the MVP local-first."],
      problemsSolved: ["Review data shape"],
      weakPoints: ["OAuth callback details"],
      reviewSuggestions: ["Review OAuth state validation"],
      threadsCount: 2,
      generatedAt: "2026-04-07T00:00:00.000Z"
    });
    repo.saveCards([
      {
        cardId: "card_local",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "It keeps the MVP local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_local",
        sourceThreadIds: ["thread_local"],
        firstLearnedAt: "2026-04-07",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-08",
        difficulty: "good",
        status: "active"
      }
    ], false, "2026-04-07");
    repo.setLocalSessionBaseline({
      mode: "history_import",
      effectiveFrom: "2026-04-07",
      cutoffCreatedAt: null,
      setAt: "2026-04-07T00:00:00.000Z"
    });
    repo.setLocalSessionSetupAcknowledged(true);

    globalThis.fetch = buildAnkiFetchStub() as typeof fetch;
    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-07", "--db", dbPath, "--output-dir", outputDir, "--limit", "1"],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    ) as { snapshot_path: string; reminder: { due_count: number } };

    assert.equal(result.reminder.due_count, 1);
    assert.ok(existsSync(result.snapshot_path));
    const html = await readFile(result.snapshot_path, "utf8");
    assert.match(html, /Codex Recall Today/);
    assert.match(html, /Open in Anki/);
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("review remind handoff url respects the configured deck name", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-custom-deck-"));
  const dbPath = join(workspace, "test.db");

  try {
    globalThis.fetch = buildAnkiFetchStub("Custom Deck") as typeof fetch;
    const result = await executeCli(
      ["review", "remind", "--date", "2026-04-07", "--db", dbPath],
      { ...process.env, ANKI_CONNECT_ENABLED: "1", ANKI_DECK_NAME: "Custom Deck" }
    ) as { open_in_anki_url: string };

    assert.match(result.open_in_anki_url, /Custom%20Deck/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("review remind handoff url reflects the requested future date", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-future-remind-"));
  const dbPath = join(workspace, "test.db");

  try {
    globalThis.fetch = buildAnkiFetchStub() as typeof fetch;
    const requestedDate = "2026-04-09";
    const today = new Date().toISOString().slice(0, 10);
    const offset = Math.floor((Date.parse(`${requestedDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const result = await executeCli(
      ["review", "remind", "--date", requestedDate, "--db", dbPath],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    ) as { open_in_anki_url: string };

    if (offset > 0) {
      assert.match(result.open_in_anki_url, new RegExp(`prop%3Adue%3C%3D${offset}`));
    } else {
      assert.match(result.open_in_anki_url, /is%3Adue/);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today degrades gracefully when Anki is unavailable", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-dashboard-degraded-"));
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveDailySummary({
      date: "2026-04-07",
      title: "Daily Learning Log - 2026-04-07",
      summary: "Today focused on storage and auth edges.",
      topics: ["sqlite", "oauth"],
      keyLearnings: ["SQLite keeps the MVP local-first."],
      problemsSolved: ["Review data shape"],
      weakPoints: ["OAuth callback details"],
      reviewSuggestions: ["Review OAuth state validation"],
      threadsCount: 2,
      generatedAt: "2026-04-07T00:00:00.000Z"
    });
    repo.setLocalSessionBaseline({
      mode: "history_import",
      effectiveFrom: "2026-04-07",
      cutoffCreatedAt: null,
      setAt: "2026-04-07T00:00:00.000Z"
    });
    repo.setLocalSessionSetupAcknowledged(true);

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-07", "--db", dbPath, "--output-dir", outputDir],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { reminder: { error: string | null }; snapshot_path: string };

    assert.match(String(result.reminder.error ?? ""), /not configured/i);
    const html = await readFile(result.snapshot_path, "utf8");
    assert.match(html, /temporarily unavailable/i);
    assert.match(html, /Daily Learning Log - 2026-04-07/);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("anki sync CLI rejects when Anki validation fails", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-anki-fail-"));
  const dbPath = join(workspace, "test.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([
      {
        cardId: "card_sync",
        canonicalKey: "why use sqlite",
        question: "Why use SQLite?",
        answer: "It keeps the MVP local-first.",
        keyPoints: ["Local state"],
        tags: ["sqlite"],
        sourceThreadId: "thread_sync",
        sourceThreadIds: ["thread_sync"],
        firstLearnedAt: "2026-04-07",
        reviewStage: 0,
        lastReviewedAt: null,
        nextReviewAt: "2026-04-08",
        difficulty: "good",
        status: "active"
      }
    ], true, "2026-04-07");

    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return okResult([]);
      }
      return okResult([]);
    };

    await assert.rejects(
      () => executeCli(["anki", "sync", "--date", "2026-04-07", "--db", dbPath], { ...process.env, ANKI_CONNECT_ENABLED: "1" }),
      (error) => error instanceof CliExecutionError && /anki sync failed/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily CLI rejects when the default Anki sync step fails", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-daily-fail-"));
  const dbPath = join(workspace, "test.db");
  const fixturePath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");

  try {
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return okResult([]);
      }
      return okResult([]);
    };

    await assert.rejects(
      () => executeCli(["run", "daily", "--date", "2026-04-03", "--db", dbPath, "--input", fixturePath], { ...process.env, ANKI_CONNECT_ENABLED: "1" }),
      (error) => error instanceof CliExecutionError && /run daily failed/i.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});
