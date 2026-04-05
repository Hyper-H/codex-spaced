# codex-recall Anki Dashboard MVP Spec

## Summary

`codex-recall` should evolve from a local learning pipeline centered on Notion and local review scheduling into a `Codex -> Anki` learning system with an optional daily knowledge view in Notion and a lightweight but polished web dashboard.

The product should keep Anki as the primary review engine. The system should still collect Codex threads, extract learning value, and generate cards locally, but card review scheduling and actual review execution should happen in Anki. The product should also provide a better top-level experience than native Anki by giving users a clean `Today` dashboard that shows what they learned today and what they should review next.

This spec is for an MVP that also includes migration from the current codebase, not a greenfield rebuild.

## Product Goal

Build a local-first MVP that:

- collects and processes Codex learning threads
- generates high-quality Anki cards
- syncs cards to Anki through `AnkiConnect`
- optionally publishes a daily learning view to Notion
- provides a beautiful web `Today` dashboard that helps users understand what they learned and what is due for review

The MVP should not replace Anki’s review engine. It should sit on top of it.

## Core Product Positioning

### What the product is

- a learning extraction and card-generation system for Codex conversations
- a sync layer between local knowledge assets and Anki
- a daily learning dashboard for visibility and motivation
- an optional Notion publisher for daily knowledge summaries

### What the product is not

- not a full replacement for Anki review UX
- not a custom spaced repetition engine
- not a desktop popup reminder system in MVP
- not a Notion-first knowledge workflow

## Target Users

### Primary user

A heavy Codex user who:

- learns through real problem-solving conversations
- wants automatic knowledge capture
- prefers Anki for long-term review
- still wants a pleasant summary/dashboard experience outside Anki

### Secondary user

A user who wants a lightweight daily knowledge archive in Notion while keeping actual review in Anki.

## MVP Scope

### Included

- incremental Codex thread collection
- structured learning extraction
- card generation with dedupe
- sync to Anki through `AnkiConnect`
- optional Notion output for daily learning
- lightweight polished web dashboard
- `Today` page as the primary dashboard entry
- migration from the current codebase and contracts where practical

### Excluded

- replacing Anki’s native review flow
- desktop popup reminders
- background notification service
- custom SRS algorithm
- fully configurable Anki deck and note model in MVP
- full knowledge-management UI for all historical data

## Key Decisions

### Review engine

Anki is the primary review engine.

This means:

- due review truth should come from Anki, not from the local scheduler as the user-facing source
- users should review inside Anki
- the dashboard should guide users into Anki instead of reproducing the full review interaction

### Notion role

Notion remains an optional output.

Its role in MVP is:

- show the daily summary
- show today’s new knowledge points or cards

It should not be required for the main learning loop to succeed.

### Daily pipeline behavior

`run daily` should:

- collect the day’s threads
- extract learning points
- generate cards
- sync cards to Anki

`Notion` publishing should remain a separate optional step rather than part of the default core run.

### Anki structure

The MVP should assume:

- a fixed default deck
- a fixed default note type

This keeps setup, sync logic, and testing simpler.

### Repeat knowledge handling

If the same knowledge point appears again later:

- update the existing logical card and existing Anki note
- do not create duplicate Anki notes for the same concept

### Reminder model

The MVP should keep `review remind` lightweight.

It should produce a local/dashboard-oriented reminder summary rather than its own separate review system.

### Dashboard role

The MVP should include a lightweight but polished web dashboard.

The main page should be a `Today` page that shows:

- today’s learning summary
- today’s new knowledge points or cards
- today’s due reviews
- actions or links that direct the user to Anki

The dashboard should improve clarity and aesthetics, but not replace Anki review execution.

## User Experience

### Main daily flow

1. User works in Codex as usual.
2. The system collects new threads for the day.
3. The system extracts worthwhile learning content.
4. The system generates or updates cards.
5. The system syncs cards to Anki.
6. The user can open the `Today` dashboard to see:
   - what they learned today
   - what cards were created or updated
   - what is due for review
7. The user clicks through to Anki for actual review.
8. If configured, the user can also publish the daily summary and new knowledge points to Notion.

### Today page expectations

The `Today` page should feel polished and useful, not like a debug page.

It should answer:

- What did I learn today?
- What new knowledge was captured?
- What should I review now?
- Where do I go next?

## Functional Requirements

### Thread collection

- support date-based incremental collection
- reuse current collection behavior where possible
- preserve idempotence and reprocessing safety

### Learning extraction

- distinguish high-value learning from transactional content
- output structured learning records
- provide enough context for high-quality card generation and daily summary generation

### Card generation

- generate one clear knowledge point per card
- maintain a stable dedupe key
- support update semantics when the same concept reappears

### Anki sync

- use `AnkiConnect`
- create notes when a concept is new
- update notes when a concept already exists
- store local-to-Anki mapping identifiers
- fail clearly when Anki or deck/model configuration is unavailable

### Review reminder

- surface due review information derived from Anki
- keep output suitable for CLI and dashboard use
- avoid reintroducing the local scheduler as the user-facing review authority

### Optional Notion output

- publish a daily page with:
  - daily summary
  - today’s new knowledge points or cards
- remain optional and decoupled from the success of the core Anki path

### Web dashboard

- provide a `Today` page as the primary entry
- show daily summary, new knowledge, and due reviews
- present a cleaner and more attractive experience than raw Anki UI
- guide users into Anki rather than reproducing the full review flow

## Migration Requirements

This work should explicitly migrate from the current codebase rather than ignore it.

The migration should:

- reuse existing collector, extractor, card, storage, and CLI patterns where they still fit
- replace or downgrade Notion-first and local-scheduler-first assumptions
- introduce Anki-specific sync concepts without destabilizing existing local processing
- clarify which current commands remain, which change meaning, and which become secondary

Important migration direction:

- move from `Codex -> local scheduler / Notion-centered flow`
- toward `Codex -> Anki sync -> dashboard + optional Notion`

## Architecture Intent

The architecture should preserve a thin-host, thick-core structure.

### Core

Should continue to own:

- learning extraction rules
- card quality rules
- dedupe logic
- orchestration logic that is independent of external services

### Adapters

Should own:

- Codex thread source handling
- SQLite persistence
- AnkiConnect communication
- optional Notion publishing

### Host

Should own:

- CLI contracts
- dashboard app entry and runtime wiring
- automation entrypoints
- configuration loading

## Command Intent

The public command model should move toward:

- `collect`
- `extract`
- `cards generate`
- `anki sync`
- `run daily`
- `review remind`
- optional `notion sync`

If old commands remain for compatibility, their semantics should not conflict with the Anki-first direction.

## Data Expectations

The local system should remain the operational source of truth for:

- thread ingestion state
- extracted learning assets
- card dedupe state
- sync bookkeeping
- local mapping to external ids

Anki should be the effective source of truth for review timing as experienced by the user.

## Error Handling Expectations

### Core path

If Notion is unavailable, the main Anki-oriented daily flow should still be able to succeed.

### Anki path

If Anki is unavailable, the system should:

- fail clearly
- preserve local assets
- keep retry-safe sync state

### Dashboard

If dashboard data is partially unavailable, the UI should degrade gracefully and still present what is known.

## Quality Expectations

### Card quality

Cards should be:

- independent
- concise
- specific
- reviewable without the full original thread

### Dashboard quality

The dashboard should be:

- visually intentional
- easy to scan
- more attractive than default Anki UI
- lightweight enough for MVP

### Scope quality

The MVP should stay focused on:

- learning capture
- Anki sync
- daily visibility

It should not drift into building a full custom review platform.

## Open Implementation Questions To Resolve In Planning

- exact fixed deck name and fixed note type name for MVP
- exact Notion page schema for the optional daily output
- exact dashboard stack and routing shape
- exact deep-link or handoff model from dashboard to Anki
- exact compatibility strategy for existing review-related local tables and commands

## Suggested Output Of This Spec

This spec should be suitable input for `humanize-gen-plan`, which should turn it into:

- a concrete implementation plan
- explicit acceptance criteria
- migration-aware task sequencing
- testable MVP boundaries
