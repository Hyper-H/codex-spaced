import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { STABILITY_DEFAULTS, isStableSessionFile } from "../src/adapters/codex-local-source/file-stability.js";
import { discoverSessionFilesByDate } from "../src/adapters/codex-local-source/session-discovery.js";
import { normalizeSessionThread } from "../src/adapters/codex-local-source/session-normalizer.js";
import { LocalSessionThreadSource } from "../src/adapters/codex-local-source/thread-source.js";

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

async function writeSessionFile(root: string, date: string, name: string, contents: string) {
  const dirPath = join(root, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
  await mkdir(dirPath, { recursive: true });
  const filePath = join(dirPath, name);
  await writeFile(filePath, contents, "utf8");
  const stableTime = new Date(Date.now() - STABILITY_DEFAULTS.minAgeMs - 5_000);
  await utimes(filePath, stableTime, stableTime);
  return filePath;
}

function localWallClockIso(date: string, hour: number, minute = 0, second = 0): string {
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1, hour, minute, second).toISOString();
}

test("normalizeSessionThread keeps only user and assistant transcript content", () => {
  const thread = normalizeSessionThread("rollout-2026-04-08T10-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl", "2026-04-08", [
    { type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } },
    { type: "event_msg", timestamp: "2026-04-08T10:00:00.000Z", payload: { type: "user_message", message: "How does this work?" } },
    { type: "response_item", payload: { type: "tool_output", role: "tool", content: [{ text: "ignore me" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "It works like this." }, { text: "Second paragraph." }, { type: "tool_result", text: "Do not include this tool output." }] } },
    { type: "response_item", payload: { type: "reasoning", summary: "internal" } }
  ]);

  assert.ok(thread);
  assert.equal(thread?.threadId, "019cecd5-ae16-7113-98d3-add9f999a47a");
  assert.equal(thread?.date, "2026-04-08");
  assert.equal(thread?.createdAt, "2026-04-08T10:00:00.000Z");
  assert.equal(thread?.source, "codex-local-session");
  assert.deepEqual(thread?.messages, [
    { role: "user", content: "How does this work?" },
    { role: "assistant", content: "It works like this.\nSecond paragraph." }
  ]);
});

test("discoverSessionFilesByDate filters unstable and empty files", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-source-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";

  try {
    const stableFile = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      line({ type: "event_msg", payload: { type: "user_message", message: "hello" } })
    );
    await writeSessionFile(
      archivedRoot,
      date,
      "rollout-2026-04-08T09-15-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      line({ type: "event_msg", payload: { type: "user_message", message: "hi" } })
    );

    const unstableDir = join(sessionsRoot, "2026", "04", "08");
    const unstablePath = join(unstableDir, "rollout-2026-04-08T09-30-00-019cecd5-ae16-7113-98d3-add9f999a47c.jsonl");
    await writeFile(unstablePath, line({ type: "event_msg", payload: { type: "user_message", message: "skip me" } }), "utf8");

    const files = await discoverSessionFilesByDate(
      { sessions: sessionsRoot, archived_sessions: archivedRoot },
      date
    );

    assert.equal(files.length, 2);
    assert.deepEqual(files.map((file) => file.sessionPath).sort(), [
      stableFile,
      join(archivedRoot, "2026", "04", "08", "rollout-2026-04-08T09-15-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl")
    ].sort());
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource collects stable local session threads by date", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-source-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "Explain the config." } }),
        line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Here is the explanation." }] } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({ sessionsRoot });
    const threads = await source.collectByDate(date);

    assert.equal(threads.length, 1);
    assert.equal(threads[0]?.threadId, "019cecd5-ae16-7113-98d3-add9f999a47a");
    assert.equal(threads[0]?.title, "Explain the config.");
    assert.equal(threads[0]?.createdAt, "2026-04-08T09:00:00.000Z");
    assert.equal(threads[0]?.source, "codex-local-session");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource skips malformed stable files without dropping valid sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-source-malformed-skip-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999bad.jsonl",
      "{ bad json }\n"
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T10-00-00-019cecd5-ae16-7113-98d3-add9f999good.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999good" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T10:00:00.000Z", payload: { type: "user_message", message: "valid session survives" } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({ sessionsRoot });
    const threads = await source.collectByDate(date);

    assert.deepEqual(threads.map((thread) => thread.threadId), ["019cecd5-ae16-7113-98d3-add9f999good"]);
    assert.equal(threads[0]?.messages[0]?.content, "valid session survives");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("isStableSessionFile rejects empty files even when old enough", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-empty-"));
  const filePath = join(workspace, "empty.jsonl");

  try {
    await writeFile(filePath, "", "utf8");
    const stats = await import("node:fs/promises").then(({ stat }) => stat(filePath));
    assert.equal(isStableSessionFile(stats), false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource excludes same-day sessions that are older than the start-from-now cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "old session" } })
      ].join("")
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T15-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T15:00:00.000Z", payload: { type: "user_message", message: "new session" } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt: "2026-04-08T12:00:00.000Z",
        setAt: "2026-04-08T12:00:00.000Z"
      }
    });
    const threads = await source.collectByDate(date);

    assert.deepEqual(threads.map((thread) => thread.threadId), ["019cecd5-ae16-7113-98d3-add9f999a47b"]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource compares same-day cutoff timestamps as instants", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cutoff-offset-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T00-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T00:00:00-08:00", payload: { type: "user_message", message: "older session" } })
      ].join("")
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T01-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T01:00:00-08:00", payload: { type: "user_message", message: "newer session" } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt: "2026-04-08T08:30:00.000Z",
        setAt: "2026-04-08T08:30:00.000Z"
      }
    });
    const threads = await source.collectByDate(date);

    assert.deepEqual(threads.map((thread) => thread.threadId), ["019cecd5-ae16-7113-98d3-add9f999a47b"]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("normalizeSessionThread derives createdAt from the first transcript event instead of auxiliary timestamps", () => {
  const thread = normalizeSessionThread("rollout-2026-04-08T10-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl", "2026-04-08", [
    { type: "turn_context", timestamp: "2026-04-08T08:00:00.000Z", payload: { note: "not part of transcript" } },
    { type: "event_msg", timestamp: "2026-04-08T10:00:00.000Z", payload: { type: "user_message", message: "real conversation starts here" } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "assistant reply" }] } }
  ]);

  assert.ok(thread);
  assert.equal(thread?.createdAt, "2026-04-08T10:00:00.000Z");
});

test("LocalSessionThreadSource de-duplicates sessions that exist in both roots", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dedupe-roots-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";
  const contents = [
    line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
    line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "same session in both roots" } })
  ].join("");

  try {
    const activePath = await writeSessionFile(sessionsRoot, date, fileName, contents);
    const archivedPath = await writeSessionFile(archivedRoot, date, fileName, contents);
    const equalTime = new Date(Date.now() - STABILITY_DEFAULTS.minAgeMs - 5_000);
    await utimes(activePath, equalTime, equalTime);
    await utimes(archivedPath, equalTime, equalTime);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      archivedSessionsRoot: archivedRoot
    });
    const records = await source.collectRecordsByDate(date);

    assert.equal(records.length, 1);
    assert.equal(records[0]?.rootKind, "sessions");
    assert.equal(records[0]?.sessionId, "019cecd5-ae16-7113-98d3-add9f999a47a");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource prefers the fresher duplicate-root session copy", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dedupe-freshest-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const activePath = await writeSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "older active copy" } })
      ].join("")
    );
    const archivedPath = await writeSessionFile(
      archivedRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "newer archived copy" } })
      ].join("")
    );
    const newerTime = new Date(Date.now() - STABILITY_DEFAULTS.minAgeMs - 1_000);
    await utimes(archivedPath, newerTime, newerTime);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      archivedSessionsRoot: archivedRoot
    });
    const records = await source.collectRecordsByDate(date);

    assert.equal(records.length, 1);
    assert.equal(records[0]?.sessionPath, archivedPath);
    assert.equal(records[0]?.thread.messages[0]?.content, "newer archived copy");
    await import("node:fs/promises").then(({ unlink }) => unlink(activePath));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource deduplicates duplicate-root files before applying the parse budget", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-budget-dedupe-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "duplicate active copy" } })
      ].join("")
    );
    await writeSessionFile(
      archivedRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "duplicate archived copy" } })
      ].join("")
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T10-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T10:00:00.000Z", payload: { type: "user_message", message: "unique second session" } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      archivedSessionsRoot: archivedRoot
    });
    const records = await source.collectRecordsByDate(date, 2);

    assert.equal(records.length, 2);
    assert.deepEqual(records.map((record) => record.sessionId), [
      "019cecd5-ae16-7113-98d3-add9f999a47a",
      "019cecd5-ae16-7113-98d3-add9f999a47b"
    ]);
    assert.equal(records[1]?.thread.messages[0]?.content, "unique second session");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource preserves imported threads during unstable archive moves", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-unstable-archive-move-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const sessionPath = await writeSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "keep this thread during archive move" } })
      ].join("")
    );
    const archivedDir = join(archivedRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await mkdir(archivedDir, { recursive: true });
    const archivedPath = join(archivedDir, fileName);
    await import("node:fs/promises").then(({ rename }) => rename(sessionPath, archivedPath));
    await utimes(archivedPath, new Date(), new Date());

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      archivedSessionsRoot: archivedRoot,
      knownStatesByPath: new Map([[
        sessionPath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath,
          date,
          fileSize: 123,
          fileMtimeMs: 456,
          contentHash: "cached-hash",
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached archive move thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "cached archive move" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.title, "Cached archive move thread");
    assert.equal(records[0]?.sessionPath, sessionPath);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource returns unstable cached sessions as placeholders", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-unstable-cached-placeholder-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await mkdir(dirPath, { recursive: true });
    const sessionPath = join(dirPath, "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl");
    await writeFile(
      sessionPath,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "active unstable session" } })
      ].join(""),
      "utf8"
    );

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        sessionPath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath,
          date,
          fileSize: 123,
          fileMtimeMs: 456,
          contentHash: "cached-hash",
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached unstable thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "cached unstable thread" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.source, "codex-local-session-placeholder");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource prefers a stable duplicate-root file over a fresher unstable copy", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-dedupe-stable-first-"));
  const sessionsRoot = join(workspace, "sessions");
  const archivedRoot = join(workspace, "archived_sessions");
  const date = "2026-04-08";
  const fileName = "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl";

  try {
    const activePath = await writeSessionFile(
      sessionsRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "unstable active copy" } })
      ].join("")
    );
    const archivedPath = await writeSessionFile(
      archivedRoot,
      date,
      fileName,
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "stable archived copy" } })
      ].join("")
    );
    await utimes(activePath, new Date(), new Date());

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      archivedSessionsRoot: archivedRoot
    });
    const records = await source.collectRecordsByDate(date);

    assert.equal(records.length, 1);
    assert.equal(records[0]?.sessionPath, archivedPath);
    assert.equal(records[0]?.thread.messages[0]?.content, "stable archived copy");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource keeps deferred same-day sessions after the cutoff in limited runs", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-deferred-cutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T13-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: localWallClockIso(date, 13), payload: { type: "user_message", message: "first new same-day session" } })
      ].join("")
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T14-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: localWallClockIso(date, 14), payload: { type: "user_message", message: "deferred new same-day session" } })
      ].join("")
    );
    const cutoffCreatedAt = localWallClockIso(date, 12);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt,
        setAt: cutoffCreatedAt
      }
    });
    const records = await source.collectRecordsByDate(date, 1);

    assert.equal(records.length, 2);
    assert.deepEqual(records.map((record) => record.sessionId), [
      "019cecd5-ae16-7113-98d3-add9f999a47a",
      "019cecd5-ae16-7113-98d3-add9f999a47b"
    ]);
    assert.equal(records[1]?.thread.createdAt, localWallClockIso(date, 14));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource collectByDate omits placeholder-only deferred sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-collect-placeholders-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await mkdir(dirPath, { recursive: true });
    await writeFile(
      join(dirPath, "rollout-2026-04-08T13-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl"),
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T13:00:00.000Z", payload: { type: "user_message", message: "unstable unseen same-day session" } })
      ].join(""),
      "utf8"
    );
    const cutoffCreatedAt = localWallClockIso(date, 12);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt,
        setAt: cutoffCreatedAt
      }
    });
    const threads = await source.collectByDate(date);

    assert.equal(threads.length, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource excludes unstable same-day files that predate the cutoff", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-unstable-precutoff-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const dirPath = join(sessionsRoot, date.slice(0, 4), date.slice(5, 7), date.slice(8, 10));
    await mkdir(dirPath, { recursive: true });
    await writeFile(
      join(dirPath, "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl"),
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "old unstable same-day session" } })
      ].join(""),
      "utf8"
    );
    const cutoffCreatedAt = localWallClockIso(date, 12);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt,
        setAt: cutoffCreatedAt
      }
    });
    const records = await source.collectRecordsByDate(date);

    assert.equal(records.length, 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource does not spend the parse budget on filtered same-day sessions", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-budget-filtered-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "filtered by cutoff" } })
      ].join("")
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T13-00-00-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47b" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T13:00:00.000Z", payload: { type: "user_message", message: "should still be parsed" } })
      ].join("")
    );

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      baseline: {
        mode: "start_from_now",
        effectiveFrom: date,
        cutoffCreatedAt: "2026-04-08T12:00:00.000Z",
        setAt: "2026-04-08T12:00:00.000Z"
      }
    });
    const records = await source.collectRecordsByDate(date, 1);

    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.messages[0]?.content, "should still be parsed");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource keeps cached pre-baseline records instead of exposing an empty day", async () => {
  const source = new LocalSessionThreadSource({
    sessionsRoot: "unused",
    baseline: {
      mode: "start_from_now",
      effectiveFrom: "2026-04-10",
      cutoffCreatedAt: "2026-04-10T12:00:00.000Z",
      setAt: "2026-04-10T12:00:00.000Z"
    },
    knownStatesByPath: new Map([[
      "C:\\temp\\legacy.jsonl",
      {
        sessionId: "legacy-thread",
        threadId: "legacy-thread",
        rootKind: "sessions",
        sessionPath: "C:\\temp\\legacy.jsonl",
        date: "2026-04-08",
        fileSize: 100,
        fileMtimeMs: 1,
        contentHash: "legacy-hash",
        firstSeenAt: "2026-04-08T09:00:00.000Z",
        lastSeenAt: "2026-04-08T09:00:00.000Z",
        importedAt: "2026-04-08T09:00:00.000Z"
      }
    ]]),
    cachedThreadsById: new Map([[
      "legacy-thread",
      {
        threadId: "legacy-thread",
        title: "Legacy cached thread",
        createdAt: "2026-04-08T09:00:00.000Z",
        date: "2026-04-08",
        source: "codex-local-session",
        messages: [{ role: "user", content: "legacy cached thread" }]
      }
    ]])
  });

  const records = await source.collectRecordsByDate("2026-04-08");
  assert.equal(records.length, 1);
  assert.equal(records[0]?.thread.threadId, "legacy-thread");
});

test("discoverSessionFilesByDate ignores files removed during discovery", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-discovery-race-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const disappearingPath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      line({ type: "event_msg", payload: { type: "user_message", message: "may disappear" } })
    );
    await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-01-019cecd5-ae16-7113-98d3-add9f999a47b.jsonl",
      line({ type: "event_msg", payload: { type: "user_message", message: "should remain" } })
    );

    const discoveryPromise = discoverSessionFilesByDate({ sessions: sessionsRoot }, date);
    await import("node:fs/promises").then(({ unlink }) => unlink(disappearingPath).catch(() => undefined));
    const files = await discoveryPromise;

    assert.ok(files.length >= 1);
    assert.ok(files.every((file) => file.sessionPath !== disappearingPath || file.stats.size > 0));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource reuses cached threads when file metadata is unchanged", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cache-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const filePath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "cached" } })
      ].join("")
    );
    const stats = await import("node:fs/promises").then(({ stat }) => stat(filePath));
    const { readSessionFile } = await import("../src/adapters/codex-local-source/session-reader.js");
    const sessionFile = await readSessionFile(filePath);
    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        filePath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath: filePath,
          date,
          fileSize: stats.size,
          fileMtimeMs: stats.mtimeMs,
          contentHash: sessionFile.contentHash,
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "cached" }]
        }
      ]])
    });

    const threads = await source.collectByDate(date);
    assert.equal(threads.length, 1);
    assert.equal(threads[0]?.title, "Cached thread");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource reuses cached threads when unchanged metadata cannot be reread", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cache-corrupt-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const filePath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "cached before corruption" } })
      ].join("")
    );
    const { stat } = await import("node:fs/promises");
    const stats = await stat(filePath);
    const { readSessionFile } = await import("../src/adapters/codex-local-source/session-reader.js");
    const sessionFile = await readSessionFile(filePath);
    await writeFile(filePath, "{ bad json }\n".padEnd(Number(stats.size), " "), "utf8");
    await utimes(filePath, new Date(stats.mtimeMs), new Date(stats.mtimeMs));

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        filePath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath: filePath,
          date,
          fileSize: stats.size,
          fileMtimeMs: stats.mtimeMs,
          contentHash: sessionFile.contentHash,
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached corrupt thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "cached before corruption" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.title, "Cached corrupt thread");
    assert.equal(records[0]?.isCachedReuse, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource preserves cached known threads when changed files cannot be reread", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cache-changed-corrupt-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const filePath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "cached before rewrite" } })
      ].join("")
    );
    const { stat } = await import("node:fs/promises");
    const initialStats = await stat(filePath);
    const { readSessionFile } = await import("../src/adapters/codex-local-source/session-reader.js");
    const sessionFile = await readSessionFile(filePath);
    await writeFile(filePath, "{ bad json }\n", "utf8");
    const stableTime = new Date(Date.now() - STABILITY_DEFAULTS.minAgeMs - 5_000);
    await utimes(filePath, stableTime, stableTime);

    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        filePath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath: filePath,
          date,
          fileSize: initialStats.size,
          fileMtimeMs: initialStats.mtimeMs,
          contentHash: sessionFile.contentHash,
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached changed corrupt thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "cached before rewrite" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.title, "Cached changed corrupt thread");
    assert.equal(records[0]?.isCachedReuse, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource ignores non-local cached rows when metadata is unchanged", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cache-nonlocal-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const filePath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "real local session" } })
      ].join("")
    );
    const stats = await import("node:fs/promises").then(({ stat }) => stat(filePath));
    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        filePath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath: filePath,
          date,
          fileSize: stats.size,
          fileMtimeMs: stats.mtimeMs,
          contentHash: "cached",
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Legacy cached thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-export",
          messages: [{ role: "user", content: "stale legacy content" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.source, "codex-local-session");
    assert.equal(records[0]?.thread.messages[0]?.content, "real local session");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("LocalSessionThreadSource re-parses unchanged-metadata files when the stored content hash no longer matches", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-local-cache-hash-mismatch-"));
  const sessionsRoot = join(workspace, "sessions");
  const date = "2026-04-08";

  try {
    const filePath = await writeSessionFile(
      sessionsRoot,
      date,
      "rollout-2026-04-08T09-00-00-019cecd5-ae16-7113-98d3-add9f999a47a.jsonl",
      [
        line({ type: "session_meta", payload: { id: "019cecd5-ae16-7113-98d3-add9f999a47a" } }),
        line({ type: "event_msg", timestamp: "2026-04-08T09:00:00.000Z", payload: { type: "user_message", message: "updated local content" } })
      ].join("")
    );
    const stats = await import("node:fs/promises").then(({ stat }) => stat(filePath));
    const source = new LocalSessionThreadSource({
      sessionsRoot,
      knownStatesByPath: new Map([[
        filePath,
        {
          sessionId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          rootKind: "sessions",
          sessionPath: filePath,
          date,
          fileSize: stats.size,
          fileMtimeMs: stats.mtimeMs,
          contentHash: "stale-hash",
          firstSeenAt: "2026-04-08T09:00:00.000Z",
          lastSeenAt: "2026-04-08T09:00:00.000Z",
          importedAt: "2026-04-08T09:00:00.000Z"
        }
      ]]),
      cachedThreadsById: new Map([[
        "019cecd5-ae16-7113-98d3-add9f999a47a",
        {
          threadId: "019cecd5-ae16-7113-98d3-add9f999a47a",
          title: "Cached thread",
          createdAt: "2026-04-08T09:00:00.000Z",
          date,
          source: "codex-local-session",
          messages: [{ role: "user", content: "stale cached content" }]
        }
      ]])
    });

    const records = await source.collectRecordsByDate(date);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.thread.source, "codex-local-session");
    assert.equal(records[0]?.thread.messages[0]?.content, "updated local content");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
