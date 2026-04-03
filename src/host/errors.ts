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

export function serializeCliError(error: unknown, argv: string[]): { error: string; debug: CliErrorContext } {
  if (error instanceof CliExecutionError) {
    return {
      error: error.message,
      debug: {
        ...error.context,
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
