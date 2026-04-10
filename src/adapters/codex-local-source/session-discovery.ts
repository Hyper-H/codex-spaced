import { Dirent, Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { assertValidDate } from "../../core/domain.js";
import { StabilityOptions, isStableSessionFile } from "./file-stability.js";

export interface SessionFileRecord {
  rootKind: "sessions" | "archived_sessions";
  sessionPath: string;
  date: string;
  stats: Stats;
}

export interface DiscoveryOptions extends StabilityOptions {
  includeUnstable?: boolean;
}

function dateParts(date: string): [string, string, string] {
  assertValidDate(date);
  return [date.slice(0, 4), date.slice(5, 7), date.slice(8, 10)];
}

async function listJsonlFiles(dirPath: string): Promise<Dirent[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries.filter(
      (entry) => entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)
    );
  } catch (error) {
    const candidate = error as NodeJS.ErrnoException;
    if (candidate.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

export async function discoverSessionFilesByDate(
  roots: Partial<Record<SessionFileRecord["rootKind"], string>>,
  date: string,
  options: DiscoveryOptions = {}
): Promise<SessionFileRecord[]> {
  const [year, month, day] = dateParts(date);
  const includeUnstable = options.includeUnstable === true;
  const results: SessionFileRecord[] = [];

  for (const rootKind of ["sessions", "archived_sessions"] as const) {
    const rootPath = roots[rootKind];
    if (!rootPath) {
      continue;
    }

    const datePath = join(rootPath, year, month, day);
    const entries = await listJsonlFiles(datePath);

    for (const entry of entries) {
      const sessionPath = join(datePath, entry.name);
      let fileStats: Stats;
      try {
        fileStats = await stat(sessionPath);
      } catch (error) {
        const candidate = error as NodeJS.ErrnoException;
        if (candidate.code === "ENOENT") {
          continue;
        }
        throw error;
      }
      if (!includeUnstable && !isStableSessionFile(fileStats, options)) {
        continue;
      }
      results.push({
        rootKind,
        sessionPath,
        date,
        stats: fileStats
      });
    }
  }

  return results.sort((left, right) => left.sessionPath.localeCompare(right.sessionPath));
}
