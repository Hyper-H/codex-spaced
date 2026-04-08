import { ThreadSource } from "../../core/contracts.js";
import { Thread, assertValidDate } from "../../core/domain.js";
import { DiscoveryOptions, discoverSessionFilesByDate } from "./session-discovery.js";
import { normalizeSessionThread } from "./session-normalizer.js";
import { readSessionEvents } from "./session-reader.js";

export interface LocalSessionSourceOptions extends DiscoveryOptions {
  sessionsRoot: string;
  archivedSessionsRoot?: string;
}

export class LocalSessionThreadSource implements ThreadSource {
  constructor(private readonly options: LocalSessionSourceOptions) {}

  async collectByDate(date: string, limit?: number): Promise<Thread[]> {
    assertValidDate(date);
    const roots = {
      sessions: this.options.sessionsRoot,
      ...(this.options.archivedSessionsRoot
        ? { archived_sessions: this.options.archivedSessionsRoot }
        : {})
    };
    const files = await discoverSessionFilesByDate(
      roots,
      date,
      this.options
    );
    const selectedFiles = typeof limit === "number" ? files.slice(0, limit) : files;
    const threads = await Promise.all(selectedFiles.map(async (file) => {
      const events = await readSessionEvents(file.sessionPath);
      return normalizeSessionThread(file.sessionPath, file.date, events);
    }));

    return threads.filter((thread): thread is Thread => thread !== null);
  }
}
