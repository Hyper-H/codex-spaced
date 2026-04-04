import { Card, DailySummary } from "../../core/domain.js";
import { NotionSyncAdapter, SyncResult } from "../../core/contracts.js";

interface NotionDatabaseResponse {
  properties?: Record<string, { type?: string; status?: { options?: Array<{ name?: string }> } }>;
}

interface NotionPageResponse {
  id: string;
}

export interface NotionConfig {
  apiKey: string;
  dailyDatabaseId: string;
  cardsDatabaseId: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

const DAILY_PROPERTIES = {
  Title: "title",
  Date: "date",
  Summary: "rich_text",
  Topics: "multi_select",
  "Key Learnings": "rich_text",
  "Threads Count": "number",
  "Generated At": "date"
} as const;

const CARD_PROPERTIES = {
  Title: "title",
  Question: "rich_text",
  Answer: "rich_text",
  "Key Points": "rich_text",
  Tags: "multi_select",
  "Source Thread ID": "rich_text",
  "Source Date": "date",
  "Review Stage": "number",
  "Last Reviewed At": "date",
  "Next Review At": "date",
  Difficulty: "select",
  Status: "status"
} as const;

function richText(content: string) {
  return [{ type: "text", text: { content: content.slice(0, 1900) } }];
}

export class NotionAdapter implements NotionSyncAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private schemaValidated = false;

  constructor(private readonly config: NotionConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.baseUrl = config.baseUrl ?? "https://api.notion.com/v1";
  }

  async validateSchemas(): Promise<void> {
    if (this.schemaValidated) {
      return;
    }

    await this.validateDatabase(this.config.dailyDatabaseId, DAILY_PROPERTIES);
    await this.validateDatabase(this.config.cardsDatabaseId, CARD_PROPERTIES);
    this.schemaValidated = true;
  }

  async syncDailySummary(summary: DailySummary, remoteId: string | null): Promise<SyncResult> {
    const body = {
      parent: { database_id: this.config.dailyDatabaseId },
      properties: {
        Title: { title: richText(summary.title) },
        Date: { date: { start: summary.date } },
        Summary: { rich_text: richText(summary.summary) },
        Topics: { multi_select: summary.topics.map((topic) => ({ name: topic })) },
        "Key Learnings": { rich_text: richText(summary.keyLearnings.join("\n")) },
        "Threads Count": { number: summary.threadsCount },
        "Generated At": { date: { start: summary.generatedAt } }
      }
    };

    return this.upsertPage(remoteId, body);
  }

  async syncCard(card: Card, remoteId: string | null): Promise<SyncResult> {
    const body = {
      parent: { database_id: this.config.cardsDatabaseId },
      properties: {
        Title: { title: richText(card.question) },
        Question: { rich_text: richText(card.question) },
        Answer: { rich_text: richText(card.answer) },
        "Key Points": { rich_text: richText(card.keyPoints.join("\n")) },
        Tags: { multi_select: card.tags.map((tag) => ({ name: tag })) },
        "Source Thread ID": { rich_text: richText(card.sourceThreadId) },
        "Source Date": { date: { start: card.firstLearnedAt } },
        "Review Stage": { number: card.reviewStage },
        "Last Reviewed At": card.lastReviewedAt ? { date: { start: card.lastReviewedAt } } : { date: null },
        "Next Review At": { date: { start: card.nextReviewAt } },
        Difficulty: { select: { name: card.difficulty } },
        Status: { status: { name: card.status === "active" ? "Active" : "Suspended" } }
      }
    };

    return this.upsertPage(remoteId, body);
  }

  async archiveEntry(remoteId: string): Promise<void> {
    await this.request(`/pages/${remoteId}`, "PATCH", {
      archived: true
    });
  }

  private async validateDatabase(databaseId: string, requiredProperties: Record<string, string>): Promise<void> {
    const response = await this.request<NotionDatabaseResponse>(`/databases/${databaseId}`, "GET");
    const properties = response.properties ?? {};
    const missing = Object.keys(requiredProperties).filter((property) => !(property in properties));
    if (missing.length > 0) {
      throw new Error(`Notion database ${databaseId} is missing properties: ${missing.join(", ")}`);
    }

    const wrongTypes = Object.entries(requiredProperties)
      .filter(([property, expectedType]) => properties[property]?.type !== expectedType)
      .map(([property, expectedType]) => `${property}=>${expectedType}`);
    if (wrongTypes.length > 0) {
      throw new Error(`Notion database ${databaseId} has incorrect property types: ${wrongTypes.join(", ")}`);
    }

    const statusProperty = properties.Status;
    if (requiredProperties.Status === "status") {
      const statusOptions = new Set((statusProperty?.status?.options ?? []).map((option) => option.name).filter(Boolean));
      const missingStatuses = ["Active", "Suspended"].filter((name) => !statusOptions.has(name));
      if (missingStatuses.length > 0) {
        throw new Error(`Notion database ${databaseId} is missing required status options: ${missingStatuses.join(", ")}`);
      }
    }

    const difficultyProperty = properties.Difficulty;
    if (requiredProperties.Difficulty === "select") {
      const difficultyOptions = new Set(((difficultyProperty as { select?: { options?: Array<{ name?: string }> } })?.select?.options ?? []).map((option) => option.name).filter(Boolean));
      const missingDifficultyOptions = ["good", "easy", "hard", "forgot"].filter((name) => !difficultyOptions.has(name));
      if (missingDifficultyOptions.length > 0) {
        throw new Error(`Notion database ${databaseId} is missing required difficulty options: ${missingDifficultyOptions.join(", ")}`);
      }
    }
  }

  private async upsertPage(remoteId: string | null, body: Record<string, unknown>): Promise<SyncResult> {
    if (remoteId) {
      const response = await this.request<NotionPageResponse>(`/pages/${remoteId}`, "PATCH", {
        properties: body.properties
      });
      return { remoteId: response.id };
    }

    const response = await this.request<NotionPageResponse>("/pages", "POST", body);
    return { remoteId: response.id };
  }

  private async request<T>(path: string, method: string, body?: unknown): Promise<T> {
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      }
    };

    if (body) {
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, init);

    if (!response.ok) {
      throw new Error(`Notion request failed (${response.status} ${response.statusText}) for ${path}`);
    }

    return (await response.json()) as T;
  }
}

export function getNotionConfigFromEnv(env: NodeJS.ProcessEnv): NotionConfig | null {
  const apiKey = env.NOTION_API_KEY;
  const dailyDatabaseId = env.NOTION_DAILY_DB_ID;
  const cardsDatabaseId = env.NOTION_CARDS_DB_ID;

  if (!apiKey || !dailyDatabaseId || !cardsDatabaseId) {
    return null;
  }

  return {
    apiKey,
    dailyDatabaseId,
    cardsDatabaseId
  };
}
