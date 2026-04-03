# codex-recall-workflow

## Purpose

Provide a thin workflow layer for `codex-recall` without moving core business rules out of the CLI and core modules.

## Trigger Scenarios

- User wants to capture learning value from Codex threads
- User wants to run the daily learning pipeline
- User wants to generate or review spaced-repetition cards
- User wants to preview Notion sync payloads

## Workflow Contract

1. Prefer stable CLI entry points instead of re-implementing logic in the skill.
2. Treat `src/core/` as the source of truth for extraction, summarization, card generation, and scheduling rules.
3. Treat automation as a host concern that invokes CLI commands only.

## Primary Commands

```bash
npm run cli -- run daily --date YYYY-MM-DD
npm run cli -- run review --date YYYY-MM-DD
npm run cli -- collect --date YYYY-MM-DD --dry-run
npm run cli -- notion sync --date YYYY-MM-DD --dry-run
```

## Output Expectations

- Daily runs should emit structured JSON including thread count, extraction count, card count, and summary content.
- Review runs should emit a due-card queue for the requested date.
- Dry-run sync should preview payloads without mutating remote systems.

## Boundaries

- Do not duplicate scheduler, dedupe, or storage rules in this skill.
- Do not write directly to SQLite from skill logic.
- Do not bypass CLI contracts from automation.
