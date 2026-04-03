import { resolve } from "node:path";
import { openDatabase } from "../adapters/storage/sqlite/database.js";
import { SqliteRepository } from "../adapters/storage/sqlite/repository.js";
import { Card, assertValidDate } from "../core/domain.js";
import { buildReviewQueue, collectThreads, extractThreads, generateReviewCards, runDaily, summarizeThreads } from "../core/pipeline.js";
import { advanceStage, scheduleNextReview } from "../core/scheduler.js";

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token) {
      continue;
    }

    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }

    const key = token.slice(2);
    const nextToken = argv[index + 1];
    if (!nextToken || nextToken.startsWith("--")) {
      flags[key] = true;
      continue;
    }

    flags[key] = nextToken;
    index += 1;
  }

  return { positional, flags };
}

function requireStringFlag(flags: ParsedArgs["flags"], key: string, fallback?: string): string {
  const value = flags[key] ?? fallback;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required flag --${key}.`);
  }
  return value;
}

function booleanFlag(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true;
}

function resolvePaths(date: string, flags: ParsedArgs["flags"]) {
  const input = typeof flags.input === "string"
    ? String(flags.input)
    : resolve("data", "fixtures", `codex-export-${date}.json`);
  const db = typeof flags.db === "string"
    ? String(flags.db)
    : resolve("data", "cache", "codex-recall.db");
  const outputDir = typeof flags["output-dir"] === "string"
    ? String(flags["output-dir"])
    : resolve("data");

  return { input, db, outputDir };
}

function printJson(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function help(): string {
  return [
    "codex-recall",
    "",
    "Usage:",
    "  codex-recall collect --date YYYY-MM-DD [--input file] [--dry-run]",
    "  codex-recall extract --date YYYY-MM-DD",
    "  codex-recall summarize --date YYYY-MM-DD",
    "  codex-recall cards generate --date YYYY-MM-DD",
    "  codex-recall review schedule --date YYYY-MM-DD",
    "  codex-recall review grade --card-id ID --grade good|easy|hard|forgot",
    "  codex-recall notion sync --date YYYY-MM-DD [--dry-run]",
    "  codex-recall run daily --date YYYY-MM-DD",
    "  codex-recall run review --date YYYY-MM-DD"
  ].join("\n");
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const [command, subcommand] = parsed.positional;

  if (!command || command === "help" || command === "--help") {
    process.stdout.write(`${help()}\n`);
    return;
  }

  const date =
    typeof parsed.flags.date === "string"
      ? String(parsed.flags.date)
      : new Date().toISOString().slice(0, 10);
  assertValidDate(date);

  const paths = resolvePaths(date, parsed.flags);
  const db = openDatabase(paths.db);
  const repo = new SqliteRepository(db);
  const options = {
    date,
    inputPath: paths.input,
    outputDir: paths.outputDir,
    dryRun: booleanFlag(parsed.flags, "dry-run")
  };

  try {
    if (command === "collect") {
      printJson(await collectThreads(repo, options));
      return;
    }

    if (command === "extract") {
      printJson(await extractThreads(repo, options));
      return;
    }

    if (command === "summarize") {
      printJson(await summarizeThreads(repo, options));
      return;
    }

    if (command === "cards" && subcommand === "generate") {
      printJson(await generateReviewCards(repo, options));
      return;
    }

    if (command === "review" && subcommand === "schedule") {
      printJson(buildReviewQueue(repo, date));
      return;
    }

    if (command === "review" && subcommand === "grade") {
      const cardId = requireStringFlag(parsed.flags, "card-id");
      const grade = requireStringFlag(parsed.flags, "grade") as Card["difficulty"];
      if (!["good", "easy", "hard", "forgot"].includes(grade)) {
        throw new Error(`Unsupported grade: ${grade}`);
      }

      const card = repo.listDueCards("9999-12-31").find((candidate) => candidate.cardId === cardId);
      if (!card) {
        throw new Error(`Card not found: ${cardId}`);
      }

      const nextStage = advanceStage(card.reviewStage, grade);
      repo.gradeCard(cardId, nextStage, scheduleNextReview(date, nextStage), grade);
      printJson({ cardId, grade, nextStage });
      return;
    }

    if (command === "notion" && subcommand === "sync") {
      const preview = repo.buildSyncPreview(date);
      printJson({
        mode: options.dryRun ? "dry-run" : "preview-only",
        note: "Remote Notion write adapter is not implemented yet; previewing local sync payloads only.",
        items: preview
      });
      return;
    }

    if (command === "run" && subcommand === "daily") {
      printJson(await runDaily(repo, options));
      return;
    }

    if (command === "run" && subcommand === "review") {
      printJson(buildReviewQueue(repo, date));
      return;
    }

    throw new Error(`Unsupported command: ${parsed.positional.join(" ")}`);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
