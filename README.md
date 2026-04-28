# codex-spaced

[English](./README.md) | [简体中文](./README.zh-CN.md)

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-local--first-003B57?logo=sqlite&logoColor=white)
![Review](https://img.shields.io/badge/Review-Anki--first-7A3E9D)
![Status](https://img.shields.io/badge/Status-MVP-EA580C)

Turn Codex conversations into durable learning assets: daily summaries, deduped knowledge cards, Anki review material, and a lightweight Today dashboard.

`codex-spaced` is a local-first pipeline for developers who use Codex to solve real problems and want those sessions to become long-term knowledge instead of disposable chat history.

## Table of Contents

- [What It Does](#what-it-does)
- [How It Works](#how-it-works)
- [Who It Is For](#who-it-is-for)
- [Requirements](#requirements)
- [Installation](#installation)
- [Fastest First Run](#fastest-first-run)
- [First-Time Local Session Onboarding](#first-time-local-session-onboarding)
- [Daily Workflow](#daily-workflow)
- [Command Reference](#command-reference)
- [Configuration](#configuration)
- [Project Structure](#project-structure)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Status](#status)
- [Documentation](#documentation)
- [License](#license)

## What It Does

Instead of treating AI conversations as throwaway transcripts, this project turns them into:

- structured learning extraction
- deduped knowledge cards
- Anki-ready review material
- a daily dashboard that answers:
  - what did I learn today?
  - what new knowledge was captured?
  - what should I review next?
- optional Notion publishing for summaries and cards

The current product model is intentionally opinionated:

- `Anki` is the primary review engine
- `Notion` is optional and acts as a publishing layer
- `SQLite` is the local operational source of truth
- the project owns collection, extraction, card generation, sync, and dashboard rendering

## How It Works

```mermaid
flowchart LR
    A["Codex sessions"] --> B["Collect"]
    B --> C["Extract learning"]
    C --> D["Generate cards"]
    D --> E["Sync to Anki"]
    E --> F["Review remind"]
    E --> G["Today dashboard"]
    C --> H["Daily summary"]
    H --> G
    H --> I["Optional Notion sync"]
    D --> I
```

Default input sources are local Codex session folders:

- `~/.codex/sessions`
- `~/.codex/archived_sessions`

Manual JSON input is still supported through `--input` for fixtures, debugging, and fallback workflows.

## Who It Is For

This project is a strong fit for:

- developers who use Codex every day
- people who want AI-assisted work to become durable knowledge
- Anki users who already trust spaced repetition
- builders who prefer a local-first workflow with optional publishing to Notion

## Requirements

- `Node.js >= 24`
- local Codex session files in `~/.codex/sessions`
- `Anki + AnkiConnect` for the full primary workflow
- optional Notion credentials for publishing

## Installation

Clone the repository, install Node.js, then install project dependencies:

```powershell
git clone https://github.com/Hyper-H/codex-spaced.git
cd codex-spaced
npm install
```

If you want the full Anki-backed workflow, also make sure:

- Anki is installed
- the AnkiConnect add-on is installed and enabled
- Anki is running locally

Default Anki assumptions:

- Base URL: `http://127.0.0.1:8765`
- Deck: `Codex Recall`
- Note type: `Codex Recall Basic`

## Fastest First Run

If you want the safest possible first run without touching Anki:

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-28 --dry-run --debug
```

This is the best first step for:

- verifying that local session discovery works
- previewing extraction quality
- previewing cards and summary output
- confirming output paths and database wiring

If everything looks good, run the real daily pipeline:

```powershell
npm run cli -- run daily --date 2026-04-28
```

That command runs:

1. thread collection
2. learning extraction
3. card generation
4. Anki sync

## First-Time Local Session Onboarding

If your workspace already has Codex sessions and this project has not been initialized for them yet, the recommended entrypoint is the interactive dashboard:

```powershell
npm run cli -- dashboard today --date 2026-04-28 --serve
```

The onboarding flow offers three main actions:

- `Start from now`
  - begin tracking from the current cutoff without importing older local history
- `Refresh today`
  - import today's stable local sessions
- `Import selected history`
  - backfill selected historical days directly from the dashboard

CLI equivalents:

```powershell
npm run cli -- import local --date 2026-04-28
npm run cli -- import history --from 2026-04-01 --to 2026-04-27 --dry-run
npm run cli -- import history --from 2026-04-01 --to 2026-04-27
npm run cli -- refresh today
```

Recommended onboarding sequence:

1. Start with `dashboard today --serve`
2. Use `Import selected history` if you want to backfill older days
3. Use `Start from now` if you want to ignore old local history and begin from the present
4. Use `Refresh today` to ingest stable same-day sessions after setup

## Daily Workflow

Typical ongoing usage looks like this:

1. Run the daily pipeline:

```powershell
npm run cli -- run daily --date 2026-04-28
```

2. Inspect the current learning state:

```powershell
npm run cli -- dashboard today --date 2026-04-28 --serve
```

3. Generate a review reminder for the next study block:

```powershell
npm run cli -- review remind --date 2026-04-29
```

4. Optionally publish summaries and cards to Notion:

```powershell
$env:NOTION_API_KEY = "your_notion_token"
$env:NOTION_DAILY_DB_ID = "your_daily_db_id"
$env:NOTION_CARDS_DB_ID = "your_cards_db_id"
npm run cli -- notion sync --date 2026-04-28
```

## Command Reference

### Core commands

```powershell
npm run cli -- collect --date YYYY-MM-DD --input <path>
npm run cli -- extract --date YYYY-MM-DD
npm run cli -- summarize --date YYYY-MM-DD
npm run cli -- cards generate --date YYYY-MM-DD
npm run cli -- anki sync --date YYYY-MM-DD
npm run cli -- review remind --date YYYY-MM-DD
npm run cli -- dashboard today --date YYYY-MM-DD --output-dir <path>
npm run cli -- dashboard today --date YYYY-MM-DD --serve
npm run cli -- notion sync --date YYYY-MM-DD
npm run cli -- run daily --date YYYY-MM-DD
npm run cli -- import local --date YYYY-MM-DD
npm run cli -- import history --from YYYY-MM-DD --to YYYY-MM-DD --dry-run
npm run cli -- refresh today
```

### Useful flags

- `--dry-run`
- `--debug`
- `--force`
- `--limit`
- `--db <path>`
- `--output-dir <path>`
- `--input <path>`
- `--sessions-root <path>`
- `--archived-sessions-root <path>`

### Examples

Create a review reminder:

```powershell
npm run cli -- review remind --date 2026-04-29
```

Generate a static dashboard snapshot:

```powershell
npm run dashboard:today -- --date 2026-04-28 --db .\data\cache\codex-recall.db --output-dir .\data
```

Run the full daily pipeline without talking to Anki:

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-28 --debug
```

Use fixture JSON instead of live local sessions:

```powershell
npm run cli -- run daily --date 2026-04-28 --input .\data\fixtures\codex-export-2026-04-28.json
```

## Configuration

### Important environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `ANKI_CONNECT_DISABLED` | Disable live Anki integration when set to `1` | unset |
| `ANKI_CONNECT_BASE_URL` | AnkiConnect base URL | `http://127.0.0.1:8765` |
| `ANKI_DECK_NAME` | Target Anki deck | `Codex Recall` |
| `ANKI_MODEL_NAME` | Target Anki note type | `Codex Recall Basic` |
| `NOTION_API_KEY` | Notion integration token | unset |
| `NOTION_DAILY_DB_ID` | Notion database for daily summaries | unset |
| `NOTION_CARDS_DB_ID` | Notion database for cards | unset |

### Default local paths

Unless overridden with CLI flags, the runtime uses:

- session input: `~/.codex/sessions`
- archived session input: `~/.codex/archived_sessions`
- SQLite database: `data/cache/codex-recall.db`
- artifacts and dashboard output: `data/`

### Automation output

Automation scripts write JSON results to:

- `data/automation/evening-daily-YYYY-MM-DD.json`
- `data/automation/morning-review-YYYY-MM-DD.json`

## Project Structure

```text
src/
  core/         Domain logic and deterministic pipeline rules
  adapters/     Codex source, SQLite, Anki, Notion, artifacts
  host/         CLI, runtime, automation, dashboard entrypoints
  ui/           Today dashboard rendering
tests/          Unit and integration-style tests
docs/           Plans and technical design documents
data/           Fixtures, cache, and generated local artifacts
```

Architecture notes:

- `core` owns extraction logic, dedupe rules, and pipeline orchestration
- `adapters` own Codex import, persistence, Anki sync, and optional Notion sync
- `host` owns CLI contracts, runtime wiring, automations, and dashboard entrypoints
- `ui` owns Today dashboard presentation

## Development

Useful scripts:

```powershell
npm install
npm run check
npm test
npm run cli -- run daily --date 2026-04-28 --dry-run --debug
```

Recommended developer loop:

1. disable Anki when iterating locally
2. use `--dry-run --debug` first
3. run `npm run check`
4. run `npm test` before merging or pushing release-worthy changes

## Troubleshooting

### `npm run cli` fails immediately

Check:

- you are inside the repository directory
- `npm install` has already been run
- your Node.js version is at least 24

### Anki sync fails

Check:

- Anki is running
- AnkiConnect is installed and enabled
- the deck and note type exist
- the note type contains the fields required by the project

If you only want to test the pipeline, disable Anki temporarily:

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
```

### No local sessions are detected

Check:

- `~/.codex/sessions` exists for your user
- you are pointing to the right machine profile
- you did not accidentally need `--sessions-root` / `--archived-sessions-root`

### Dashboard keeps showing onboarding

That usually means one of these is still true:

- the workspace has not completed local-session setup
- the selected history import was only partial
- there are still stable history days available that have not been acknowledged through setup

Use `dashboard today --serve` and complete either `Start from now`, `Refresh today`, or `Import selected history`.

## Status

This repository is in active MVP development, but the current version already supports:

- an Anki-first daily workflow
- local Codex session onboarding and refresh
- review reminder generation
- Today dashboard rendering
- optional Notion publishing
- broad local test coverage around import, onboarding, and refresh behavior

## Documentation

- [Chinese README](./README.zh-CN.md)
- [Anki Dashboard MVP Plan](./docs/anki-plan-v2.md)
- [Technical Design v2](./docs/technical-design-v2.md)
- [Local Session Import Plan](./docs/local-session-import-plan.md)

## License

No `LICENSE` file has been added yet.

Until a license is published, treat this repository as source-available rather than openly licensed.
