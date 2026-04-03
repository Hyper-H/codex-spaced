import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { executeCli } from "../src/host/cli.js";
import { CliExecutionError, serializeCliError } from "../src/host/errors.js";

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

  try {
    const result = await executeCli(
      ["collect", "--date", "2026-04-03", "--dry-run", "--db", dbPath, "--debug"],
      process.env
    ) as {
      result: unknown[];
      debug: { command: string; threads_collected: number; db_path: string };
    };

    assert.equal(result.debug.command, "collect");
    assert.equal(result.debug.threads_collected, 3);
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
          id: "  t_space  ",
          title: "  First Title  ",
          createdAt: "2026-04-03T10:30:00+08:00",
          messages: [{ role: "user", content: "hello" }]
        },
        {
          id: "t_space",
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
        { thread_id: "t_space", title: "First Title" },
        { thread_id: "t_space", title: "First Title" }
      ]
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
