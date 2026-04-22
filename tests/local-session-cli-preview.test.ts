import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { executeCli } from "../src/host/cli.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

async function writeStableSessionFile(root: string, date: string, name: string, contents: string) {
  const dirPath = join(root, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
  await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
  const filePath = join(dirPath, name);
  await writeFile(filePath, contents, "utf8");
  const stableTime = new Date(Date.now() - 180_000);
  await utimes(filePath, stableTime, stableTime);
  return filePath;
}

async function withMockedNow<T>(iso: string, run: () => Promise<T>): Promise<T> {
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(value?: string | number | Date) {
      super(value ?? iso);
    }

    static override now(): number {
      return new RealDate(iso).valueOf();
    }
  }

  globalThis.Date = FakeDate as DateConstructor;
  try {
    return await run();
  } finally {
    globalThis.Date = RealDate;
  }
}

test("review remind does not initialize the local-session baseline on a fresh database", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-review-baseline-"));
  const dbPath = join(workspace, "cache", "test.db");
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string; params?: Record<string, unknown> };
      switch (payload.action) {
        case "deckNames":
          return new Response(JSON.stringify({ result: ["Codex Recall"], error: null }), { status: 200 });
        case "modelNames":
          return new Response(JSON.stringify({ result: ["Codex Recall Basic"], error: null }), { status: 200 });
        case "modelFieldNames":
          return new Response(JSON.stringify({ result: ["Question", "Answer", "Key Points", "Source Thread IDs", "First Learned At", "Canonical Key"], error: null }), { status: 200 });
        case "findCards":
          return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
        case "cardsInfo":
        case "notesInfo":
          return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
        default:
          throw new Error(`Unexpected Anki action: ${payload.action}`);
      }
    };
    await executeCli(
      ["review", "remind", "--date", "2026-04-09", "--db", dbPath],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("local-session dry-run reports partial refresh when limit leaves remaining stable sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dry-run-limit-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  try {
    for (const suffix of ["a", "b"]) {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-2026-04-08T09-00-0${suffix === "a" ? "0" : "1"}-019cecd5-ae16-7113-98d3-add9f999a47${suffix}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a47${suffix}` } }),
          line({ type: "event_msg", timestamp: `2026-04-08T09:00:0${suffix === "a" ? "0" : "1"}.000Z`, payload: { type: "user_message", message: `dry run ${suffix}` } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["run", "daily", "--date", date, "--dry-run", "--limit", "1", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.partial_refresh, true);
    assert.equal(result.remaining_thread_count, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today dry-run uses the same start-from-now cutoff as the real command", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-dry-run-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = new Date().toISOString().slice(0, 10);

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T00:00:00.000Z`, payload: { type: "user_message", message: "old same-day session should stay excluded in dry-run" } })
      ].join("")
    );

    const result = await executeCli(
      ["refresh", "today", "--dry-run", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    assert.equal(result.threads_collected, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("local-session dry-run uses the requested backfill date on a fresh database", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dry-run-backfill-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "dry-run backfill should include this thread" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--dry-run", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    assert.equal(result.threads_collected, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
