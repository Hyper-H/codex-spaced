import { Stats } from "node:fs";

export interface StabilityOptions {
  now?: number;
  minAgeMs?: number;
}

const DEFAULT_MIN_AGE_MS = 120_000;

export function isStableSessionFile(stats: Stats, options: StabilityOptions = {}): boolean {
  const now = options.now ?? Date.now();
  const minAgeMs = options.minAgeMs ?? DEFAULT_MIN_AGE_MS;

  if (!stats.isFile() || stats.size <= 0) {
    return false;
  }

  return now - stats.mtimeMs >= minAgeMs;
}

export const STABILITY_DEFAULTS = {
  minAgeMs: DEFAULT_MIN_AGE_MS
} as const;
