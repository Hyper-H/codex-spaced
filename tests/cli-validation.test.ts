import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, writeFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localCalendarDate } from "../src/core/time.js";
import { executeCli } from "../src/host/cli.js";
import { CliExecutionError, serializeCliError } from "../src/host/errors.js";
import { openDatabase } from "../src/adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../src/adapters/storage/sqlite/repository.js";

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

async function writeStableLocalSession(root: string, date: string, name: string, contents: string) {
  const dirPath = join(root, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
  await mkdir(dirPath, { recursive: true });
  const filePath = join(dirPath, name);
  await writeFile(filePath, contents, "utf8");
  const stableTime = new Date(Date.now() - 180_000);
  await utimes(filePath, stableTime, stableTime);
  return filePath;
}

test("executeCli rejects missing or invalid dates", async () => {
  await assert.rejects(() => executeCli(["collect"]), /Missing required flag --date/);
  await assert.rejects(() => executeCli(["collect", "--date", "2026-99-99"]), /Invalid calendar date/);
});

test("executeCli rejects malformed createdAt timestamps", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-"));
  const fixturePath = join(workspace, "bad-fixture.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "bad",
          title: "Bad timestamp",
          createdAt: "not-a-date",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath]),
      /Invalid timestamp/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli accepts parseable non-ISO timestamps", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-rfc2822-"));
  const fixturePath = join(workspace, "rfc2822.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "rfc2822",
          title: "RFC date",
          createdAt: "Fri, 03 Apr 2026 10:30:00 +0800",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    const result = await executeCli(
      ["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--dry-run"],
      process.env
    ) as Array<{ thread_id: string }>;
    assert.equal(result.length, 1);
    assert.equal(result[0]?.thread_id, "rfc2822");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli preserves the export local date near midnight", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-midnight-"));
  const fixturePath = join(workspace, "midnight.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "midnight",
          title: "Midnight thread",
          createdAt: "2026-04-03T00:15:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    const result = await executeCli(
      ["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--dry-run"],
      process.env
    ) as Array<{ thread_id: string }>;
    assert.equal(result.length, 1);
    assert.equal(result[0]?.thread_id, "midnight");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli rejects parseable timestamps without explicit timezone", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-no-tz-"));
  const fixturePath = join(workspace, "no-tz.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "no_tz",
          title: "No timezone",
          createdAt: "2026/04/03 00:15:00",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath], process.env),
      /explicit timezone/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli rejects malformed top-level thread fields", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-top-"));
  const fixturePath = join(workspace, "bad-top-level.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "bad",
          title: 42,
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath]),
      /missing required fields/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli rejects empty required thread strings", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-empty-"));
  const fixturePath = join(workspace, "bad-empty.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "",
          title: "   ",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath]),
      /missing required fields/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli emits structured debug diagnostics", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-debug-"));
  const dbPath = join(workspace, "test.db");
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = localCalendarDate(new Date(Date.now() + 86_400_000));

  try {
    await writeStableLocalSession(
      sessionsRoot,
      date,
      `rollout-${date}T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T09:00:00.000Z`, payload: { type: "user_message", message: "How should I validate OAuth callback state?" } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Resolution: Validate the state value inside the callback route.\nLearned:\n- OAuth callback state validation protects the authorization flow.\nReview:\nQ: Why validate OAuth state?\nA: It prevents CSRF and flow confusion.\nTags: oauth, security" }] } })
      ].join("")
    );

    const result = await executeCli(
      ["collect", "--date", date, "--dry-run", "--db", dbPath, "--debug", "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot],
      process.env
    ) as {
      result: unknown[];
      debug: { command: string; threads_collected: number; db_path: string };
    };

    assert.equal(result.debug.command, "collect");
    assert.equal(result.debug.threads_collected, 1);
    assert.match(result.debug.db_path, /test\.db$/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli normalizes padded thread identifiers and titles", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-normalize-"));
  const fixturePath = join(workspace, "normalize.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "  t_space_1  ",
          title: "  First Title  ",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        },
        {
          id: "t_space_2",
          title: "First Title",
          createdAt: "2026-04-03T10:35:00+08:00",
          messages: [{ role: "assistant", content: "world" }]
        }
      ])
    );

    const dryRun = await executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath]) as Array<{ thread_id: string; title: string }>;
    assert.deepEqual(
      dryRun.map((thread) => ({ thread_id: thread.thread_id, title: thread.title })),
      [
        { thread_id: "t_space_1", title: "First Title" },
        { thread_id: "t_space_2", title: "First Title" }
      ]
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli rejects normalized thread id collisions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-collision-"));
  const fixturePath = join(workspace, "collision.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "  t_same  ",
          title: "First",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        },
        {
          id: "t_same",
          title: "Second",
          createdAt: "2026-04-03T11:30:00+08:00",
          messages: [{ role: "assistant", content: "world" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath], process.env),
      /Duplicate normalized thread_id/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli rejects normalized thread id collisions across different dates in one export", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cross-date-collision-"));
  const fixturePath = join(workspace, "collision.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "  t_same  ",
          title: "Day one",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        },
        {
          id: "t_same",
          title: "Day two",
          createdAt: "2026-04-04T10:30:00+08:00",
          messages: [{ role: "assistant", content: "world" }]
        }
      ])
    );

    await assert.rejects(
      () => executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath], process.env),
      /Duplicate normalized thread_id detected in export/
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("executeCli failure diagnostics preserve command and stage context", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-debug-fail-"));
  const fixturePath = join(workspace, "bad-fixture.json");
  const dbPath = join(workspace, "test.db");

  try {
    await writeFile(
      fixturePath,
      JSON.stringify([
        {
          id: "",
          title: "bad",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        }
      ])
    );

    await assert.rejects(
      async () => {
        try {
          await executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--debug"]);
        } catch (error) {
          const diagnostic = serializeCliError(error, ["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--debug"]);
          assert.equal(diagnostic.debug.command, "collect");
          assert.equal(diagnostic.debug.stage, "collect");
          assert.match(String(diagnostic.debug.input_path ?? ""), /bad-fixture\.json$/);
          assert.match(String(diagnostic.debug.db_path ?? ""), /test\.db$/);
          throw error;
        }
      },
      (error) => error instanceof CliExecutionError
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily dry-run previews the current invocation on both fresh and warm databases", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-dry-run-"));
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
  const fixturePath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");

  try {
    const env = { ...process.env, ANKI_CONNECT_DISABLED: "1" };
    const freshPreview = await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--db", dbPath, "--output-dir", outputDir, "--input", fixturePath, "--dry-run", "--debug"],
      env
    ) as { result: { extractions_generated: number; cards_generated: number; summary: unknown } };

    await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--db", dbPath, "--output-dir", outputDir, "--input", fixturePath],
      env
    );

    const warmPreview = await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--db", dbPath, "--output-dir", outputDir, "--input", fixturePath, "--dry-run", "--debug"],
      env
    ) as { result: { extractions_generated: number; cards_generated: number; summary: unknown } };

    assert.equal(freshPreview.result.extractions_generated, 3);
    assert.equal(freshPreview.result.cards_generated, 3);
    assert.notEqual(freshPreview.result.summary, null);
    const { generated_at: freshGeneratedAt, ...freshSummary } = freshPreview.result.summary as Record<string, unknown>;
    const { generated_at: warmGeneratedAt, ...warmSummary } = warmPreview.result.summary as Record<string, unknown>;
    assert.ok(freshGeneratedAt);
    assert.ok(warmGeneratedAt);
    assert.deepEqual(
      { ...freshPreview.result, summary: freshSummary },
      { ...warmPreview.result, summary: warmSummary }
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily dry-run on a warm legacy database uses the same start-from-now cutoff as the real command", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-warm-local-dry-run-"));
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = localCalendarDate();
  const db = openDatabase(dbPath);
  const repo = new SqliteRepository(db);

  try {
    repo.upsertThreads([{
      threadId: "legacy-thread",
      title: "Legacy thread",
      createdAt: `${date}T08:00:00.000Z`,
      date,
      source: "codex-export",
      messages: [{ role: "user", content: "legacy import" }]
    }]);
    db.close();

    await writeStableLocalSession(
      sessionsRoot,
      date,
      `rollout-${date}T00-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl`,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: `${date}T00:00:00.000Z`, payload: { type: "user_message", message: "pre-cutoff local session" } })
      ].join("")
    );

    const result = await executeCli(
      ["run", "daily", "--date", date, "--db", dbPath, "--output-dir", outputDir, "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot, "--dry-run"],
      { ...process.env, ANKI_CONNECT_DISABLED: "1" }
    ) as { threads_collected: number };

    assert.equal(result.threads_collected, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily CLI output includes partial refresh metadata", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-partial-"));
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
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

    const result = await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--output-dir", outputDir, "--limit", "1"],
      process.env
    ) as {
      partial_refresh: boolean;
      remaining_thread_count: number;
      summary: unknown;
    };

    assert.equal(result.partial_refresh, true);
    assert.equal(result.remaining_thread_count, 1);
    assert.equal(result.summary, null);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("run daily dry-run CLI output includes partial refresh metadata", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-cli-dry-partial-"));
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

    const result = await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--input", fixturePath, "--dry-run", "--limit", "1"],
      process.env
    ) as {
      partial_refresh: boolean;
      remaining_thread_count: number;
    };

    assert.equal(result.partial_refresh, true);
    assert.equal(result.remaining_thread_count, 1);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("pure dry-run preview paths do not create sqlite files", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-no-db-"));
  const dbPath = join(workspace, "nested", "cache", "test.db");
  const outputDir = join(workspace, "out");
  const fixturePath = join(process.cwd(), "data", "fixtures", "codex-export-2026-04-03.json");

  try {
    await executeCli(
      ["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--dry-run"],
      process.env
    );
    await executeCli(
      ["run", "daily", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--output-dir", outputDir, "--dry-run"],
      process.env
    );
    assert.equal(existsSync(dbPath), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("collect dry-run uses repository-aware batching on a warm database", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-collect-dry-batch-"));
  const dbPath = join(workspace, "test.db");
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

    await executeCli(["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath], process.env);
    const dryRun = await executeCli(
      ["collect", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--dry-run", "--limit", "1"],
      process.env
    ) as Array<{ thread_id: string }>;

    assert.equal(dryRun.length, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("early validation failures still emit structured debug context", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-debug-validation-"));
  const sessionsRoot = join(workspace, "custom-local-root");
  const archivedRoot = join(workspace, "archived_sessions");
  await assert.rejects(
    async () => {
      try {
        await executeCli(["collect", "--date", "2026-04-03", "--limit", "nope", "--debug", "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot], process.env);
      } catch (error) {
        const diagnostic = serializeCliError(error, ["collect", "--date", "2026-04-03", "--limit", "nope", "--debug", "--sessions-root", sessionsRoot, "--archived-sessions-root", archivedRoot]);
        assert.equal(diagnostic.debug.command, "collect");
        assert.equal(diagnostic.debug.stage, "validation");
        assert.equal(diagnostic.debug.date, "2026-04-03");
        assert.equal(String(diagnostic.debug.input_path ?? ""), sessionsRoot);
        throw error;
      }
    },
    (error) => error instanceof CliExecutionError
  );
  await rm(workspace, { recursive: true, force: true });
});

test("executeCli rejects unexpected positional tokens", async () => {
  await assert.rejects(
    () => executeCli(["run", "daily", "extra", "--date", "2026-04-03"], process.env),
    /Unexpected positional arguments/
  );
});

test("executeCli does not let boolean flags swallow stray positional tokens", async () => {
  await assert.rejects(
    () => executeCli(["run", "daily", "--dry-run", "accidental", "--date", "2026-04-03"], process.env),
    /Unexpected positional arguments/
  );
});

test("executeCli rejects value flags without values", async () => {
  await assert.rejects(
    () => executeCli(["collect", "--date", "2026-04-03", "--input"], process.env),
    /requires a value/
  );
});
