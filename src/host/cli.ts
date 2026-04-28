import { Card, DailyRunResult, DailySummary, assertValidDate, nowIso } from "../core/domain.js";
import { createRuntime, defaultPaths } from "./runtime.js";
import type { RuntimeSourceOptions } from "./runtime.js";
import {
  serializeCard,
  serializeDailyRun,
  serializeExtraction,
  serializeLocalSessionHistoryPreview,
  serializeReviewReminder,
  serializeSummary,
  serializeThread,
  serializeTodayDashboard
} from "./serializers.js";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { CliExecutionError, serializeCliError } from "./errors.js";
import { previewDailyPipeline } from "../core/pipeline.js";
import { JsonThreadSource } from "../adapters/codex-source/fixture-thread-source.js";
import { LocalSessionThreadSource } from "../adapters/codex-local-source/thread-source.js";
import { createStartFromNowBaseline } from "../adapters/codex-local-source/import-state.js";
import { localCalendarDate } from "../core/time.js";
import { RecallRepository } from "../core/contracts.js";
import { startTodayDashboardServer, writeTodayDashboardSnapshot } from "./dashboard/server.js";
import {
  buildLocalSessionOnboardingData,
  DEFAULT_ONBOARDING_HISTORY_WINDOW_DAYS,
  enumerateDates,
  persistLocalSessionBaseline,
  previewLocalSessionDay,
  previewLocalSessionHistory,
  updateHistoryImportBaseline,
  updateHistoryImportBaselineForDates
} from "./local-session.js";

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

const COMMAND_FLAGS: Record<string, string[]> = {
  "collect": ["date", "input", "db", "output-dir", "dry-run", "debug", "force", "limit", "sessions-root", "archived-sessions-root"],
  "extract": ["date", "db", "output-dir", "dry-run", "debug", "force", "limit", "sessions-root", "archived-sessions-root"],
  "summarize": ["date", "db", "output-dir", "dry-run", "debug", "force", "sessions-root", "archived-sessions-root"],
  "cards generate": ["date", "db", "output-dir", "dry-run", "debug", "force", "sessions-root", "archived-sessions-root"],
  "anki sync": ["date", "db", "output-dir", "dry-run", "debug", "sessions-root", "archived-sessions-root"],
  "review remind": ["date", "db", "debug", "limit", "sessions-root", "archived-sessions-root"],
  "dashboard today": ["date", "db", "output-dir", "debug", "limit", "serve", "sessions-root", "archived-sessions-root"],
  "notion sync": ["date", "db", "output-dir", "dry-run", "debug", "sessions-root", "archived-sessions-root"],
  "run daily": ["date", "input", "db", "output-dir", "dry-run", "debug", "force", "limit", "sessions-root", "archived-sessions-root"],
  "run review": ["date", "db", "debug", "limit", "sessions-root", "archived-sessions-root"],
  "import local": ["date", "db", "output-dir", "dry-run", "debug", "force", "limit", "sessions-root", "archived-sessions-root"],
  "import history": ["from", "to", "db", "output-dir", "dry-run", "debug", "force", "limit", "sessions-root", "archived-sessions-root"],
  "refresh today": ["db", "output-dir", "dry-run", "debug", "limit", "sessions-root", "archived-sessions-root"]
};
const BOOLEAN_FLAGS = new Set(["dry-run", "debug", "force", "serve"]);
const VALUE_FLAGS = new Set(["date", "from", "to", "input", "db", "output-dir", "limit", "sessions-root", "archived-sessions-root"]);

const COMMAND_POSITIONAL_LENGTH: Record<string, number> = {
  "collect": 1,
  "extract": 1,
  "summarize": 1,
  "cards generate": 2,
  "anki sync": 2,
  "review remind": 2,
  "dashboard today": 2,
  "notion sync": 2,
  "run daily": 2,
  "run review": 2,
  "import local": 2,
  "import history": 2,
  "refresh today": 2
};

function shouldPersistEmptyBaselineForCommand(command: string): boolean {
  return command === "collect" || command === "run daily" || command === "refresh today";
}

function refreshTodayRuntimeOptions(date: string): RuntimeSourceOptions {
  return { baselineDate: date, forceMode: true, persistEmptyBaseline: true };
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
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }

    const nextToken = argv[index + 1];
    if (VALUE_FLAGS.has(key)) {
      if (!nextToken || nextToken.startsWith("--")) {
        throw new Error(`Flag --${key} requires a value.`);
      }
      flags[key] = nextToken;
      index += 1;
      continue;
    }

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

function assertPositionalShape(command: string, positional: string[]): void {
  const expected = COMMAND_POSITIONAL_LENGTH[command];
  if (!expected) {
    return;
  }

  if (positional.length !== expected) {
    throw new Error(`Unexpected positional arguments for ${command}: ${positional.slice(expected).join(" ")}`);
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

function assertSuccessfulAnkiSync(
  report: { status: string; items: Array<Record<string, unknown>> },
  command: string
): void {
  if (report.status !== "failed") {
    return;
  }

  const firstFailed = report.items.find((item) => typeof item.error === "string" && item.error.length > 0);
  const firstMessage = typeof firstFailed?.error === "string" ? firstFailed.error : "Anki sync failed.";
  throw new Error(`${command} failed: ${firstMessage} (${report.items.length} item(s) failed).`);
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

function createPreviewSource(
  paths: ReturnType<typeof defaultPaths>,
  parsed: ParsedArgs["flags"],
  options: { allowHistory?: boolean; baselineDate?: string } = {}
) {
  if (typeof parsed.input === "string") {
    return new JsonThreadSource(paths.inputPath);
  }

  const requestedBaselineDate = options.baselineDate ?? localCalendarDate();
  const today = localCalendarDate();
  const baselineDate = requestedBaselineDate <= today ? requestedBaselineDate : today;
  const cutoffCreatedAt = baselineDate < today ? `${baselineDate}T00:00:00.000Z` : nowIso();
  return new LocalSessionThreadSource({
    sessionsRoot: paths.sessionsRoot,
    archivedSessionsRoot: paths.archivedSessionsRoot,
    baseline: options.allowHistory
      ? null
      : {
          mode: "start_from_now",
          effectiveFrom: baselineDate,
          cutoffCreatedAt,
          setAt: cutoffCreatedAt
        },
    allowHistory: options.allowHistory === true
  });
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
    "  codex-recall anki sync --date YYYY-MM-DD [--dry-run]",
    "  codex-recall review remind --date YYYY-MM-DD",
    "  codex-recall dashboard today --date YYYY-MM-DD",
    "  codex-recall notion sync --date YYYY-MM-DD [--dry-run]",
    "  codex-recall run daily --date YYYY-MM-DD",
    "  codex-recall import local --date YYYY-MM-DD",
    "  codex-recall import history --from YYYY-MM-DD --to YYYY-MM-DD [--dry-run]",
    "  codex-recall refresh today"
  ].join("\n");
}

function shouldRenderLocalSessionOnboarding(
  useJsonInput: boolean,
  repo: Pick<RecallRepository, "getLocalSessionBaseline" | "getLocalSessionSetupAcknowledged">
): boolean {
  if (useJsonInput) {
    return false;
  }
  const baseline = repo.getLocalSessionBaseline();
  if (baseline === null) {
    return true;
  }
  return !repo.getLocalSessionSetupAcknowledged();
}

export function acknowledgeDashboardStartFromNow(
  repo: RecallRepository,
  date = localCalendarDate()
): void {
  repo.setLocalSessionBaseline(createStartFromNowBaseline(date, nowIso()));
  repo.setLocalSessionSetupAcknowledged(true);
}

function completeHistoryImportSetup(
  repo: RecallRepository,
  dates: string[],
  acknowledgeSetup = true
): void {
  if (updateHistoryImportBaselineForDates(repo, dates) !== null) {
    if (acknowledgeSetup) {
      repo.setLocalSessionSetupAcknowledged(true);
    }
  }
}

function isCompletedLocalSessionImport(repo: RecallRepository, date: string, result: DailyRunResult): boolean {
  return !result.partialRefresh && repo.listLocalSessionImportStatesByDate(date).length > 0;
}

export async function importDashboardHistorySelection(
  paths: ReturnType<typeof defaultPaths>,
  env: NodeJS.ProcessEnv,
  selectedDates: string[]
): Promise<void> {
  const dates = [...new Set(selectedDates)].sort();
  if (dates.length === 0) {
    return;
  }

  const actionRuntime = createRuntime(paths, env, {
    allowHistory: true,
    forceMode: false,
    ...(dates[0] ? { baselineDate: dates[0] } : {})
  });

  try {
    let hasPartialRefresh = false;
    const importedDates: string[] = [];
    for (const selectedDate of dates) {
      const result = await actionRuntime.app.runDaily({
        date: selectedDate,
        dryRun: false,
        force: false,
        debug: false
      });
      hasPartialRefresh = hasPartialRefresh || Boolean(result.partialRefresh);
      if (!result.partialRefresh) {
        importedDates.push(selectedDate);
      }
      if (result.ankiSync) {
        try {
          assertSuccessfulAnkiSync(result.ankiSync, `dashboard import history ${selectedDate}`);
        } catch (error) {
          if (importedDates.length > 0) {
            completeHistoryImportSetup(actionRuntime.repo, importedDates, !hasPartialRefresh);
          }
          throw error;
        }
      }
    }
    if (importedDates.length > 0) {
      completeHistoryImportSetup(actionRuntime.repo, importedDates, !hasPartialRefresh);
    }
  } finally {
    actionRuntime.close();
  }
}

export async function refreshDashboardTodaySelection(
  paths: ReturnType<typeof defaultPaths>,
  env: NodeJS.ProcessEnv,
  date = localCalendarDate()
) {
  const actionRuntime = createRuntime(paths, env, refreshTodayRuntimeOptions(date));
  try {
    const result = await actionRuntime.app.runDaily({
      date,
      dryRun: false,
      force: true,
      debug: false
    });
    if (actionRuntime.localSessionBaseline !== null && actionRuntime.shouldPersistLocalSessionBaseline()) {
      persistLocalSessionBaseline(actionRuntime.repo, actionRuntime.localSessionBaseline, date);
    }
    if (!result.partialRefresh && result.threadsCollected > 0) {
      actionRuntime.repo.setLocalSessionSetupAcknowledged(true);
    }
    if (result.ankiSync) {
      assertSuccessfulAnkiSync(result.ankiSync, "dashboard refresh today");
    }
    return result;
  } finally {
    actionRuntime.close();
  }
}

export async function executeCli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  const parsed = parseArgs(argv);
  if (parsed.positional.length === 0 || parsed.positional[0] === "help") {
    return help();
  }

  const command = commandKey(parsed.positional);
  const debugEnabled = booleanFlag(parsed.flags, "debug");
  const previewDateCandidate =
    command === "refresh today"
      ? localCalendarDate()
      : typeof parsed.flags.date === "string"
        ? String(parsed.flags.date)
        : typeof parsed.flags.from === "string"
          ? String(parsed.flags.from)
          : "missing-date";
  const previewPaths = defaultPaths(previewDateCandidate, parsed.flags);
  let stage = "validation";
  const counts: Record<string, number> = {};
  let runtime: ReturnType<typeof createRuntime> | null = null;
  let keepRuntimeOpen = false;
  let debugMeta = {
    command,
    date: typeof parsed.flags.date === "string" ? String(parsed.flags.date) : undefined,
    inputPath: previewPaths.inputPath,
    dbPath: previewPaths.dbPath,
    outputDir: previewPaths.outputDir,
    dryRun: booleanFlag(parsed.flags, "dry-run"),
    force: booleanFlag(parsed.flags, "force")
  } as {
    command: string;
    date?: string;
    inputPath: string;
    dbPath: string;
    outputDir: string;
    dryRun: boolean;
    force: boolean;
    limit?: number;
  };

  try {
    assertKnownFlags(command, parsed.flags);
    assertPositionalShape(command, parsed.positional);
    const isHistoryCommand = command === "import history";
    const isRefreshToday = command === "refresh today";
    const from = isHistoryCommand ? requireStringFlag(parsed.flags, "from") : undefined;
    const to = isHistoryCommand ? requireStringFlag(parsed.flags, "to") : undefined;
    const date = isHistoryCommand
      ? from!
      : isRefreshToday
        ? localCalendarDate()
        : requireStringFlag(parsed.flags, "date");
    if (isHistoryCommand) {
      assertValidDate(from!);
      assertValidDate(to!);
      enumerateDates(from!, to!);
    } else {
      assertValidDate(date);
    }
    const paths = defaultPaths(isHistoryCommand ? from! : date, parsed.flags);
    const pipelineOptions = buildPipelineOptions(date, parsed.flags);
    const resolvedDebugMeta = {
      command,
      date: isHistoryCommand ? from! : date,
      inputPath: paths.inputPath,
      dbPath: paths.dbPath,
      outputDir: paths.outputDir,
      dryRun: pipelineOptions.dryRun,
      force: pipelineOptions.force,
      ...(typeof pipelineOptions.limit === "number" ? { limit: pipelineOptions.limit } : {})
    };

    if (command === "collect" && pipelineOptions.dryRun) {
      stage = "collect";
      const threads =
        existsSync(paths.dbPath)
          ? await (() => {
              runtime = createRuntime(paths, env, { baselineDate: date });
              return runtime.app.collect(pipelineOptions);
            })()
          : await (() => {
              const allThreads = createPreviewSource(paths, parsed.flags, { baselineDate: date }).collectByDate(date, pipelineOptions.limit);
              return allThreads.then((loaded) =>
                typeof pipelineOptions.limit === "number" ? loaded.slice(0, pipelineOptions.limit) : loaded
              );
            })();
      counts.threads_collected = threads.length;
      return withDebug(threads.map(serializeThread), debugEnabled, {
        ...resolvedDebugMeta,
        ...counts
      });
    }

    if ((command === "run daily" || command === "import local" || command === "refresh today") && pipelineOptions.dryRun && !existsSync(paths.dbPath)) {
      stage = "collect";
      const preview = await previewDailyPipeline(createPreviewSource(paths, parsed.flags, {
        allowHistory: command === "import local",
        baselineDate: date
      }), {
        date,
        ...(typeof pipelineOptions.limit === "number" ? { limit: pipelineOptions.limit } : {})
      });
      return withDebug({
        ...serializeDailyRun({
          threadsCollected: preview.threads.length,
          extractionsGenerated: preview.extractions.length,
          cardsGenerated: preview.cards.length,
          summary: preview.summary,
          partialRefresh: preview.partialRefresh,
          remainingThreadCount: preview.remainingThreadCount
        }),
        anki_sync: {
          status: "dry_run",
          items: preview.cards.map((card) => ({
            card_id: card.cardId,
            note_id: card.ankiNoteId ?? null,
            card_ids: card.ankiCardIds ?? [],
            result: null,
            error: null
          }))
        }
      }, debugEnabled, {
        ...resolvedDebugMeta,
        threads_collected: preview.threads.length,
        extractions_generated: preview.extractions.length,
        cards_generated: preview.cards.length,
        anki_sync_status: "dry_run"
      });
    }

    if ((command === "run daily" || command === "refresh today") && pipelineOptions.dryRun && existsSync(paths.dbPath) && !paths.useJsonInput) {
      stage = "collect";
      const preview = await previewLocalSessionDay(paths, date, {
        force: command === "refresh today" || pipelineOptions.force,
        ...(typeof pipelineOptions.limit === "number" ? { limit: pipelineOptions.limit } : {})
      });
      return withDebug({
        ...serializeDailyRun(preview),
        anki_sync: {
          status: "dry_run",
          items: (preview.ankiSync?.items ?? []).map((card: { cardId: string; noteId: string | null; cardIds: string[] }) => ({
            card_id: card.cardId,
            note_id: card.noteId ?? null,
            card_ids: card.cardIds ?? [],
            result: null,
            error: null
          }))
        }
      }, debugEnabled, {
        ...resolvedDebugMeta,
        threads_collected: preview.threadsCollected,
        extractions_generated: preview.extractionsGenerated,
        cards_generated: preview.cardsGenerated,
        anki_sync_status: "dry_run",
        partial_refresh: preview.partialRefresh ?? false,
        remaining_thread_count: preview.remainingThreadCount ?? 0
      });
    }

    if (command === "import local" && pipelineOptions.dryRun && existsSync(paths.dbPath)) {
      stage = "collect";
      const preview = await previewLocalSessionDay(paths, date, {
        allowHistory: true,
        force: pipelineOptions.force,
        ...(typeof pipelineOptions.limit === "number" ? { limit: pipelineOptions.limit } : {})
      });
      return withDebug({
        ...serializeDailyRun(preview),
        anki_sync: {
          status: "dry_run",
          items: (preview.ankiSync?.items ?? []).map((card: { cardId: string; noteId: string | null; cardIds: string[] }) => ({
            card_id: card.cardId,
            note_id: card.noteId ?? null,
            card_ids: card.cardIds ?? [],
            result: null,
            error: null
          }))
        }
      }, debugEnabled, {
        ...resolvedDebugMeta,
        import_mode: "single_day",
        threads_collected: preview.threadsCollected,
        extractions_generated: preview.extractionsGenerated,
        cards_generated: preview.cardsGenerated,
        anki_sync_status: "dry_run",
        partial_refresh: preview.partialRefresh ?? false,
        remaining_thread_count: preview.remainingThreadCount ?? 0
      });
    }

    if (command === "import history" && pipelineOptions.dryRun) {
      stage = "import history preview";
      const preview = await previewLocalSessionHistory(paths, from!, to!, pipelineOptions.limit);
      return withDebug(serializeLocalSessionHistoryPreview(preview), debugEnabled, {
        ...resolvedDebugMeta,
        date: from!,
        import_to: to!,
        preview_day_count: preview.totalDays,
        preview_thread_count: preview.totalThreads,
        preview_card_count: preview.totalEstimatedCards
      });
    }

    runtime = createRuntime(paths, env, {
      allowHistory: isHistoryCommand || command === "import local",
      baselineDate: date,
      forceMode: command === "refresh today" || pipelineOptions.force === true,
      persistEmptyBaseline: shouldPersistEmptyBaselineForCommand(command)
    });
    const app = runtime.app;
    const repo = runtime.repo;
    if (command === "collect") {
      stage = "collect";
      const threads = await app.collect(pipelineOptions);
      if (!paths.useJsonInput && runtime.localSessionBaseline !== null && runtime.shouldPersistLocalSessionBaseline()) {
        persistLocalSessionBaseline(repo, runtime.localSessionBaseline, date);
      }
      counts.threads_collected = threads.length;
      return withDebug(threads.map(serializeThread), debugEnabled, {
        ...resolvedDebugMeta,
        ...counts
      });
    }

    if (command === "extract") {
      stage = "extract";
      const extractions = await app.extract(pipelineOptions);
      counts.extractions_generated = extractions.length;
      return withDebug(extractions.map(serializeExtraction), debugEnabled, {
        ...resolvedDebugMeta,
        ...counts
      });
    }

    if (command === "summarize") {
      stage = "summarize";
      const summary = await app.summarize(pipelineOptions);
      return withDebug(summary ? serializeSummary(summary) : null, debugEnabled, {
        ...resolvedDebugMeta,
        summary_retained: summary !== null
      });
    }

    if (command === "cards generate") {
      stage = "cards";
      const cards = await app.cards(pipelineOptions);
      counts.cards_generated = cards.length;
      return withDebug(cards.map(serializeCard), debugEnabled, {
        ...resolvedDebugMeta,
        ...counts
      });
    }

    if (command === "anki sync") {
      stage = "anki sync";
      const report = await app.ankiSync(date, booleanFlag(parsed.flags, "dry-run"));
      assertSuccessfulAnkiSync(report, "anki sync");
      return withDebug({
        status: report.status,
        items: report.items.map((item) => ({
          card_id: item.cardId,
          note_id: item.noteId,
          card_ids: item.cardIds,
          result: item.result ?? null,
          error: item.error ?? null
        }))
      }, debugEnabled, {
        ...resolvedDebugMeta,
        anki_sync_candidate_count: report.items.length,
        anki_sync_status: report.status
      });
    }

    if (command === "review remind" || command === "run review") {
      stage = "review";
      const reminder = await app.reviewRemind(date, pipelineOptions.limit);
      return withDebug(serializeReviewReminder(reminder), debugEnabled, {
        ...resolvedDebugMeta,
        due_cards_count: reminder.dueCount
      });
    }

    if (command === "dashboard today") {
      stage = "dashboard";
      const loadDashboard = async (selectedDates: string[] = []) => {
        const dashboard = await app.todayDashboard(date, pipelineOptions.limit);
        if (shouldRenderLocalSessionOnboarding(paths.useJsonInput, repo)) {
          dashboard.onboarding = await buildLocalSessionOnboardingData(
            paths,
            repo,
            dashboard.reminder.error == null,
            DEFAULT_ONBOARDING_HISTORY_WINDOW_DAYS,
            selectedDates
          );
        }
        return dashboard;
      };
      if (booleanFlag(parsed.flags, "serve")) {
        runtime.close();
        runtime = null;
        keepRuntimeOpen = true;
        let interactiveDate = date;

        const loadInteractiveDashboard = async (selectedDates: string[] = []) => {
          const dashboardRuntime = createRuntime(paths, env, { baselineDate: interactiveDate });
          try {
            const dashboard = await dashboardRuntime.app.todayDashboard(interactiveDate, pipelineOptions.limit);
            if (shouldRenderLocalSessionOnboarding(paths.useJsonInput, dashboardRuntime.repo)) {
              dashboard.onboarding = await buildLocalSessionOnboardingData(
                paths,
                dashboardRuntime.repo,
                dashboard.reminder.error == null,
                DEFAULT_ONBOARDING_HISTORY_WINDOW_DAYS,
                selectedDates
              );
            }
            return dashboard;
          } finally {
            dashboardRuntime.close();
          }
        };

        const server = await startTodayDashboardServer({
          load: async (selectedDates) => loadInteractiveDashboard(selectedDates),
          startFromNow: async () => {
            interactiveDate = localCalendarDate();
            const baselineRuntime = createRuntime(paths, env, { baselineDate: interactiveDate });
            try {
              acknowledgeDashboardStartFromNow(baselineRuntime.repo, interactiveDate);
            } finally {
              baselineRuntime.close();
            }
          },
          importHistory: async (selectedDates) => importDashboardHistorySelection(paths, env, selectedDates),
          refreshToday: async () => {
            const refreshDate = localCalendarDate();
            interactiveDate = refreshDate;
            await refreshDashboardTodaySelection(paths, env, refreshDate);
          }
        });
        return withDebug({
          server_url: `http://127.0.0.1:${server.port}`,
          mode: "interactive_dashboard"
        }, debugEnabled, {
          ...resolvedDebugMeta,
          interactive_server_port: server.port
        });
      }
      const dashboard = await loadDashboard();
      const snapshotPath = await writeTodayDashboardSnapshot(paths.outputDir, dashboard);
      return withDebug({
        ...serializeTodayDashboard(dashboard),
        snapshot_path: snapshotPath
      }, debugEnabled, {
        ...resolvedDebugMeta,
        due_cards_count: dashboard.reminder.dueCount,
        new_cards_count: dashboard.newCards.length,
        onboarding_mode: dashboard.onboarding?.mode ?? null,
        snapshot_path: snapshotPath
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
          deleted: item.deleted,
          payload:
            item.deleted || item.payload === null
              ? null
              : item.entityType === "daily_summary"
                ? serializeSummary(item.payload as DailySummary)
                : serializeCard(item.payload as Card),
          result: "result" in item ? item.result ?? null : null,
          error: "error" in item ? item.error ?? null : null
        }))
      }, debugEnabled, {
        ...resolvedDebugMeta,
        sync_candidate_count: report.items.length,
        sync_status: report.status
      });
    }

    if (command === "run daily") {
      stage = "run daily";
      const result = await app.runDaily(pipelineOptions);
      if (!paths.useJsonInput && runtime.localSessionBaseline !== null && runtime.shouldPersistLocalSessionBaseline()) {
        persistLocalSessionBaseline(repo, runtime.localSessionBaseline, date);
      }
      if (!paths.useJsonInput && !result.partialRefresh && result.threadsCollected > 0) {
        repo.setLocalSessionSetupAcknowledged(true);
      }
      if (result.ankiSync) {
        assertSuccessfulAnkiSync(result.ankiSync, "run daily");
      }
      return withDebug({
        ...serializeDailyRun(result),
        anki_sync: result.ankiSync
          ? {
              status: result.ankiSync.status,
              items: result.ankiSync.items.map((item) => ({
                card_id: item.cardId,
                note_id: item.noteId,
                card_ids: item.cardIds,
                result: "result" in item ? item.result ?? null : null,
                error: "error" in item ? item.error ?? null : null
              }))
            }
          : null
      }, debugEnabled, {
        ...resolvedDebugMeta,
        threads_collected: result.threadsCollected,
        extractions_generated: result.extractionsGenerated,
        cards_generated: result.cardsGenerated,
        anki_sync_status: result.ankiSync?.status ?? null,
        partial_refresh: result.partialRefresh ?? false,
        remaining_thread_count: result.remainingThreadCount ?? 0
      });
    }

    if (command === "import local") {
      stage = "import local";
      const result = await app.runDaily(pipelineOptions);
      if (isCompletedLocalSessionImport(repo, date, result)) {
        updateHistoryImportBaseline(repo, date, date);
        repo.setLocalSessionSetupAcknowledged(true);
      }
      if (result.ankiSync) {
        assertSuccessfulAnkiSync(result.ankiSync, "import local");
      }
      return withDebug({
        ...serializeDailyRun(result),
        anki_sync: result.ankiSync
          ? {
              status: result.ankiSync.status,
              items: result.ankiSync.items.map((item) => ({
                card_id: item.cardId,
                note_id: item.noteId,
                card_ids: item.cardIds,
                result: "result" in item ? item.result ?? null : null,
                error: "error" in item ? item.error ?? null : null
              }))
            }
          : null
      }, debugEnabled, {
        ...resolvedDebugMeta,
        import_mode: "single_day",
        threads_collected: result.threadsCollected,
        extractions_generated: result.extractionsGenerated,
        cards_generated: result.cardsGenerated,
        anki_sync_status: result.ankiSync?.status ?? null,
        partial_refresh: result.partialRefresh ?? false,
        remaining_thread_count: result.remainingThreadCount ?? 0
      });
    }

    if (command === "import history") {
      stage = "import history";
      const days = [];
      let hasPartialRefresh = false;
      const importedDates: string[] = [];
      for (const historyDate of enumerateDates(from!, to!)) {
        const result = await app.runDaily({
          ...pipelineOptions,
          date: historyDate
        });
        hasPartialRefresh = hasPartialRefresh || Boolean(result.partialRefresh);
        if (isCompletedLocalSessionImport(repo, historyDate, result)) {
          importedDates.push(historyDate);
        }
        if (result.ankiSync) {
          try {
            assertSuccessfulAnkiSync(result.ankiSync, `import history ${historyDate}`);
          } catch (error) {
            if (importedDates.length > 0) {
              completeHistoryImportSetup(repo, importedDates, !hasPartialRefresh);
            }
            throw error;
          }
        }
        days.push({
          date: historyDate,
          ...serializeDailyRun(result),
          anki_sync_status: result.ankiSync?.status ?? null
        });
      }
      if (importedDates.length > 0) {
        completeHistoryImportSetup(repo, importedDates, !hasPartialRefresh);
      }
      return withDebug({
        from: from,
        to,
        days
      }, debugEnabled, {
        ...resolvedDebugMeta,
        date: from!,
        import_to: to!,
        imported_days: days.length,
        imported_threads: days.reduce((total, day) => total + Number(day.threads_collected ?? 0), 0),
        imported_cards: days.reduce((total, day) => total + Number(day.cards_generated ?? 0), 0),
        partial_refresh: hasPartialRefresh
      });
    }

    if (command === "refresh today") {
      stage = "refresh today";
      runtime.close();
      runtime = createRuntime(paths, env, refreshTodayRuntimeOptions(date));
      const result = await runtime.app.runDaily({
        ...pipelineOptions,
        date,
        force: true
      });
      if (runtime.localSessionBaseline !== null && runtime.shouldPersistLocalSessionBaseline()) {
        persistLocalSessionBaseline(runtime.repo, runtime.localSessionBaseline, date);
      }
      if (!paths.useJsonInput && isCompletedLocalSessionImport(runtime.repo, date, result)) {
        runtime.repo.setLocalSessionSetupAcknowledged(true);
      }
      if (result.ankiSync) {
        assertSuccessfulAnkiSync(result.ankiSync, "refresh today");
      }
      return withDebug({
        ...serializeDailyRun(result),
        anki_sync: result.ankiSync
          ? {
              status: result.ankiSync.status,
              items: result.ankiSync.items.map((item) => ({
                card_id: item.cardId,
                note_id: item.noteId,
                card_ids: item.cardIds,
                result: "result" in item ? item.result ?? null : null,
                error: "error" in item ? item.error ?? null : null
              }))
            }
          : null
      }, debugEnabled, {
        ...resolvedDebugMeta,
        date,
        refresh_today: true,
        threads_collected: result.threadsCollected,
        extractions_generated: result.extractionsGenerated,
        cards_generated: result.cardsGenerated,
        anki_sync_status: result.ankiSync?.status ?? null,
        partial_refresh: result.partialRefresh ?? false,
        remaining_thread_count: result.remainingThreadCount ?? 0
      });
    }

    throw new Error(`Unsupported command: ${parsed.positional.join(" ")}`);
  } catch (error) {
    throw new CliExecutionError(
      error instanceof Error ? error.message : String(error),
      {
        ...debugMeta,
        stage,
        counts
      }
    );
  } finally {
    if (!keepRuntimeOpen) {
      runtime?.close();
    }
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
