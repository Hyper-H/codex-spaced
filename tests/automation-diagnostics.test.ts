import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runAutomationCommand } from "../src/host/automation/shared.js";

test("automation failure artifact uses the shared snake_case debug schema", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "codex-recall-automation-fail-"));
  const fixturePath = join(workspace, "bad-fixture.json");
  const dbPath = join(workspace, "test.db");
  const outputDir = join(workspace, "out");
  const artifactPath = join(workspace, "automation.json");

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
      () =>
        runAutomationCommand(
          ["run", "daily", "--date", "2026-04-03", "--input", fixturePath, "--db", dbPath, "--output-dir", outputDir, "--debug"],
          artifactPath
        )
    );

    const payload = JSON.parse(await readFile(artifactPath, "utf8")) as {
      error: string;
      debug: Record<string, unknown>;
    };
    assert.equal(payload.debug.command, "run daily");
    assert.ok(typeof payload.debug.stage === "string" && String(payload.debug.stage).length > 0);
    assert.match(String(payload.debug.input_path ?? ""), /bad-fixture\.json$/);
    assert.match(String(payload.debug.db_path ?? ""), /test\.db$/);
    assert.match(String(payload.debug.output_dir ?? ""), /out$/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
