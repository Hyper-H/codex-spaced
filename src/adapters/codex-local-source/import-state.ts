import { LocalSessionBaseline, LocalSessionImportState, nowIso } from "../../core/domain.js";
import { LocalSessionThreadRecord } from "../../core/contracts.js";

export function buildLocalSessionImportStates(records: LocalSessionThreadRecord[], importedAt = nowIso()): LocalSessionImportState[] {
  return records.map((record) => ({
    sessionId: record.sessionId,
    threadId: record.thread.threadId,
    rootKind: record.rootKind,
    sessionPath: record.sessionPath,
    date: record.thread.date,
    fileSize: record.fileSize,
    fileMtimeMs: record.fileMtimeMs,
    contentHash: record.contentHash,
    firstSeenAt: importedAt,
    lastSeenAt: importedAt,
    importedAt
  }));
}

export function createStartFromNowBaseline(date: string, setAt = nowIso()): LocalSessionBaseline {
  return {
    mode: "start_from_now",
    effectiveFrom: date,
    cutoffCreatedAt: setAt,
    setAt
  };
}

export function createHistoryImportBaseline(date: string, setAt = nowIso(), cutoffCreatedAt: string | null = null): LocalSessionBaseline {
  return {
    mode: "history_import",
    effectiveFrom: date,
    cutoffCreatedAt,
    setAt
  };
}
