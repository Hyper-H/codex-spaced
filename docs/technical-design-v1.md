# codex-recall Technical Design v1

## Scope

This version defines the MVP technical boundary for:

- local thread import
- learning extraction
- daily summary generation
- card generation and review scheduling
- SQLite as the local source of truth
- Notion sync through an adapter boundary
- host automation entrypoints

## Architecture

### Core

`src/core/` contains runtime-agnostic domain rules and use cases:

- `domain.ts`
- `contracts.ts`
- `extractor.ts`
- `summarizer.ts`
- `cards.ts`
- `scheduler.ts`
- `pipeline.ts`

### Adapters

`src/adapters/` contains environment-specific integrations:

- `codex-source/`
- `storage/sqlite/`
- `notion/`
- `artifacts/`

### Host

`src/host/` composes runtime concerns:

- `app.ts`
- `runtime.ts`
- `cli.ts`
- `automation/`

This follows the plan and the OpenClaw-inspired split:

- host owns orchestration and runtime wiring
- adapters own IO
- core owns deterministic rules

## SQLite Schema

### threads

- `thread_id`
- `title`
- `created_at`
- `date`
- `source`
- `messages_json`
- `collected_at`
- `extracted_at`

### learning_extractions

- `thread_id`
- `date`
- `problem`
- `resolution`
- `learned_points_json`
- `review_worthy_points_json`
- `worth_recording`
- `tags_json`
- `generated_at`

### daily_summaries

- `date`
- `title`
- `summary_json`
- `generated_at`

### cards

- `card_id`
- `canonical_key`
- `question`
- `answer`
- `key_points_json`
- `tags_json`
- `source_thread_id`
- `first_learned_at`
- `review_stage`
- `last_reviewed_at`
- `next_review_at`
- `difficulty`
- `status`
- `created_at`

### review_history

- `review_id`
- `card_id`
- `reviewed_on`
- `previous_stage`
- `next_stage`
- `grade`
- `previous_next_review_at`
- `next_review_at`
- `recorded_at`

### sync_state

- `entity_type`
- `entity_id`
- `status`
- `remote_id`
- `retry_count`
- `last_attempt_at`
- `last_success_at`
- `last_error`
- `updated_at`

## CLI Contract

All public CLI output uses snake_case DTOs.

Required date-bearing commands:

- `collect --date`
- `extract --date`
- `summarize --date`
- `cards generate --date`
- `review schedule --date`
- `review grade --date --card-id --grade`
- `notion sync --date`
- `run daily --date`
- `run review --date`

Supported operational flags:

- `--dry-run`
- `--debug`
- `--force`
- `--limit`

## Notion Sync

The Notion adapter validates both database schemas before writing.

### Daily Learning Log required properties

- `Title`
- `Date`
- `Summary`
- `Topics`
- `Key Learnings`
- `Threads Count`
- `Generated At`

### Knowledge Cards required properties

- `Title`
- `Question`
- `Answer`
- `Key Points`
- `Tags`
- `Source Thread ID`
- `Source Date`
- `Review Stage`
- `Last Reviewed At`
- `Next Review At`
- `Difficulty`
- `Status`

Sync behavior:

- local SQLite remains the source of truth
- sync uses idempotent upsert semantics through stored `remote_id`
- success and failure both update `sync_state`
- retries increment `retry_count`

## Automation Surface

Host automation entrypoints:

- `npm run automation:daily -- YYYY-MM-DD`
- `npm run automation:review -- YYYY-MM-DD`

These must only call stable CLI or host app contracts and must not embed business rules.
