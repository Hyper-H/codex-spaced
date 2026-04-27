import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  acknowledgeDashboardStartFromNow,
  executeCli,
  importDashboardHistorySelection,
  refreshDashboardTodaySelection
} from "../src/host/cli.js";
import { generateCards } from "../src/core/cards.js";
import { extractLearning } from "../src/core/extractor.js";
import { scheduleNextReview } from "../src/core/scheduler.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { normalizeSessionThread } from "../src/adapters/codex-local-source/session-normalizer.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";
import { createRuntime, defaultPaths } from "../src/host/runtime.js";
import { persistLocalSessionBaseline, previewLocalSessionDay, updateHistoryImportBaselineForDates } from "../src/host/local-session.js";
import { renderTodayDashboardPage } from "../src/ui/today/render.js";

type RuntimeHandle = ReturnType<typeof createRuntime>;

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

function localWallClockIso(date: string, hour: number, minute = 0, second = 0): string {
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1, hour, minute, second).toISOString();
}

async function withMockedNow<T>(iso: string, run: () => Promise<T>): Promise<T> {
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(value?: string | number | Date, month?: number, date?: number, hours?: number, minutes?: number, seconds?: number, ms?: number) {
      if (arguments.length === 0) {
        super(iso);
      } else if (arguments.length === 1) {
        super(value ?? iso);
      } else {
        super(value as number, month ?? 0, date ?? 1, hours ?? 0, minutes ?? 0, seconds ?? 0, ms ?? 0);
      }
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

test("SqliteRepository persists local session baseline and import state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-state-"));
  const dbPath = join(workspace, "state.db");
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: "2026-04-09",
      cutoffCreatedAt: "2026-04-09T00:00:00.000Z",
      setAt: "2026-04-09T00:00:00.000Z"
    });
    repo.saveLocalSessionImportStates([
      {
        sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
        threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
        rootKind: "sessions",
        sessionPath: "C:\\Users\\user\\.codex\\sessions\\2026\\04\\09\\rollout-2026-04-09T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
        date: "2026-04-09",
        fileSize: 128,
        fileMtimeMs: 123456,
        contentHash: "abc123",
        firstSeenAt: "2026-04-09T00:00:00.000Z",
        lastSeenAt: "2026-04-09T00:00:00.000Z",
        importedAt: "2026-04-09T00:00:00.000Z"
      }
    ]);

    assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, "2026-04-09");
    assert.equal(repo.getLocalSessionImportState("019cecd5-ae16-7113-98d3-add9f999a47a")?.contentHash, "abc123");
    assert.equal(repo.listLocalSessionImportStatesByDate("2026-04-09").length, 1);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history dry-run previews local session estimates without JSON input", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-preview-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "Why use SQLite here?" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "It keeps the system local-first." }] } })
      ].join("")
    );

    const result = await executeCli(
      ["import", "history", "--from", date, "--to", date, "--dry-run", "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { total_days: number; total_threads: number; total_estimated_cards: number; days: Array<{ date: string }> };

    assert.equal(result.total_days, 1);
    assert.equal(result.total_threads, 1);
    assert.ok(result.total_estimated_cards >= 0);
    assert.equal(result.days[0]?.date, date);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history dry-run does not write artifacts into the real output directory", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-preview-artifacts-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "artifact preview should stay isolated" } })
      ].join("")
    );

    await executeCli(
      ["import", "history", "--from", date, "--to", date, "--dry-run", "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    );

    assert.equal(existsSync(join(outputDir, "raw")), false);
    assert.equal(existsSync(join(outputDir, "extracted")), false);
    assert.equal(existsSync(join(outputDir, "cards")), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("custom sessions-root override does not pull in the default archived session root", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-custom-root-"));
  const customCodexRoot = join(workspace, "custom-codex");
  const sessionsRoot = join(customCodexRoot, "sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2099-12-31";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "custom root only" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    assert.equal(result.threads_collected, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history dry-run reflects cross-day card dedupe in aggregate estimates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-dedupe-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");

  try {
    for (const date of ["2026-04-07", "2026-04-08"]) {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47${date.endsWith("7") ? "a" : "b"}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a47${date.endsWith("7") ? "a" : "b"}` } }),
          line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: "I am building a local-first CLI. Should I keep state in JSON files or use SQLite?" } }),
          line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Use SQLite as the system of record and keep JSON for fixtures or exports only.\nLearned:\n- SQLite simplifies idempotent writes, dedupe, and queryable state for repeatable automation.\n- JSON exports are useful for fixtures and debugging, but become brittle as workflow state grows.\nReview:\nQ: Why is SQLite a better system of record than plain JSON for this workflow?\nA: SQLite makes dedupe, retries, scheduling queries, and incremental processing much easier to manage safely.\nTags: sqlite, cli, architecture" }] } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["import", "history", "--from", "2026-04-07", "--to", "2026-04-08", "--dry-run", "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { total_estimated_cards: number };

    assert.equal(result.total_estimated_cards, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history dry-run reuses the live repository state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-preview-live-repo-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "already imported history session" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Keep dry-run history previews incremental.\nLearned:\n- Previously imported days should not report duplicate work.\nReview:\nQ: What should a history dry-run report for an unchanged imported day?\nA: Zero incremental work.\nTags: preview, local-session" }] } })
      ].join("")
    );

    await executeCli(
      ["import", "history", "--from", date, "--to", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const result = await executeCli(
      ["import", "history", "--from", date, "--to", date, "--dry-run", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { total_threads: number; total_estimated_learning_points: number; total_estimated_cards: number };

    assert.equal(result.total_threads, 0);
    assert.equal(result.total_estimated_learning_points, 0);
    assert.equal(result.total_estimated_cards, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history dry-run sees uncheckpointed WAL state from the live database", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-preview-wal-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const sessionId = "019cecd5-ae16-7113-98d3-add9f999a47a";
  const sessionPath = await writeStableSessionFile(
    sessionsRoot,
    date,
    "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
    [
      line({ type: "session_meta", payload: { id: sessionId } }),
      line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "preview should see WAL-backed import state" } })
    ].join("")
  );
  const liveDb = openDatabase(dbPath);
  const repo = new SqliteRepository(liveDb);

  try {
    repo.upsertThreads([{
      threadId: sessionId,
      title: "preview should see WAL-backed import state",
      createdAt: "2026-04-08T09:00:00.000Z",
      date,
      source: "codex-local-session",
      messages: [{ role: "user", content: "preview should see WAL-backed import state" }]
    }]);
    repo.saveLocalSessionImportStates([{
      sessionId,
      threadId: sessionId,
      rootKind: "sessions",
      sessionPath,
      date,
      fileSize: 1,
      fileMtimeMs: 1,
      contentHash: "preview-wal",
      firstSeenAt: "2026-04-08T09:00:00.000Z",
      lastSeenAt: "2026-04-08T09:00:00.000Z",
      importedAt: "2026-04-08T09:00:00.000Z"
    }]);

    const result = await executeCli(
      ["import", "history", "--from", date, "--to", date, "--dry-run", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { total_threads: number };

    assert.equal(result.total_threads, 0);
  } finally {
    liveDb.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today renders onboarding when local-session baseline is not initialized", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "How do I wire onboarding?" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Start with a baseline and preview." }] } })
      ].join("")
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as {
      onboarding: {
        mode: string;
        history_days: Array<unknown>;
        history_import_command: string;
        refresh_today_command: string;
        dashboard_serve_command: string;
      } | null;
      snapshot_path: string;
    };

    assert.equal(result.onboarding?.mode, "local_session_onboarding");
    assert.equal(result.onboarding?.history_days.length, 1);
    assert.match(result.onboarding?.history_import_command ?? "", /import history --from YYYY-MM-DD --to YYYY-MM-DD --dry-run/);
    assert.match(result.onboarding?.refresh_today_command ?? "", /refresh today/);
    assert.match(result.onboarding?.dashboard_serve_command ?? "", /dashboard today --date .* --serve/);
    assert.equal(existsSync(result.snapshot_path), true);
    const html = await readFile(result.snapshot_path, "utf8");
    assert.match(html, /Codex Recall Setup/);
    assert.match(html, /Import local Codex sessions/i);
    assert.match(html, /import history --from YYYY-MM-DD --to YYYY-MM-DD --dry-run/);
    assert.match(html, /refresh today/);
    assert.match(html, /dashboard today --date .* --serve/);
    assert.doesNotMatch(html, /import local --date/);
    assert.doesNotMatch(html, /action="\/actions\//);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard snapshot onboarding commands preserve custom paths", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-custom-paths-"));
  const sessionsRoot = join(workspace, "custom", "sessions");
  const archivedRoot = join(workspace, "custom", "archived_sessions");
  const dbPath = join(workspace, "custom", "db.sqlite");
  const outputDir = join(workspace, "custom-out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "custom path snapshot" } })
      ].join("")
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { snapshot_path: string };

    const html = await readFile(result.snapshot_path, "utf8");
    assert.match(html, /--db/);
    assert.match(html, /--sessions-root/);
    assert.match(html, /--archived-sessions-root/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today keeps onboarding visible when only a baseline exists", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-baseline-only-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: date,
      cutoffCreatedAt: `${date}T12:00:00.000Z`,
      setAt: `${date}T12:00:00.000Z`
    });
    db.close();

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null };

    assert.equal(result.onboarding?.mode, "local_session_onboarding");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today hides onboarding after start-from-now has been acknowledged", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-acknowledged-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: date,
      cutoffCreatedAt: `${date}T12:00:00.000Z`,
      setAt: `${date}T12:00:00.000Z`
    });
    repo.setLocalSessionSetupAcknowledged(true);
    db.close();

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null };

    assert.equal(result.onboarding, null);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard start-from-now resets an existing same-day cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-reset-cutoff-"));
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const originalCutoff = `${date}T08:30:00.000Z`;
  const newCutoff = `${date}T14:00:00.000Z`;
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: date,
      cutoffCreatedAt: originalCutoff,
      setAt: originalCutoff
    });

    await withMockedNow(newCutoff, async () => {
      acknowledgeDashboardStartFromNow(repo, date);
      return Promise.resolve();
    });

    assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, newCutoff);
    assert.equal(repo.getLocalSessionSetupAcknowledged(), true);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard history import acknowledges onboarding after a successful import", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dashboard-history-acknowledged-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "history import should finish onboarding" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Imported history should count as completed setup.\nLearned:\n- Successful history imports should dismiss onboarding.\nReview:\nQ: What should happen after dashboard history import succeeds?\nA: Setup should be acknowledged and the normal Today dashboard should load.\nTags: onboarding, history" }] } })
      ].join("")
    );

    await importDashboardHistorySelection(
      defaultPaths(date, {
        db: dbPath,
        "output-dir": outputDir,
        "sessions-root": sessionsRoot,
        "archived-sessions-root": archivedRoot
      }),
      { ...process.env, ANKI_CONNECT_DISABLED: "1" },
      [date]
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), true);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(repo.listThreadsByDate(date).length, 1);
    } finally {
      db.close();
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null };

    assert.equal(result.onboarding, null);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard history import persists completed dates without acknowledging when another selected day is partial", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dashboard-history-partial-ack-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const partialDate = "2026-04-07";
  const completedDate = "2026-04-08";

  try {
    const partialDirPath = join(sessionsRoot, partialDate.slice(0, 4), partialDate.slice(5, 7), partialDate.slice(8, 10));
    await import("node:fs/promises").then(({ mkdir }) => mkdir(partialDirPath, { recursive: true }));
    await writeFile(
      join(partialDirPath, "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999partial.jsonl"),
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999partial" } }),
        line({ type: "event_msg", timestamp: "2026-04-07T09:00:00.000Z", payload: { type: "user_message", message: "partial dashboard import" } })
      ].join(""),
      "utf8"
    );
    await writeStableSessionFile(
      sessionsRoot,
      completedDate,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999done.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999done" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "completed dashboard import" } })
      ].join("")
    );

    await importDashboardHistorySelection(
      defaultPaths(partialDate, {
        db: dbPath,
        "output-dir": outputDir,
        "sessions-root": sessionsRoot,
        "archived-sessions-root": archivedRoot
      }),
      { ...process.env, ANKI_CONNECT_DISABLED: "1" },
      [partialDate, completedDate]
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), false);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, completedDate);
      assert.equal(repo.listThreadsByDate(completedDate).length, 1);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today hides onboarding after a successful CLI run daily import", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dashboard-run-daily-acknowledged-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-15-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:15:00.000Z", payload: { type: "user_message", message: "CLI run daily should finish setup" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: A successful CLI import should suppress onboarding on the dashboard.\nLearned:\n- CLI-first setup needs the same completion marker as the interactive dashboard.\nReview:\nQ: What should dashboard today do after a successful CLI run daily import?\nA: Show the real dashboard instead of the onboarding flow.\nTags: onboarding, cli" }] } })
      ].join("")
    );

    await executeCli(
      ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), true);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(repo.listThreadsByDate(date).length, 1);
    } finally {
      db.close();
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null };

    assert.equal(result.onboarding, null);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today preserves legacy learning data view without a local-session baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-migration-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveDailySummary({
      date,
      title: `Daily Learning Log - ${date}`,
      summary: "Legacy JSON-based learning data exists.",
      topics: ["migration"],
      keyLearnings: ["Need to choose a local-session baseline."],
      problemsSolved: [],
      weakPoints: [],
      reviewSuggestions: [],
      threadsCount: 1,
      generatedAt: `${date}T00:00:00.000Z`
    });
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "How should migration onboarding work?" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Keep the existing learning dashboard visible after upgrade." }] } })
      ].join("")
    );
    for (const historyDate of ["2026-04-07", "2026-04-06", "2026-04-05", "2026-04-04", "2026-04-03", "2026-04-02", "2026-04-01"]) {
      const suffix = historyDate.slice(-2);
      await writeStableSessionFile(
        sessionsRoot,
        historyDate,
        `rollout-${historyDate}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a4${suffix}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a4${suffix}` } }),
          line({ type: "event_msg", timestamp: `${historyDate}T09:00:00.000Z`, payload: { type: "user_message", message: `History import candidate ${historyDate}` } }),
          line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Older history remains selectable from the side panel." }] } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null; summary: { title: string } | null; snapshot_path: string };

    assert.equal(result.onboarding?.mode, "local_session_onboarding");
    assert.equal(result.summary?.title, `Daily Learning Log - ${date}`);
    const html = await readFile(result.snapshot_path, "utf8");
    assert.match(html, /Codex Recall Today/);
    assert.match(html, /Local Session Setup/);
    assert.match(html, /Daily Learning Log - 2026-04-08/);
    const interactiveHtml = renderTodayDashboardPage({
      date,
      summary: {
        date,
        title: `Daily Learning Log - ${date}`,
        summary: "Legacy JSON-based learning data exists.",
        topics: ["migration"],
        keyLearnings: ["Need to choose a local-session baseline."],
        problemsSolved: [],
        weakPoints: [],
        reviewSuggestions: [],
        threadsCount: 1,
        generatedAt: `${date}T00:00:00.000Z`
      },
      newCards: [],
      reminder: {
        date,
        dueCount: 0,
        topics: [],
        dueCards: [],
        openInAnkiUrl: "anki://x-callback-url/browse",
        generatedAt: `${date}T00:00:00.000Z`
      },
      onboarding: {
        mode: "local_session_onboarding",
        baseline: null,
        sessionsDetected: true,
        archivedSessionsDetected: false,
        ankiAvailable: false,
        historyDays: [date, "2026-04-07", "2026-04-06", "2026-04-05", "2026-04-04", "2026-04-03", "2026-04-02", "2026-04-01"]
          .map((historyDate) => ({
            date: historyDate,
            threadCount: 1,
            estimatedLearningPoints: 1,
            estimatedCards: 1
          })),
        selectedDates: [],
        preview: null,
        startFromNowDate: date,
        historyImportCommand: "npm run cli -- import history",
        refreshTodayCommand: "npm run cli -- refresh today",
        dashboardServeCommand: "npm run cli -- dashboard today --serve"
      },
      generatedAt: `${date}T00:00:00.000Z`
    });
    assert.match(interactiveHtml, /value="2026-04-01"/);
    assert.match(interactiveHtml, /formaction="\/actions\/import-history" formmethod="POST"/);
    assert.doesNotMatch(interactiveHtml, /<input type="hidden" name="selected"/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding keeps due reviews visible when no summary exists", () => {
  const date = "2026-04-08";
  const html = renderTodayDashboardPage({
    date,
    summary: null,
    newCards: [],
    reminder: {
      date,
      dueCount: 1,
      topics: ["migration"],
      dueCards: [{
        noteId: "note-1",
        cardId: "card-1",
        deckName: "Codex Recall",
        due: 1,
        question: "What is due today?",
        answer: "A review card remains actionable.",
        tags: ["codex"]
      }],
      openInAnkiUrl: "anki://x-callback-url/browse",
      generatedAt: `${date}T00:00:00.000Z`
    },
    onboarding: {
      mode: "local_session_onboarding",
      baseline: null,
      sessionsDetected: true,
      archivedSessionsDetected: false,
      ankiAvailable: true,
      historyDays: [],
      selectedDates: [],
      preview: null,
      startFromNowDate: date,
      historyImportCommand: "npm run cli -- import history",
      refreshTodayCommand: "npm run cli -- refresh today",
      dashboardServeCommand: "npm run cli -- dashboard today --serve"
    },
    generatedAt: `${date}T00:00:00.000Z`
  });

  assert.match(html, /Codex Recall Today/);
  assert.match(html, /Local Session Setup/);
  assert.match(html, /Due Reviews/);
  assert.match(html, /What is due today\?/);
});

test("run daily preserves legacy imported threads without initializing the first local-session cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-run-daily-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: "2026-04-08T09:00:00.000Z",
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      const result = await executeCli(
        ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { threads_collected: number };

      const reopenedDb = openDatabase(dbPath);
      try {
        const reopenedRepo = new SqliteRepository(reopenedDb);
        assert.equal(result.threads_collected, 0);
        assert.equal(reopenedRepo.listThreadsByDate(date).length, 1);
        assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
      } finally {
        reopenedDb.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collect preserves legacy imported threads without initializing the first local-session cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-collect-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: "2026-04-08T09:00:00.000Z",
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      const result = await executeCli(
        ["collect", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as Array<{ thread_id: string }>;

      const reopenedDb = openDatabase(dbPath);
      try {
        const reopenedRepo = new SqliteRepository(reopenedDb);
        assert.equal(result.length, 0);
        assert.equal(reopenedRepo.listThreadsByDate(date).length, 1);
        assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
      } finally {
        reopenedDb.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily still ingests new local sessions on upgraded databases without a baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-new-day-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const legacyDate = "2026-04-07";
  const newDate = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: "2026-04-07T09:00:00.000Z",
      date: legacyDate,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      newDate,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "new local session after upgrade" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", newDate, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(result.threads_collected, 1);
      assert.equal(reopenedRepo.listThreadsByDate(newDate).length, 1);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily with a limit still processes actionable local sessions on upgraded databases", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-limit-batch-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: "2026-04-08T08:00:00.000Z",
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T13-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T13:00:00.000Z", payload: { type: "user_message", message: "actionable local session should fill the batch" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean };

    assert.equal(result.threads_collected, 1);
    assert.equal(result.partial_refresh, false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("legacy backfills do not persist the first local-session baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-legacy-backfill-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const backfillDate = "2026-04-08";
  const enableDate = "2026-04-10";

  try {
    await withMockedNow(`${enableDate}T12:00:00.000Z`, async () => {
      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        repo.upsertThreads([{
          threadId: "legacy-thread",
          title: "Legacy imported thread",
          createdAt: `${backfillDate}T08:00:00.000Z`,
          date: backfillDate,
          source: "codex-export",
          messages: [{ role: "user", content: "legacy JSON import" }]
        }]);
      } finally {
        db.close();
      }

      await executeCli(
        ["run", "daily", "--date", backfillDate, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      );

      const reopenedDb = openDatabase(dbPath);
      try {
        const reopenedRepo = new SqliteRepository(reopenedDb);
        assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
      } finally {
        reopenedDb.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("future-dated first runs clamp the initial local-session baseline to today", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-future-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const today = "2026-04-10";
  const futureDate = "2026-04-11";

  try {
    await withMockedNow(`${today}T12:00:00.000Z`, async () => {
      await writeStableSessionFile(
        sessionsRoot,
        futureDate,
        "rollout-2026-04-11T09-00-00-019cecd5-ae16-7113-98d3-add9f999future.jsonl",
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999future" } }),
          line({ type: "event_msg", timestamp: "2026-04-11T09:00:00.000Z", payload: { type: "user_message", message: "future local session should clamp baseline" } })
        ].join("")
      );

      await executeCli(
        ["collect", "--date", futureDate, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      );

      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, today);
      } finally {
        db.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("future-dated import local clamps the history baseline to today", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-future-history-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const today = "2026-04-10";
  const futureDate = "2026-04-11";

  try {
    await withMockedNow(`${today}T12:00:00.000Z`, async () => {
      await writeStableSessionFile(
        sessionsRoot,
        futureDate,
        "rollout-2026-04-11T09-00-00-019cecd5-ae16-7113-98d3-add9f999future.jsonl",
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999future" } }),
          line({ type: "event_msg", timestamp: "2026-04-11T09:00:00.000Z", payload: { type: "user_message", message: "future import should clamp history baseline" } })
        ].join("")
      );

      await executeCli(
        ["import", "local", "--date", futureDate, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      );

      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, today);
      } finally {
        db.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("future-dated history date updates clamp the baseline to today", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-future-history-dates-baseline-"));
  const dbPath = join(workspace, "cache", "test.db");
  const today = "2026-04-10";

  try {
    await withMockedNow(`${today}T12:00:00.000Z`, async () => {
      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        const baseline = updateHistoryImportBaselineForDates(repo, ["2026-04-11"]);
        assert.equal(baseline?.effectiveFrom, today);
        assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, today);
      } finally {
        db.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding detects live sessions without offering unstable days", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-unstable-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
    const filePath = join(dirPath, "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl");
    await writeFile(
      filePath,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "unstable session" } })
      ].join(""),
      "utf8"
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<unknown>; sessions_detected: boolean } | null };

    assert.equal(result.onboarding?.sessions_detected, true);
    assert.equal(result.onboarding?.history_days.length, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local marks unstable unseen sessions as a partial refresh", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-unstable-unseen-partial-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
    await writeFile(
      join(dirPath, "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl"),
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "unstable unseen session" } })
      ].join(""),
      "utf8"
    );

    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.partial_refresh, true);
    assert.equal(result.remaining_thread_count, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today keeps onboarding available after a partial local import", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-partial-import-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    for (const suffix of ["a", "b"]) {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-2026-04-08T09-00-0${suffix === "a" ? "0" : "1"}-019cecd5-ae16-7113-98d3-add9f999a47${suffix}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a47${suffix}` } }),
          line({ type: "event_msg", timestamp: `2026-04-08T09:00:0${suffix === "a" ? "0" : "1"}.000Z`, payload: { type: "user_message", message: `session ${suffix}` } })
        ].join("")
      );
    }

    await executeCli(
      ["import", "local", "--date", date, "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { mode: string } | null };

    assert.equal(result.onboarding?.mode, "local_session_onboarding");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding day estimates reuse live repo state after a partial import", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-partial-estimate-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    for (const suffix of ["a", "b"]) {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-2026-04-08T09-00-0${suffix === "a" ? "0" : "1"}-019cecd5-ae16-7113-98d3-add9f999a47${suffix}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a47${suffix}` } }),
          line({ type: "event_msg", timestamp: `2026-04-08T09:00:0${suffix === "a" ? "0" : "1"}.000Z`, payload: { type: "user_message", message: `session ${suffix}` } })
        ].join("")
      );
    }

    await executeCli(
      ["import", "local", "--date", date, "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ date: string; thread_count: number }> } | null };

    assert.equal(result.onboarding?.history_days.length, 1);
    assert.equal(result.onboarding?.history_days[0]?.date, date);
    assert.equal(result.onboarding?.history_days[0]?.thread_count, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding day estimates count persisted touched cards", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-persisted-cards-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999persist.jsonl";
  const events = [
    { type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999persist" } },
    { type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "Why use SQLite here?" } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{
          type: "output_text",
          text: "Resolution: Use SQLite as the system of record and keep JSON for fixtures or exports only.\nLearned:\n- SQLite simplifies idempotent writes, dedupe, and queryable state for repeatable automation.\nReview:\nQ: Why is SQLite a better system of record than plain JSON for this workflow?\nA: SQLite makes dedupe, retries, scheduling queries, and incremental processing much easier to manage safely.\nTags: sqlite, cli, architecture"
        }]
      }
    }
  ];

  try {
    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      fileName,
      events.map((event) => line(event)).join("")
    );
    const sessionStats = await import("node:fs/promises").then(({ stat }) => stat(sessionPath));

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      const thread = normalizeSessionThread(fileName, date, events);
      assert.ok(thread);
      const [existingCard] = generateCards([extractLearning(thread)]);
      assert.ok(existingCard);
      repo.saveCards([{
        ...existingCard,
        firstLearnedAt: "2026-04-07",
        nextReviewAt: scheduleNextReview("2026-04-07", 0)
      }], true, "2026-04-07");
      repo.saveLocalSessionImportStates([{
        sessionId: "019cecd5-ae16-7113-98d3-add9f999persist",
        threadId: "019cecd5-ae16-7113-98d3-add9f999persist",
        rootKind: "sessions",
        sessionPath,
        date,
        fileSize: sessionStats.size,
        fileMtimeMs: sessionStats.mtimeMs,
        contentHash: "persisted-preview-state",
        firstSeenAt: "2026-04-07T00:00:00.000Z",
        lastSeenAt: "2026-04-07T00:00:00.000Z",
        importedAt: "2026-04-07T00:00:00.000Z"
      }]);
    } finally {
      db.close();
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-09", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ date: string; estimated_cards: number }> } | null };

    assert.equal(result.onboarding?.history_days.length, 1);
    assert.equal(result.onboarding?.history_days[0]?.date, date);
    assert.equal(result.onboarding?.history_days[0]?.estimated_cards, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding day estimates use preview card counts", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-preview-estimate-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999zeroc.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999zeroc" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "thanks" } })
      ].join("")
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ thread_count: number; estimated_cards: number }> } | null };

    assert.equal(result.onboarding?.history_days[0]?.thread_count, 1);
    assert.equal(result.onboarding?.history_days[0]?.estimated_cards, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding estimates learned points and cards for partial stable days", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-partial-preview-cards-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999card.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999card" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "Why estimate from preview extractions?" } }),
        line({
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{
              type: "output_text",
              text: "Resolution: Estimate onboarding rows from stable preview extractions even when another local session is still being written.\nLearned:\n- Stable extracted sessions should still contribute learned point estimates during a partial day.\n- Card estimates should use generated review cards from the stable preview extraction.\nReview:\nQ: Why should partial onboarding estimates use stable preview extractions?\nA: Because unstable placeholders should defer only their own import, not hide cards from sessions already safe to parse.\nTags: onboarding, partial"
            }]
          }
        })
      ].join("")
    );
    const unstablePath = await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-01-019cecd5-ae16-7113-98d3-add9f999wait.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999wait" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:01.000Z", payload: { type: "user_message", message: "still writing" } })
      ].join("")
    );
    await utimes(unstablePath, new Date(), new Date());

    const result = await executeCli(
      ["dashboard", "today", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ thread_count: number; estimated_learning_points: number; estimated_cards: number }> } | null };

    assert.equal(result.onboarding?.history_days[0]?.thread_count, 1);
    assert.equal(result.onboarding?.history_days[0]?.estimated_learning_points, 2);
    assert.equal(result.onboarding?.history_days[0]?.estimated_cards, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding skips corrupted history days instead of failing the page", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-corrupt-day-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");

  try {
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-08",
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "good history day" } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-07",
      "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      "{ bad json }\n"
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-09", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ date: string }> } | null };

    assert.equal(result.onboarding?.history_days.length, 1);
    assert.equal(result.onboarding?.history_days[0]?.date, "2026-04-08");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard today caps onboarding history to the recent window", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-window-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const start = new Date("2026-03-01T00:00:00.000Z");

  try {
    for (let index = 0; index < 35; index += 1) {
      const current = new Date(start);
      current.setUTCDate(current.getUTCDate() + index);
      const date = current.toISOString().slice(0, 10);
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a4${index.toString().padStart(2, "0")}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a4${index.toString().padStart(2, "0")}` } }),
          line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: `history day ${index}` } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-09", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ date: string }> } | null };

    assert.equal(result.onboarding?.history_days.length, 30);
    assert.equal(result.onboarding?.history_days[0]?.date, "2026-04-04");
    assert.equal(result.onboarding?.history_days.at(-1)?.date, "2026-03-06");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding fills its history window with valid importable days", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-window-valid-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const start = new Date("2026-03-01T00:00:00.000Z");

  try {
    for (let index = 0; index < 35; index += 1) {
      const current = new Date(start);
      current.setUTCDate(current.getUTCDate() + index);
      const date = current.toISOString().slice(0, 10);
      if (index < 5) {
        await writeStableSessionFile(
          sessionsRoot,
          date,
          `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999bad${index}.jsonl`,
          "{ bad json }\n"
        );
        continue;
      }
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999ok${index}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999ok${index}` } }),
          line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: `history day ${index}` } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-09", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { history_days: Array<{ date: string }> } | null };

    assert.equal(result.onboarding?.history_days.length, 30);
    assert.equal(result.onboarding?.history_days[0]?.date, "2026-04-04");
    assert.equal(result.onboarding?.history_days.at(-1)?.date, "2026-03-06");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard onboarding ignores unreadable selected preview dates", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-onboarding-selected-preview-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");

  try {
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-08",
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "good day" } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-07",
      "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      "{ bad json }\n"
    );

    const result = await executeCli(
      ["dashboard", "today", "--date", "2026-04-09", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { onboarding: { selected_dates: string[]; preview: { total_days: number } | null; history_days: Array<{ date: string }> } | null };

    assert.deepEqual(result.onboarding?.selected_dates ?? [], []);
    assert.equal(result.onboarding?.preview, null);
    assert.equal(result.onboarding?.history_days.length, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today respects the stored same-day start-from-now cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const today = new Date().toISOString().slice(0, 10);
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: today,
      cutoffCreatedAt: `${today}T12:00:00.000Z`,
      setAt: `${today}T12:00:00.000Z`
    });
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      today,
      `rollout-${today}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${today}T09:00:00.000Z`, payload: { type: "user_message", message: "old same-day session" } })
      ].join("")
    );

    const result = await executeCli(
      ["refresh", "today", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    assert.equal(result.threads_collected, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today does not initialize the first local-session cutoff on migrated databases without local sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-refresh-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = new Date().toISOString().slice(0, 10);
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: `${date}T08:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    const result = await executeCli(
      ["refresh", "today", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(result.threads_collected, 1);
      assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
      assert.equal(reopenedRepo.getLocalSessionSetupAcknowledged(), false);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard start-from-now sets a fresh cutoff after a migrated same-day run without local sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-migration-same-day-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";

  try {
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      repo.upsertThreads([{
        threadId: "legacy-thread",
        title: "Legacy imported thread",
        createdAt: `${date}T08:00:00.000Z`,
        date,
        source: "codex-export",
        messages: [{ role: "user", content: "legacy JSON import" }]
      }]);
    } finally {
      db.close();
    }

    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      await executeCli(
        ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      );
    });

    await withMockedNow(`${date}T14:00:00.000Z`, async () => {
      const reopenedDb = openDatabase(dbPath);
      try {
        const reopenedRepo = new SqliteRepository(reopenedDb);
        assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
        acknowledgeDashboardStartFromNow(reopenedRepo, date);
        assert.equal(reopenedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, `${date}T14:00:00.000Z`);
      } finally {
        reopenedDb.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today with a legacy-first limited batch skips later malformed local sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-legacy-first-limit-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-09";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: `${date}T08:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T13-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      "{ bad json }\n"
    );

    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      const result = await executeCli(
        ["refresh", "today", "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

      assert.equal(result.threads_collected, 1);
      assert.equal(result.partial_refresh, false);
      assert.equal(result.remaining_thread_count, 0);
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today with a legacy-first limited batch still imports later local sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-legacy-first-local-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-09";
  const localThreadId = "019cecd5-ae16-7113-98d3-add9f999later";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: `${date}T08:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    const result = await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T13-00-00-${localThreadId}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: localThreadId } }),
          line({ type: "event_msg", timestamp: `${date}T13:00:00.000Z`, payload: { type: "user_message", message: "later local session should still be parsed" } })
        ].join("")
      );

      return executeCli(
        ["refresh", "today", "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      );
    }) as { threads_collected: number };

    assert.equal(result.threads_collected, 1);

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.ok(reopenedRepo.listThreadsByDate(date).some((thread) => thread.threadId === localThreadId));
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today force-refresh prefers the local copy when legacy and local rows share a thread id", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-dedupe-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-09";
  const threadId = "019cecd5-ae16-7113-98d3-add9f999dedupe";

  try {
    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        repo.upsertThreads([{
          threadId,
          title: "Legacy migrated copy",
          createdAt: `${date}T08:00:00.000Z`,
          date,
          source: "codex-export",
          messages: [{ role: "user", content: "legacy migrated copy" }]
        }]);
      } finally {
        db.close();
      }

      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T13-00-00-${threadId}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: threadId } }),
          line({ type: "event_msg", timestamp: `${date}T13:00:00.000Z`, payload: { type: "user_message", message: "local session should win" } })
        ].join("")
      );

      const result = await executeCli(
        ["refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { threads_collected: number; extractions_generated: number };

      assert.equal(result.threads_collected, 1);
      assert.equal(result.extractions_generated, 1);

      const reopenedDb = openDatabase(dbPath);
      try {
        const reopenedRepo = new SqliteRepository(reopenedDb);
        const threads = reopenedRepo.listThreadsByDate(date);
        assert.equal(threads.length, 1);
        assert.equal(threads[0]?.threadId, threadId);
        assert.equal(threads[0]?.source, "codex-local-session");
      } finally {
        reopenedDb.close();
      }
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today keeps a same-id local placeholder when the migrated copy is deferred", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-placeholder-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-09";
  const threadId = "019cecd5-ae16-7113-98d3-add9f999placeholder";

  try {
    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        repo.upsertThreads([{
          threadId,
          title: "Legacy migrated copy",
          createdAt: `${date}T08:00:00.000Z`,
          date,
          source: "codex-export",
          messages: [{ role: "user", content: "legacy migrated copy" }]
        }]);
      } finally {
        db.close();
      }

      const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
      await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
      await writeFile(
        join(dirPath, `rollout-${date}T23-00-00-${threadId}.jsonl`),
        [
          line({ type: "session_meta", payload: { id: threadId } }),
          line({ type: "event_msg", timestamp: `${date}T23:00:00.000Z`, payload: { type: "user_message", message: "placeholder should win" } })
        ].join(""),
        "utf8"
      );

      const result = await executeCli(
        ["refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number; summary: unknown };

      assert.equal(result.threads_collected, 0);
      assert.equal(result.partial_refresh, true);
      assert.equal(result.remaining_thread_count, 1);
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today persists the first cutoff from placeholder-only scans", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-placeholder-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-09";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: `${date}T08:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    await withMockedNow(localWallClockIso(date, 12), async () => {
      const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
      await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
      await writeFile(
        join(dirPath, `rollout-${date}T13-00-00-019cecd5-ae16-7113-98d3-add9f999unstable.jsonl`),
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999unstable" } }),
          line({ type: "event_msg", timestamp: localWallClockIso(date, 13), payload: { type: "user_message", message: "unstable local session should preserve the first cutoff" } })
        ].join(""),
        "utf8"
      );

      const result = await executeCli(
        ["refresh", "today", "--limit", "1", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { partial_refresh: boolean; remaining_thread_count: number };

      assert.equal(result.partial_refresh, true);
      assert.equal(result.remaining_thread_count, 1);
    });

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, localWallClockIso(date, 12));
      assert.equal(reopenedRepo.getLocalSessionSetupAcknowledged(), false);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("importing local history for today clears the same-day cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-import-today-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const today = new Date().toISOString().slice(0, 10);
  const cutoffCreatedAt = `${today}T12:00:00.000Z`;
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: today,
      cutoffCreatedAt,
      setAt: cutoffCreatedAt
    });
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      today,
      `rollout-${today}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${today}T09:00:00.000Z`, payload: { type: "user_message", message: "Import this pre-cutoff session." } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", today, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const refreshResult = await executeCli(
      ["refresh", "today", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const refreshedDb = openDatabase(dbPath);
    try {
      const refreshedRepo = new SqliteRepository(refreshedDb);
      assert.equal(refreshResult.threads_collected, 1);
      assert.equal(refreshedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, null);
      assert.equal(refreshedRepo.listThreadsByDate(today).length, 1);
    } finally {
      refreshedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("unstable local sessions do not cause previously imported threads to disappear", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-unstable-preserve-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";

  try {
    const filePath = await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "How do I wire onboarding?" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Add the onboarding screen.\nLearned:\n- Stable sources should be preserved while a file is still being edited.\nReview:\nQ: Why should an unstable file keep its last imported state?\nA: Because instability means the file is active, not deleted.\nTags: onboarding, stability" }] } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    await utimes(filePath, new Date(), new Date());

    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(result.threads_collected, 0);
      assert.equal(repo.listThreadsByDate(date).length, 1);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("moving an imported session to archived_sessions preserves import state and thread retention", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-archive-move-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "Archive this session safely." } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Persist the archived path even when the content does not change.\nLearned:\n- Archive moves should not look like deletions.\nReview:\nQ: Why should archive moves update import state?\nA: Because the same session still exists; only its root path changed.\nTags: archive, state" }] } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const archivedDir = join(archivedRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await import("node:fs/promises").then(({ mkdir, rename }) => mkdir(archivedDir, { recursive: true }).then(() => rename(sessionPath, join(archivedDir, fileName))));
    const archivedPath = join(archivedDir, fileName);
    const stableTime = new Date(Date.now() - 180_000);
    await utimes(archivedPath, stableTime, stableTime);

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    await utimes(archivedPath, new Date(), new Date());

    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(result.threads_collected, 0);
      assert.equal(repo.listThreadsByDate(date).length, 1);
      assert.equal(repo.listLocalSessionImportStatesByDate(date)[0]?.sessionPath, archivedPath);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("metadata-only archive moves update import state to the archived path", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-archive-metadata-move-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "metadata-only archive move" } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const archivedDir = join(archivedRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await import("node:fs/promises").then(({ mkdir, rename }) => mkdir(archivedDir, { recursive: true }).then(() => rename(sessionPath, join(archivedDir, fileName))));
    const archivedPath = join(archivedDir, fileName);

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.listLocalSessionImportStatesByDate(date)[0]?.sessionPath, archivedPath);
      assert.equal(repo.listLocalSessionImportStatesByDate(date)[0]?.rootKind, "archived_sessions");
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("deferred changed local sessions are reparsed on the next full import", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-deferred-reparse-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const updatedSessionId = "019cecd5-ae16-7113-98d3-add9f999a47a";

  try {
    const updatedPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-01-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: updatedSessionId } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:01.000Z", payload: { type: "user_message", message: "original content" } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    await writeFile(
      updatedPath,
      [
        line({ type: "session_meta", payload: { id: updatedSessionId } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:01.000Z", payload: { type: "user_message", message: "updated content" } })
      ].join(""),
      "utf8"
    );
    const stableTime = new Date(Date.now() - 180_000);
    await utimes(updatedPath, stableTime, stableTime);

    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "new competing session" } })
      ].join("")
    );

    const partial = await executeCli(
      ["import", "local", "--date", date, "--limit", "1", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { partial_refresh: boolean };
    assert.equal(partial.partial_refresh, true);

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      const updatedThread = repo.listThreadsByDate(date).find((thread) => thread.threadId === updatedSessionId);
      assert.ok(updatedThread);
      assert.equal(String(updatedThread?.messages[0]?.content ?? ""), "updated content");
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local with a limit defers later malformed sessions instead of failing the batch", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-limit-defers-malformed-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "valid earlier session" } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T10-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      "{ bad json }\n"
    );

    const result = await executeCli(
      ["import", "local", "--date", date, "--limit", "1", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.threads_collected, 1);
    assert.equal(result.partial_refresh, true);
    assert.equal(result.remaining_thread_count, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local dry-run reuses the live repository state", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-import-dry-run-live-repo-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "already imported local session" } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const result = await executeCli(
      ["import", "local", "--date", date, "--dry-run", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; cards_generated: number };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.cards_generated, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("previewLocalSessionDay reports zero incremental estimates for previously imported card-producing days", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-preview-incremental-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "already imported card-producing session" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Capture the imported work only once.\nLearned:\n- Previews should report incremental work.\nReview:\nQ: What should dry-run previews report?\nA: Only incremental work.\nTags: preview, local-session" }] } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const preview = await previewLocalSessionDay({
      inputPath: sessionsRoot,
      sessionsRoot,
      archivedSessionsRoot: archivedRoot,
      dbPath,
      outputDir,
      useJsonInput: false
    }, date, { allowHistory: true });

    assert.equal(preview.threadsCollected, 0);
    assert.equal(preview.extractionsGenerated, 0);
    assert.equal(preview.cardsGenerated, 0);
    assert.equal(preview.estimatedLearningPoints, 0);
    assert.equal(preview.estimatedCards, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local preserves cached import state for unchanged corrupted files", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-import-dry-run-cached-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "cached dry-run import" } })
      ].join("")
    );

    await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const { stat } = await import("node:fs/promises");
    const originalStats = await stat(sessionPath);
    const corruptedContents = "{ bad json }\n".padEnd(Number(originalStats.size), " ");
    await writeFile(sessionPath, corruptedContents, "utf8");
    await utimes(sessionPath, new Date(originalStats.mtimeMs), new Date(originalStats.mtimeMs));

    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.partial_refresh, false);
    assert.equal(result.remaining_thread_count, 0);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.listThreadsByDate(date).some((thread) => thread.threadId === "019cecd5-ae16-7113-98d3-add9f999a47a"), true);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local does not advance the baseline when the day is only partially refreshed", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-partial-import-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";

  try {
    for (const suffix of ["a", "b"]) {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-2026-04-08T09-00-0${suffix === "a" ? "0" : "1"}-019cecd5-ae16-7113-98d3-add9f999a47${suffix}.jsonl`,
        [
          line({ type: "session_meta", payload: { id: `019cecd5-ae16-7113-98d3-add9f999a47${suffix}` } }),
          line({ type: "event_msg", timestamp: `2026-04-08T09:00:0${suffix === "a" ? "0" : "1"}.000Z`, payload: { type: "user_message", message: `session ${suffix}` } })
        ].join("")
      );
    }

    const result = await executeCli(
      ["import", "local", "--date", date, "--limit", "1", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { partial_refresh: boolean };

    assert.equal(result.partial_refresh, true);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local completes setup when the day was already collected", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-import-noop-setup-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999noop1.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999noop1" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "collect first" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Learned:\n- A no-op import can still complete setup when import state already exists." }] } })
      ].join("")
    );

    await executeCli(
      ["collect", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );
    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.partial_refresh, false);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), true);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("forced legacy-only imports do not complete local-session setup", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-legacy-force-no-setup-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: `${date}T09:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import" }]
    }]);
    db.close();

    const localResult = await executeCli(
      ["import", "local", "--date", date, "--force", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };
    const historyResult = await executeCli(
      ["import", "history", "--from", date, "--to", date, "--force", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { days: Array<{ threads_collected: number }> };

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(localResult.threads_collected, 1);
      assert.equal(historyResult.days[0]?.threads_collected, 1);
      assert.equal(reopenedRepo.listLocalSessionImportStatesByDate(date).length, 0);
      assert.equal(reopenedRepo.getLocalSessionBaseline(), null);
      assert.equal(reopenedRepo.getLocalSessionSetupAcknowledged(), false);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import local does not clear the same-day cutoff when no local sessions are imported", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-empty-import-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";
  const cutoffCreatedAt = `${date}T12:00:00.000Z`;
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: date,
      cutoffCreatedAt,
      setAt: cutoffCreatedAt
    });
    db.close();

    const result = await executeCli(
      ["import", "local", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.partial_refresh, false);
    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, cutoffCreatedAt);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history persists completed dates without acknowledging when another selected day is partial", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-partial-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");

  try {
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-07",
      "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-07T09:00:00.000Z", payload: { type: "user_message", message: "history 2026-04-07 a" } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-07",
      "rollout-2026-04-07T09-00-01-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-07T09:00:01.000Z", payload: { type: "user_message", message: "history 2026-04-07 b" } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      "2026-04-08",
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47c.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47c" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "history 2026-04-08" } })
      ].join("")
    );

    const result = await executeCli(
      ["import", "history", "--from", "2026-04-07", "--to", "2026-04-08", "--limit", "1", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { days: Array<{ partial_refresh: boolean }> };

    assert.equal(result.days.some((day) => day.partial_refresh === true), true);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), false);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, "2026-04-08");
      assert.equal(repo.listThreadsByDate("2026-04-08").length, 1);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history completes setup when the selected day was already collected", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-noop-setup-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = "2026-04-08";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999noop2.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999noop2" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "collect before history import" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Learned:\n- History import should complete setup for already-imported dates." }] } })
      ].join("")
    );

    await executeCli(
      ["collect", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );
    const result = await executeCli(
      ["import", "history", "--from", date, "--to", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { days: Array<{ threads_collected: number; partial_refresh: boolean }> };

    assert.equal(result.days[0]?.threads_collected, 0);
    assert.equal(result.days[0]?.partial_refresh, false);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(repo.getLocalSessionSetupAcknowledged(), true);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history does not advance the baseline when the selected range imports nothing", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-empty-range-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const fromDate = "2026-04-07";
  const toDate = "2026-04-08";

  try {
    const result = await executeCli(
      ["import", "history", "--from", fromDate, "--to", toDate, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { days: Array<{ threads_collected: number; partial_refresh: boolean }> };

    assert.equal(result.days.every((day) => day.threads_collected === 0), true);
    assert.equal(result.days.every((day) => day.partial_refresh === false), true);
    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("import history preserves legacy rows on later selected days even when the first day is local-only", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-legacy-later-selected-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const firstDate = "2026-04-07";
  const laterDate = "2026-04-08";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy imported thread",
      createdAt: "2026-04-08T09:00:00.000Z",
      date: laterDate,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy JSON import on later date" }]
    }]);
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      firstDate,
      "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-07T09:00:00.000Z", payload: { type: "user_message", message: "new local history day" } })
      ].join("")
    );

    await executeCli(
      ["import", "history", "--from", firstDate, "--to", laterDate, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.listThreadsByDate(laterDate).some((thread) => thread.threadId === "legacy-thread"), true);
    } finally {
      reopenedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("importing older history preserves the original same-day start-from-now cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-history-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const today = new Date().toISOString().slice(0, 10);
  const historyDate = "2026-04-07";
  const cutoffCreatedAt = `${today}T12:00:00.000Z`;
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: today,
      cutoffCreatedAt,
      setAt: cutoffCreatedAt
    });
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      historyDate,
      "rollout-2026-04-07T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-07T09:00:00.000Z", payload: { type: "user_message", message: "Import this older history day." } })
      ].join("")
    );
    await writeStableSessionFile(
      sessionsRoot,
      today,
      `rollout-${today}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: `${today}T09:00:00.000Z`, payload: { type: "user_message", message: "This same-day session predates the cutoff." } })
      ].join("")
    );

    await executeCli(
      ["import", "history", "--from", historyDate, "--to", historyDate, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const refreshResult = await executeCli(
      ["refresh", "today", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const refreshedDb = openDatabase(dbPath);
    try {
      const refreshedRepo = new SqliteRepository(refreshedDb);
      assert.equal(refreshResult.threads_collected, 0);
      assert.equal(refreshedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, cutoffCreatedAt);
    } finally {
      refreshedDb.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("sparse history selections do not clear an unselected same-day cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-sparse-history-cutoff-"));
  const dbPath = join(workspace, "cache", "test.db");
  const today = new Date().toISOString().slice(0, 10);
  const cutoffCreatedAt = `${today}T12:00:00.000Z`;
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.setLocalSessionBaseline({
      mode: "start_from_now",
      effectiveFrom: today,
      cutoffCreatedAt,
      setAt: cutoffCreatedAt
    });

    updateHistoryImportBaselineForDates(repo, ["2026-04-07", "2026-04-09"]);

    assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, cutoffCreatedAt);
  } finally {
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily JSON fallback does not initialize the local-session baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-json-fallback-baseline-"));
  const dbPath = join(workspace, "cache", "test.db");
  const fixturePath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");

  try {
    await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--db", dbPath, "--input", fixturePath],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("empty first local-session commands persist the start-from-now cutoff", async () => {
  const date = "2026-04-10";
  const cases: Array<{ name: string; argv: (workspace: string, dbPath: string, sessionsRoot: string, archivedRoot: string, outputDir: string) => string[] }> = [
    {
      name: "run-daily",
      argv: (_workspace, dbPath, sessionsRoot, archivedRoot, outputDir) => [
        "run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot
      ]
    },
    {
      name: "collect",
      argv: (_workspace, dbPath, sessionsRoot, archivedRoot, outputDir) => [
        "collect", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot
      ]
    },
    {
      name: "refresh-today",
      argv: (_workspace, dbPath, sessionsRoot, archivedRoot, outputDir) => [
        "refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot
      ]
    }
  ];

  for (const testCase of cases) {
    const workspace = mkdtempSync(join(tmpdir(), `codex-local-empty-first-${testCase.name}-`));
    const sessionsRoot = join(workspace, "sessions");
    const archivedRoot = join(workspace, "archived_sessions");
    const dbPath = join(workspace, "cache", "test.db");
    const outputDir = join(workspace, "out");

    try {
      await withMockedNow(localWallClockIso(date, 12), async () => {
        await executeCli(
          testCase.argv(workspace, dbPath, sessionsRoot, archivedRoot, outputDir),
          { ...process.env, ANKI_CONNECT_DISABLED: "1" }
        );
      });

      const db = openDatabase(dbPath);
      try {
        const repo = new SqliteRepository(db);
        assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
        assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, localWallClockIso(date, 12));
        assert.equal(repo.getLocalSessionSetupAcknowledged(), false);
      } finally {
        db.close();
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test("malformed local-session run daily does not initialize the baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-failed-daily-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = new Date().toISOString().slice(0, 10);

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      "{ bad json }\n"
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.partial_refresh, false);
    assert.equal(result.remaining_thread_count, 0);

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("placeholder-only local-session run daily persists the first cutoff without setup acknowledgement", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-placeholder-daily-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";

  try {
    await withMockedNow(localWallClockIso(date, 12), async () => {
      const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
      await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
      await writeFile(
        join(dirPath, `rollout-${date}T13-00-00-019cecd5-ae16-7113-98d3-add9f999unstable.jsonl`),
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999unstable" } }),
          line({ type: "event_msg", timestamp: localWallClockIso(date, 13), payload: { type: "user_message", message: "unstable local session should preserve the first cutoff" } })
        ].join(""),
        "utf8"
      );

      const result = await executeCli(
        ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { partial_refresh: boolean; remaining_thread_count: number };

      assert.equal(result.partial_refresh, true);
      assert.equal(result.remaining_thread_count, 1);
    });

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, localWallClockIso(date, 12));
      assert.equal(repo.getLocalSessionSetupAcknowledged(), false);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("partial first local-session run daily persists the cutoff without setup acknowledgement", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-partial-daily-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";

  try {
    await withMockedNow(localWallClockIso(date, 12), async () => {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T13-00-00-019cecd5-ae16-7113-98d3-add9f999stable.jsonl`,
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999stable" } }),
          line({ type: "event_msg", timestamp: localWallClockIso(date, 13), payload: { type: "user_message", message: "stable same-day session can import now" } }),
          line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Learned:\n- Persist the setup cutoff while another local session is deferred." }] } })
        ].join("")
      );
      const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
      await import("node:fs/promises").then(({ mkdir }) => mkdir(dirPath, { recursive: true }));
      const deferredPath = join(dirPath, `rollout-${date}T14-00-00-019cecd5-ae16-7113-98d3-add9f999defer.jsonl`);
      await writeFile(
        deferredPath,
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999defer" } }),
          line({ type: "event_msg", timestamp: localWallClockIso(date, 14), payload: { type: "user_message", message: "deferred same-day session must remain importable later" } })
        ].join(""),
        "utf8"
      );
      await utimes(deferredPath, new Date(Date.now()), new Date(Date.now()));

      const result = await executeCli(
        ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
        { ...process.env, ANKI_CONNECT_DISABLED: "1" }
      ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

      assert.equal(result.threads_collected, 1);
      assert.equal(result.partial_refresh, true);
      assert.equal(result.remaining_thread_count, 1);
    });

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, localWallClockIso(date, 12));
      assert.equal(repo.getLocalSessionSetupAcknowledged(), false);
      assert.equal(repo.listThreadsByDate(date).length, 1);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collect persists the first local-session cutoff on a fresh database", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-collect-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = new Date().toISOString().slice(0, 10);

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T23-59-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T23:59:00.000Z`, payload: { type: "user_message", message: "collect should persist the first cutoff" } })
      ].join("")
    );

    await executeCli(
      ["collect", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    );

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("malformed refresh today does not initialize the baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-failed-refresh-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const date = new Date().toISOString().slice(0, 10);

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      "{ bad json }\n"
    );

    const result = await executeCli(
      ["refresh", "today", "--db", dbPath, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number; partial_refresh: boolean; remaining_thread_count: number };

    assert.equal(result.threads_collected, 0);
    assert.equal(result.partial_refresh, false);
    assert.equal(result.remaining_thread_count, 0);

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(repo.getLocalSessionBaseline(), null);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("failed refresh today after a successful local import still persists the cutoff", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-failed-refresh-sync-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([{
      cardId: "card_sync_failure",
      canonicalKey: "refresh sync failure keeps cutoff",
      question: "Why keep the first cutoff after a refresh sync failure?",
      answer: "So later retries do not reclassify same-day sessions as old history.",
      keyPoints: ["Persist cutoff before sync failure surfaces"],
      tags: ["retry"],
      sourceThreadId: "seed-thread",
      sourceThreadIds: ["seed-thread"],
      firstLearnedAt: date,
      reviewStage: 0,
      lastReviewedAt: null,
      nextReviewAt: date,
      difficulty: "good",
      status: "active"
    }]);
    db.close();

    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T23-59-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T23:59:00.000Z`, payload: { type: "user_message", message: "successful local import before sync failure" } })
      ].join("")
    );
    const stableBeforeRefresh = new Date(`${date}T11:57:00.000Z`);
    await utimes(sessionPath, stableBeforeRefresh, stableBeforeRefresh);

    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
    };

    await withMockedNow("2026-04-10T12:00:00.000Z", async () => {
      await executeCli(
          ["refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
          { ...process.env, ANKI_CONNECT_ENABLED: "1" }
        ).catch(() => undefined);
      return Promise.resolve();
    });

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.effectiveFrom, date);
    } finally {
      reopenedDb.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("failed import history after a successful local import still persists the history baseline", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-failed-history-sync-baseline-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";

  try {
    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: "successful history import before sync failure" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Persist history setup even if sync fails.\nLearned:\n- Import state should survive post-import sync failures.\nReview:\nQ: What should history setup remember after sync failure?\nA: The imported history date.\nTags: history, sync" }] } })
      ].join("")
    );

    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
    };

    await executeCli(
      ["import", "history", "--from", date, "--to", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_ENABLED: "1" }
    ).catch(() => undefined);

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.effectiveFrom, date);
    } finally {
      reopenedDb.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("refresh today retries still scan local sessions after an Anki sync failure", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-refresh-retry-sync-fail-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.saveCards([{
      cardId: "card_sync_failure",
      canonicalKey: "refresh retry should rescan",
      question: "What should happen after a failed refresh sync?",
      answer: "The retry should still rescan live local sessions.",
      keyPoints: ["Retry reads live source"],
      tags: ["retry"],
      sourceThreadId: "seed-thread",
      sourceThreadIds: ["seed-thread"],
      firstLearnedAt: date,
      reviewStage: 0,
      lastReviewedAt: null,
      nextReviewAt: date,
      difficulty: "good",
      status: "active"
    }]);
    db.close();

    await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: "first local session before failed sync" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Keep scanning local sessions even after sync failures.\nLearned:\n- The source of truth should still be the live local session files.\nReview:\nQ: What should a retry read after sync failure?\nA: The live local-session files.\nTags: retry, local-session" }] } })
      ].join("")
    );

    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
    };

    await withMockedNow("2026-04-10T12:00:00.000Z", async () => {
      await executeCli(
          ["refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
          { ...process.env, ANKI_CONNECT_ENABLED: "1" }
        ).catch(() => undefined);
      return Promise.resolve();
    });

    await withMockedNow("2026-04-10T12:30:00.000Z", async () => {
      await writeStableSessionFile(
        sessionsRoot,
        date,
        `rollout-${date}T10-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl`,
        [
          line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
          line({ type: "event_msg", timestamp: `${date}T23:59:00.000Z`, payload: { type: "user_message", message: "second local session after failed sync" } }),
          line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Retries should notice newly added sessions.\nLearned:\n- Failed sync retries must rescan the live source.\nReview:\nQ: What should happen after a failed sync and a new session?\nA: The retry should import the new session.\nTags: retry, local-session" }] } })
        ].join("")
      );
      return Promise.resolve();
    });

    const retryResult = await withMockedNow("2026-04-10T12:30:00.000Z", async () => executeCli(
      ["refresh", "today", "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    )) as { threads_collected: number };

    assert.equal(retryResult.threads_collected, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("dashboard refresh today persists the cutoff before surfacing sync failures", async () => {
  const originalFetch = globalThis.fetch;
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dashboard-refresh-sync-fail-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const date = "2026-04-10";

  try {
    const sessionPath = await writeStableSessionFile(
      sessionsRoot,
      date,
      `rollout-${date}T13-00-00-019cecd5-ae16-7113-98d3-add9f999dash.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999dash" } }),
        line({ type: "event_msg", timestamp: `${date}T13:00:00.000Z`, payload: { type: "user_message", message: "dashboard refresh should persist cutoff before sync failure" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Persist the cutoff before surfacing sync failures.\nLearned:\n- Dashboard refresh should match CLI refresh persistence ordering.\nReview:\nQ: What should happen to the cutoff if sync fails after a successful refresh import?\nA: The cutoff should already be saved.\nTags: refresh, cutoff" }] } })
      ].join("")
    );
    const stableBeforeRefresh = new Date(`${date}T11:57:00.000Z`);
    await utimes(sessionPath, stableBeforeRefresh, stableBeforeRefresh);

    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { action: string };
      if (payload.action === "deckNames") {
        return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
    };

    await withMockedNow(`${date}T12:00:00.000Z`, async () => {
      await refreshDashboardTodaySelection(
        defaultPaths(date, {
          db: dbPath,
          "output-dir": outputDir,
          "sessions-root": sessionsRoot,
          "archived-sessions-root": archivedRoot
        }),
        { ...process.env, ANKI_CONNECT_ENABLED: "1" },
        date
      ).catch(() => undefined);
    });

    const reopenedDb = openDatabase(dbPath);
    try {
      const reopenedRepo = new SqliteRepository(reopenedDb);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(reopenedRepo.getLocalSessionBaseline()?.cutoffCreatedAt, `${date}T12:00:00.000Z`);
      assert.equal(reopenedRepo.getLocalSessionSetupAcknowledged(), true);
    } finally {
      reopenedDb.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
});

test("first local-session run daily on a past date imports threads immediately", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-past-day-first-run-"));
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
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "first backfill should work" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    const db = openDatabase(dbPath);
    try {
      const repo = new SqliteRepository(db);
      assert.equal(result.threads_collected, 1);
      assert.equal(repo.getLocalSessionBaseline()?.effectiveFrom, date);
      assert.equal(repo.getLocalSessionBaseline()?.cutoffCreatedAt, `${date}T00:00:00.000Z`);
      assert.equal(repo.listThreadsByDate(date).length, 1);
    } finally {
      db.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("persistLocalSessionBaseline reuses the runtime cutoff for the first same-day baseline", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-runtime-cutoff-"));
  const dbPath = join(workspace, "cache", "test.db");
  const outputDir = join(workspace, "out");
  const today = "2026-04-10";
  const runtimeBox: { current: RuntimeHandle | null } = { current: null };

  try {
    await withMockedNow("2026-04-10T12:00:00.000Z", async () => {
      runtimeBox.current = createRuntime({
        inputPath: join(workspace, "sessions"),
        sessionsRoot: join(workspace, "sessions"),
        archivedSessionsRoot: join(workspace, "archived_sessions"),
        dbPath,
        outputDir,
        useJsonInput: false
      }, { ...process.env, ANKI_CONNECT_DISABLED: "1" }, {
        baselineDate: today
      });
    });

    await withMockedNow("2026-04-10T12:01:30.000Z", async () => {
      const runtime = runtimeBox.current;
      if (!runtime) {
        throw new Error("Expected runtime to be initialized");
      }
      persistLocalSessionBaseline(runtime.repo, runtime.localSessionBaseline, today);
      return Promise.resolve();
    });

    if (!runtimeBox.current) {
      throw new Error("Expected runtime to be initialized");
    }
    const activeRuntime = runtimeBox.current;
    assert.equal(activeRuntime.repo.getLocalSessionBaseline()?.cutoffCreatedAt, "2026-04-10T12:00:00.000Z");
    assert.equal(activeRuntime.localSessionBaseline?.cutoffCreatedAt, "2026-04-10T12:00:00.000Z");
  } finally {
    runtimeBox.current?.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
