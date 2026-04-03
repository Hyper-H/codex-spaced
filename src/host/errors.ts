export interface CliErrorContext {
  command: string;
  date?: string;
  stage: string;
  inputPath?: string;
  dbPath?: string;
  outputDir?: string;
  dryRun?: boolean;
  force?: boolean;
  limit?: number;
  counts?: Record<string, number>;
  argv?: string[];
}

export class CliExecutionError extends Error {
  constructor(message: string, public readonly context: CliErrorContext) {
    super(message);
    this.name = "CliExecutionError";
  }
}

export function serializeCliError(error: unknown, argv: string[]): { error: string; debug: Record<string, unknown> } {
  if (error instanceof CliExecutionError) {
    const counts = error.context.counts ?? {};
    return {
      error: error.message,
      debug: {
        command: error.context.command,
        date: error.context.date,
        stage: error.context.stage,
        input_path: error.context.inputPath,
        db_path: error.context.dbPath,
        output_dir: error.context.outputDir,
        dry_run: error.context.dryRun,
        force: error.context.force,
        limit: error.context.limit ?? null,
        ...counts,
        argv
      }
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  return {
    error: message,
    debug: {
      command: argv.slice(0, 2).filter((token) => !token.startsWith("--")).join(" ").trim() || "unknown",
      stage: "unknown",
      argv
    }
  };
}
