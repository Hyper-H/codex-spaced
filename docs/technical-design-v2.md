# codex-recall Technical Design v2

## Scope

This version defines the Anki-first MVP technical boundary for:

- local thread import
- learning extraction
- daily summary generation
- card generation and dedupe
- SQLite as the local operational source of truth
- Anki sync through `AnkiConnect`
- optional Notion publishing
- a lightweight `Today` dashboard

## Architecture

### Core

`src/core/` owns deterministic domain rules and orchestration:

- `domain.ts`
- `contracts.ts`
- `extractor.ts`
- `summarizer.ts`
- `cards.ts`
- `scheduler.ts`
- `pipeline.ts`

### Adapters

`src/adapters/` owns external IO:

- `codex-source/`
- `storage/sqlite/`
- `anki/`
- `notion/`
- `artifacts/`

### Host

`src/host/` owns runtime wiring and user-facing entrypoints:

- `app.ts`
- `runtime.ts`
- `cli.ts`
- `automation/`
- `dashboard/`

### UI

`src/ui/` owns dashboard presentation:

- `today/render.ts`

## Runtime Contracts

### Daily run

`run daily` is Anki-first.

It should:

1. collect threads
2. extract learning
3. generate cards
4. sync cards to Anki

It must not require Notion to succeed.

### Notion publish

`notion sync` is a separate optional publishing step.

It publishes:

- daily summary
- today’s new knowledge points/cards

### Reminder flow

`review remind` reads due review data from Anki.

It must not use local scheduler state as the user-facing reminder source.

### Dashboard

`dashboard today` writes a local HTML snapshot for the `Today` page.

For local development:

```bash
npm run dashboard:today -- --date YYYY-MM-DD --db path/to/dev.db --output-dir path/to/out
```

This command can run against fixture-backed local state.
If Anki is unavailable during local development, use:

```bash
$env:ANKI_CONNECT_DISABLED='1'
npm run dashboard:today -- --date YYYY-MM-DD --db path/to/dev.db --output-dir path/to/out
```

The dashboard must still render summary and new-card sections even when reminder data is unavailable.

## SQLite Card State

Cards continue to store local learning metadata:

- `card_id`
- `canonical_key`
- `question`
- `answer`
- `key_points_json`
- `tags_json`
- `source_thread_id`
- `source_thread_ids`
- `first_learned_at`

Cards now also persist explicit Anki mapping and sync state:

- `anki_note_id`
- `anki_card_ids_json`
- `anki_sync_status`
- `anki_mutation_date`
- `anki_retry_count`
- `anki_last_attempt_at`
- `anki_last_success_at`
- `anki_last_error`

Legacy local review fields remain for migration compatibility:

- `review_stage`
- `last_reviewed_at`
- `next_review_at`

These are no longer the user-facing reminder truth.

## Anki Adapter Contract

The Anki adapter must support:

- deck and model validation
- create vs update note flows
- note tag synchronization on update
- due-card listing for a requested date

## Today Dashboard Data Contract

The dashboard reads one aggregated payload:

- `date`
- `summary`
- `newCards`
- `reminder`
- `generatedAt`

The `reminder` payload must contain:

- `date`
- `dueCount`
- `topics`
- `dueCards`
- `openInAnkiUrl`
- optional `error`

## Testing Boundary

The MVP must remain testable without a live desktop Anki session.

Required support:

- fake `fetch` for `AnkiConnect`
- fixture-backed local DB state
- dashboard snapshot verification
- CLI-level tests for:
  - `anki sync`
  - `review remind`
  - `dashboard today`

## Current Intent

This design keeps:

- Anki as the primary review engine
- Notion as an optional publishing layer
- Dashboard as the main daily visibility layer

It intentionally does not build a full custom review UI in MVP.
