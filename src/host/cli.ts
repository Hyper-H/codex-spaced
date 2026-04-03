import { Card, DailySummary, assertValidDate } from "../core/domain.js";
import { createRuntime, defaultPaths } from "./runtime.js";
import { serializeCard, serializeDailyRun, serializeExtraction, serializeReviewQueue, serializeSummary, serializeThread } from "./serializers.js";
import { pathToFileURL } from "node:url";
import { CliExecutionError, serializeCliError } from "./errors.js";

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

const COMMAND_FLAGS: Record<string, string[]> = {
  "collect": ["date", "input", "db", "output-dir", "dry-run", "debug", "force", "limit"],
  "extract": ["date", "db", "output-dir", "dry-run", "debug", "force", "limit"],
  "summarize": ["date", "db", "output-dir", "dry-run", "debug", "force"],
  "cards generate": ["date", "db", "output-dir", "dry-run", "debug", "force"],
  "review schedule": ["date", "db", "debug", "limit"],
  "review grade": ["date", "db", "card-id", "grade", "debug"],
  "notion sync": ["date", "db", "output-dir", "dry-run", "debug"],
  "run daily": ["date", "input", "db", "output-dir", "dry-run", "debug", "force", "limit"],
  "run review": ["date", "db", "debug", "limit"]
};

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

function commandKey(positional: string[]): string {
  return positional.slice(0, 2).join(" ").trim();
}

function assertKnownFlags(command: string, flags: ParsedArgs["flags"]): void {
  const allowed = COMMAND_FLAGS[command];
  if (!allowed) {
    throw new Error(`Unsupported command: ${command}`);
  }

  const unknown = Object.keys(flags).filter((flag) => !allowed.includes(flag));
  if (unknown.length > 0) {
    throw new Error(`Unsupported flag(s) for ${command}: ${unknown.join(", ")}`);
  }
}

function requireStringFlag(flags: ParsedArgs["flags"], key: string): string {
  const value = flags[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required flag --${key}.`);
  }
  return value;
}

function optionalNumberFlag(flags: ParsedArgs["flags"], key: string): number | undefined {
  const value = flags[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Flag --${key} must be a positive integer.`);
  }
  return parsed;
}

function booleanFlag(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true;
}

function printJson(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function withDebug<T>(
  payload: T,
  enabled: boolean,
  meta: {
    command: string;
    date: string;
    inputPath: string;
    dbPath: string;
    outputDir: string;
    dryRun: boolean;
    force: boolean;
    limit?: number;
  } & Record<string, unknown>
) {
  if (!enabled) {
    return payload;
  }

  return {
    result: payload,
    debug: {
      command: meta.command,
      date: meta.date,
      input_path: meta.inputPath,
      db_path: meta.dbPath,
      output_dir: meta.outputDir,
      dry_run: meta.dryRun,
      force: meta.force,
      limit: meta.limit ?? null,
      ...Object.fromEntries(
        Object.entries(meta).filter(([key]) => !["command", "date", "inputPath", "dbPath", "outputDir", "dryRun", "force", "limit"].includes(key))
      )
    }
  };
}

function buildPipelineOptions(date: string, parsed: ParsedArgs["flags"]) {
  const limit = optionalNumberFlag(parsed, "limit");
  return {
    date,
    dryRun: booleanFlag(parsed, "dry-run"),
    force: booleanFlag(parsed, "force"),
    debug: booleanFlag(parsed, "debug"),
    ...(typeof limit === "number" ? { limit } : {})
  };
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
    "  codex-recall review grade --date YYYY-MM-DD --card-id ID --grade good|easy|hard|forgot",
    "  codex-recall notion sync --date YYYY-MM-DD [--dry-run]",
    "  codex-recall run daily --date YYYY-MM-DD",
    "  codex-recall run review --date YYYY-MM-DD"
  ].join("\n");
}

export async function executeCli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  const parsed = parseArgs(argv);
  if (parsed.positional.length === 0 || parsed.positional[0] === "help") {
    return help();
  }

  const command = commandKey(parsed.positional);
  assertKnownFlags(command, parsed.flags);

  const date = requireStringFlag(parsed.flags, "date");
  assertValidDate(date);

  const paths = defaultPaths(date, parsed.flags);
  const runtime = createRuntime(paths, env);
  const app = runtime.app;
  const pipelineOptions = buildPipelineOptions(date, parsed.flags);
  const debugEnabled = booleanFlag(parsed.flags, "debug");
  const debugMeta = {
    command,
    date,
    inputPath: paths.inputPath,
    dbPath: paths.dbPath,
    outputDir: paths.outputDir,
    dryRun: pipelineOptions.dryRun,
    force: pipelineOptions.force,
    ...(typeof pipelineOptions.limit === "number" ? { limit: pipelineOptions.limit } : {})
  };
  let stage = command.split(" ")[0];
  const counts: Record<string, number> = {};

  try {
    if (command === "collect") {
      const threads = await app.collect(pipelineOptions);
      counts.threads_collected = threads.length;
      return withDebug(threads.map(serializeThread), debugEnabled, {
        ...debugMeta,
        ...counts
      });
    }

    if (command === "extract") {
      const extractions = await app.extract(pipelineOptions);
      counts.extractions_generated = extractions.length;
      return withDebug(extractions.map(serializeExtraction), debugEnabled, {
        ...debugMeta,
        ...counts
      });
    }

    if (command === "summarize") {
      const summary = await app.summarize(pipelineOptions);
      return withDebug(summary ? serializeSummary(summary) : null, debugEnabled, {
        ...debugMeta,
        summary_retained: summary !== null
      });
    }

    if (command === "cards generate") {
      stage = "cards";
      const cards = await app.cards(pipelineOptions);
      counts.cards_generated = cards.length;
      return withDebug(cards.map(serializeCard), debugEnabled, {
        ...debugMeta,
        ...counts
      });
    }

    if (command === "review schedule") {
      stage = "review";
      const queue = serializeReviewQueue(app.reviewQueue(date));
      return withDebug(queue, debugEnabled, {
        ...debugMeta,
        due_cards_count: queue.due_cards.length
      });
    }

    if (command === "review grade") {
      stage = "review";
      const cardId = requireStringFlag(parsed.flags, "card-id");
      const grade = requireStringFlag(parsed.flags, "grade") as Card["difficulty"];
      if (!["good", "easy", "hard", "forgot"].includes(grade)) {
        throw new Error(`Unsupported grade: ${grade}`);
      }

      const result = app.gradeReview(date, cardId, grade);
      return withDebug({
        card_id: result.cardId,
        grade: result.grade,
        next_stage: result.nextStage,
        next_review_at: result.nextReviewAt,
        review_history: result.history.map((entry) => ({
          card_id: entry.cardId,
          reviewed_on: entry.reviewedOn,
          previous_stage: entry.previousStage,
          next_stage: entry.nextStage,
          grade: entry.grade,
          previous_next_review_at: entry.previousNextReviewAt,
          next_review_at: entry.nextReviewAt,
          recorded_at: entry.recordedAt
        }))
      }, debugEnabled, {
        ...debugMeta,
        review_history_count: result.history.length
      });
    }

    if (command === "notion sync") {
      stage = "sync";
      const report = await app.sync(date, booleanFlag(parsed.flags, "dry-run"));
      return withDebug({
        status: report.status,
        items: report.items.map((item) => ({
          entity_type: item.entityType,
          entity_id: item.entityId,
          remote_id: item.remoteId,
          payload:
            item.entityType === "daily_summary"
              ? serializeSummary(item.payload as DailySummary)
              : serializeCard(item.payload as Card),
          result: item.result ?? null,
          error: item.error ?? null
        }))
      }, debugEnabled, {
        ...debugMeta,
        sync_candidate_count: report.items.length,
        sync_status: report.status
      });
    }

    if (command === "run daily") {
      stage = "collect";
      const threads = await app.collect(pipelineOptions);
      counts.threads_collected = threads.length;
      stage = "extract";
      const extractions = await app.extract(pipelineOptions);
      counts.extractions_generated = extractions.length;
      stage = "summarize";
      const summary = await app.summarize(pipelineOptions);
      stage = "cards";
      const cards = await app.cards(pipelineOptions);
      counts.cards_generated = cards.length;
      stage = "sync";
      const sync = pipelineOptions.dryRun ? null : await app.sync(date, pipelineOptions.dryRun);
      const result = {
        threadsCollected: threads.length,
        extractionsGenerated: extractions.length,
        cardsGenerated: cards.length,
        summary,
        sync
      };
      return withDebug({
        ...serializeDailyRun(result),
        sync: result.sync
          ? {
              status: result.sync.status,
              items: result.sync.items.map((item) => ({
                entity_type: item.entityType,
                entity_id: item.entityId,
                remote_id: item.remoteId,
                result: item.result ?? null,
                error: item.error ?? null
              }))
            }
          : null
      }, debugEnabled, {
        ...debugMeta,
        ...counts,
        sync_status: result.sync?.status ?? null
      });
    }

    if (command === "run review") {
      stage = "review";
      const queue = serializeReviewQueue(app.reviewQueue(date));
      return withDebug(queue, debugEnabled, {
        ...debugMeta,
        due_cards_count: queue.due_cards.length
      });
    }

    throw new Error(`Unsupported command: ${parsed.positional.join(" ")}`);
  } catch (error) {
    throw new CliExecutionError(
      error instanceof Error ? error.message : String(error),
      {
        ...debugMeta,
        stage: typeof stage === "string" ? stage : "unknown",
        counts
      }
    );
  } finally {
    runtime.close();
  }
}

async function main(): Promise<void> {
  const result = await executeCli(process.argv.slice(2), process.env);
  if (typeof result === "string") {
    process.stdout.write(`${result}\n`);
    return;
  }
  printJson(result);
}

const isEntryPoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  main().catch((error) => {
    if (process.argv.includes("--debug")) {
      process.stderr.write(`${JSON.stringify(serializeCliError(error, process.argv.slice(2)), null, 2)}\n`);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
    }
    process.exitCode = 1;
  });
}
