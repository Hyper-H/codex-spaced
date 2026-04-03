# codex-recall MVP Task Breakdown

## Track 1: Core Contracts

1. Stabilize domain models and snake_case DTOs
2. Keep `src/core/` free from direct filesystem and adapter imports
3. Add deterministic validation for dates, timestamps, and card quality

## Track 2: Local Pipeline

1. Collect and normalize thread exports
2. Persist threads and extractions to SQLite
3. Generate daily summaries
4. Generate deduped cards
5. Schedule due reviews
6. Persist review history

## Track 3: Sync

1. Validate Notion schema
2. Upsert Daily Learning Log
3. Upsert Knowledge Cards
4. Persist `sync_state` transitions
5. Add retry-safe failure handling

## Track 4: Host and Automation

1. Keep CLI parsing strict
2. Add automation entrypoints for morning and evening runs
3. Emit structured automation artifacts
4. Document required environment variables

## Track 5: Verification

1. Positive-path tests for collect, extract, summarize, cards, review
2. Negative-path tests for invalid dates and malformed inputs
3. Tests for review history and due-only grading
4. Tests for cross-thread card dedupe and quality rejection
5. Tests for Notion sync success and failure transitions
