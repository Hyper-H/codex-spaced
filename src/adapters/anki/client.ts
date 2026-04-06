import { AnkiSyncAdapter, AnkiSyncResult, DueReviewCardSnapshot } from "../../core/contracts.js";
import { Card } from "../../core/domain.js";
import { localCalendarDate } from "../../core/time.js";

interface AnkiResponse<T> {
  result: T;
  error: string | null;
}

interface NoteInfo {
  noteId?: number;
  cards?: number[];
  fields?: Record<string, { value?: string }>;
  tags?: string[];
}

interface CardInfo {
  cardId?: number;
  note?: number;
  deckName?: string;
  due?: number;
}

export interface AnkiConfig {
  baseUrl?: string;
  deckName?: string;
  modelName?: string;
  fetchImpl?: typeof fetch;
  todayDateProvider?: () => string;
}

const DEFAULT_ANKI_BASE_URL = "http://127.0.0.1:8765";
const DEFAULT_DECK_NAME = "Codex Recall";
const DEFAULT_MODEL_NAME = "Codex Recall Basic";
const REQUIRED_MODEL_FIELDS = [
  "Question",
  "Answer",
  "Key Points",
  "Source Thread IDs",
  "First Learned At",
  "Canonical Key"
] as const;

function encodeFieldValue(value: string): string {
  return value.trim();
}

function buildFieldPayload(card: Card) {
  return {
    Question: encodeFieldValue(card.question),
    Answer: encodeFieldValue(card.answer),
    "Key Points": encodeFieldValue(card.keyPoints.join("\n")),
    "Source Thread IDs": encodeFieldValue(card.sourceThreadIds.join(", ")),
    "First Learned At": encodeFieldValue(card.firstLearnedAt),
    "Canonical Key": encodeFieldValue(card.canonicalKey)
  };
}

function dateOrdinal(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

function buildDueQuery(deckName: string, date: string, todayDate: string): string {
  const todayOrdinal = dateOrdinal(todayDate);
  const requestedOrdinal = dateOrdinal(date);
  const offset = requestedOrdinal - todayOrdinal;
  if (offset <= 0) {
    return `deck:"${deckName}" is:due`;
  }
  return `deck:"${deckName}" prop:due<=${offset}`;
}

export class AnkiAdapter implements AnkiSyncAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly deckName: string;
  private readonly modelName: string;
  private readonly todayDateProvider: () => string;
  private validated = false;

  constructor(config: AnkiConfig = {}) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.baseUrl = config.baseUrl ?? DEFAULT_ANKI_BASE_URL;
    this.deckName = config.deckName ?? DEFAULT_DECK_NAME;
    this.modelName = config.modelName ?? DEFAULT_MODEL_NAME;
    this.todayDateProvider = config.todayDateProvider ?? (() => localCalendarDate());
  }

  async validateDeckAndModel(): Promise<void> {
    if (this.validated) {
      return;
    }

    const decks = await this.request<string[]>("deckNames");
    if (!decks.includes(this.deckName)) {
      throw new Error(`Anki deck not found: ${this.deckName}`);
    }

    const models = await this.request<string[]>("modelNames");
    if (!models.includes(this.modelName)) {
      throw new Error(`Anki note type not found: ${this.modelName}`);
    }

    const fields = await this.request<string[]>("modelFieldNames", {
      modelName: this.modelName
    });
    const missingFields = REQUIRED_MODEL_FIELDS.filter((field) => !fields.includes(field));
    if (missingFields.length > 0) {
      throw new Error(`Anki note type ${this.modelName} is missing required fields: ${missingFields.join(", ")}`);
    }

    this.validated = true;
  }

  getDeckName(): string {
    return this.deckName;
  }

  getTodayDate(): string {
    return this.todayDateProvider();
  }

  async syncCard(card: Card, remoteId: string | null): Promise<AnkiSyncResult> {
    await this.validateDeckAndModel();

    const fields = buildFieldPayload(card);
    let noteId: number | null = null;
    if (remoteId) {
      const parsedRemoteId = Number(remoteId);
      if (!Number.isInteger(parsedRemoteId) || parsedRemoteId <= 0) {
        throw new Error(`Invalid Anki note id: ${remoteId}`);
      }
      noteId = parsedRemoteId;
    }

    if (noteId) {
      await this.request<null>("updateNoteFields", {
        note: {
          id: noteId,
          fields
        }
      });
      await this.syncTags(noteId, card.tags);
    } else {
      noteId = await this.request<number>("addNote", {
        note: {
          deckName: this.deckName,
          modelName: this.modelName,
          fields,
          tags: card.tags,
          options: {
            allowDuplicate: false
          }
        }
      });
    }

    const syncedNoteId = noteId;
    if (!syncedNoteId) {
      throw new Error("Anki sync did not produce a note id.");
    }
    const noteInfo = await this.getNoteInfo(syncedNoteId);
    return {
      remoteId: String(syncedNoteId),
      cardIds: (noteInfo.cards ?? []).map((value) => String(value))
    };
  }

  async listDueCards(date: string, limit?: number): Promise<DueReviewCardSnapshot[]> {
    await this.validateDeckAndModel();

    const cardIds = await this.request<number[]>("findCards", {
      query: buildDueQuery(this.deckName, date, this.getTodayDate())
    });
    if (cardIds.length === 0) {
      return [];
    }

    const requestedCardIds = new Set(cardIds);
    const cardInfos = await this.request<CardInfo[]>("cardsInfo", {
      cards: cardIds
    });
    const noteIds = Array.from(new Set(cardInfos.map((info) => info.note).filter((value): value is number => typeof value === "number")));
    const noteInfos = noteIds.length > 0
      ? await this.request<NoteInfo[]>("notesInfo", { notes: noteIds })
      : [];
    const noteById = new Map(noteInfos.map((info) => [info.noteId, info]));

    const filteredCards = cardInfos.flatMap((info) => {
      const cardId = typeof info.cardId === "number" ? info.cardId : null;
      const noteId = typeof info.note === "number" ? info.note : null;
      if (!cardId || !noteId || !requestedCardIds.has(cardId)) {
        return [];
      }
      const due = typeof info.due === "number" ? info.due : Number.MAX_SAFE_INTEGER;
      const note = noteById.get(noteId);
      const question = note?.fields?.Question?.value?.trim() ?? "";
      const answer = note?.fields?.Answer?.value?.trim() ?? "";
      return [{
        noteId: String(noteId),
        cardId: String(cardId),
        deckName: info.deckName ?? this.deckName,
        due,
        question,
        answer,
        tags: note?.tags ?? []
      }];
    }).sort((left, right) => left.due - right.due || left.question.localeCompare(right.question));
    return typeof limit === "number" ? filteredCards.slice(0, limit) : filteredCards;
  }

  private async getNoteInfo(noteId: number): Promise<NoteInfo> {
    const notes = await this.request<NoteInfo[]>("notesInfo", {
      notes: [noteId]
    });
    const note = notes[0];
    if (!note) {
      throw new Error(`Anki note not found after sync: ${noteId}`);
    }
    return note;
  }

  private async syncTags(noteId: number, nextTags: string[]): Promise<void> {
    const note = await this.getNoteInfo(noteId);
    const currentTags = new Set((note.tags ?? []).map((tag) => tag.trim()).filter(Boolean));
    const desiredTags = [...new Set(nextTags.map((tag) => tag.trim()).filter(Boolean))];
    const desiredSet = new Set(desiredTags);

    const tagsToRemove = [...currentTags].filter((tag) => !desiredSet.has(tag));
    const tagsToAdd = desiredTags.filter((tag) => !currentTags.has(tag));

    if (tagsToRemove.length > 0) {
      await this.request<null>("removeTags", {
        notes: [noteId],
        tags: tagsToRemove.join(" ")
      });
    }

    if (tagsToAdd.length > 0) {
      await this.request<null>("addTags", {
        notes: [noteId],
        tags: tagsToAdd.join(" ")
      });
    }
  }

  private async request<T>(action: string, params?: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(this.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action,
        version: 6,
        ...(params ? { params } : {})
      })
    });

    if (!response.ok) {
      throw new Error(`AnkiConnect request failed (${response.status} ${response.statusText}) for ${action}`);
    }

    const payload = await response.json() as AnkiResponse<T>;
    if (payload.error) {
      throw new Error(`AnkiConnect error for ${action}: ${payload.error}`);
    }

    return payload.result;
  }
}

export function getAnkiConfigFromEnv(env: NodeJS.ProcessEnv): AnkiConfig | null {
  if (env.ANKI_CONNECT_DISABLED === "1") {
    return null;
  }

  return {
    baseUrl: env.ANKI_CONNECT_BASE_URL ?? DEFAULT_ANKI_BASE_URL,
    deckName: env.ANKI_DECK_NAME ?? DEFAULT_DECK_NAME,
    modelName: env.ANKI_MODEL_NAME ?? DEFAULT_MODEL_NAME
  };
}

export const ANKI_DEFAULTS = {
  baseUrl: DEFAULT_ANKI_BASE_URL,
  deckName: DEFAULT_DECK_NAME,
  modelName: DEFAULT_MODEL_NAME,
  requiredFields: [...REQUIRED_MODEL_FIELDS]
} as const;
