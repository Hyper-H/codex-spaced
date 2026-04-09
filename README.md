# codex-spaced

[English](./README.md) | [简体中文](./README.zh-CN.md)

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-local--first-003B57?logo=sqlite&logoColor=white)
![Review Model](https://img.shields.io/badge/Review-Anki--first-7A3E9D)
![Status](https://img.shields.io/badge/Status-MVP%20in%20progress-EA580C)

Turn Codex conversations into structured learning assets, sync high-value cards to Anki, and surface daily learning and review through a lightweight dashboard.

`codex-spaced` is a local-first learning pipeline for developers who use Codex to solve real problems and want those sessions to become durable knowledge instead of disposable chat history.

<a id="quick-links"></a>

## Quick Links

- [Overview](#overview)
- [Why This Exists](#why-this-exists)
- [Workflow](#workflow)
- [Core Features](#core-features)
- [Who It Is For](#who-it-is-for)
- [Current Product Model](#current-product-model)
- [Tech Stack](#tech-stack)
- [Quick Start](#quick-start)
- [Command Reference](#command-reference)
- [Automation](#automation)
- [Project Structure](#project-structure)
- [Design Principles](#design-principles)
- [Status](#status)
- [Documentation](#documentation)

<a id="overview"></a>

## Overview

Instead of treating AI conversations as throwaway transcripts, this project turns them into:

- structured learning extraction
- deduped knowledge cards
- Anki-ready review material
- a daily dashboard that answers:
  - what did I learn today?
  - what new knowledge was captured?
  - what should I review next?
- optional daily publishing to Notion

This repository is opinionated in a few important ways:

- `Anki` is the primary review engine
- `Notion` is an optional publishing and output layer
- the project owns extraction, card generation, syncing, and the daily dashboard

<a id="why-this-exists"></a>

## Why This Exists

When you use Codex heavily, you often:

- solve real bugs
- learn new concepts
- understand architecture by doing
- forget the details a few days later

`codex-spaced` exists to close that gap.

It captures learning from actual work, not from artificial flashcard sessions, and turns Codex threads into reusable, reviewable knowledge.

<a id="workflow"></a>

## Workflow

```mermaid
flowchart LR
    A["Codex Threads"] --> B["Collect"]
    B --> C["Extract Learning"]
    C --> D["Generate Cards"]
    D --> E["Sync to Anki"]
    E --> F["Review Remind"]
    E --> G["Today Dashboard"]
    C --> H["Daily Summary"]
    H --> G
    H --> I["Optional Notion Sync"]
    D --> I
```

<a id="core-features"></a>

## Core Features

- Local-first pipeline built on `TypeScript + Node.js + SQLite`
- Date-based incremental thread collection
- Structured learning extraction from Codex thread exports
- High-quality, deduped knowledge card generation
- `AnkiConnect` sync with persistent local mapping and retry-safe sync state
- Anki-driven review reminder flow
- A `Today` dashboard for daily learning and review visibility
- Optional Notion publishing for daily summaries and touched cards
- Testable without a live Anki session by using fixtures and mock transport

<a id="who-it-is-for"></a>

## Who It Is For

This project is especially useful for:

- developers who use Codex every day
- people who want AI-assisted work to become long-term knowledge
- Anki users who already trust spaced repetition
- builders who want a local-first learning workflow with optional Notion publishing

<a id="current-product-model"></a>

## Current Product Model

### Primary System

- Codex is the source of learning conversations
- SQLite is the local operational source of truth
- Anki is the primary review engine

### Secondary System

- Notion is optional
- It is used as a daily learning output, not as the main review path

### Dashboard

- The dashboard is a visibility layer, not a replacement for Anki review
- The main page is `Today`
- It shows:
  - summary of the day
  - touched and new cards
  - due review summary
  - a handoff link back to Anki

<a id="tech-stack"></a>

## Tech Stack

- `TypeScript`
- `Node.js`
- `SQLite`
- `AnkiConnect`
- optional `Notion API`

<a id="quick-start"></a>

## Quick Start

### Requirements

- `Node.js >= 24`
- `Anki + AnkiConnect` for the full sync workflow
- local Codex session files under `~/.codex/sessions`

### 1. Install dependencies

```powershell
npm install
```

### 2. Install and open Anki

To use the full primary workflow, you need:

- `Anki` installed
- `AnkiConnect` installed and enabled
- Anki running locally

Default runtime assumptions:

- AnkiConnect URL: `http://127.0.0.1:8765`
- Deck: `Codex Recall`
- Note type: `Codex Recall Basic`

### 3. Prepare a Codex thread export

The default product path now reads local Codex session files from:

```text
~/.codex/sessions
~/.codex/archived_sessions
```

You do not need to prepare a manual JSON export for the normal workflow.

Manual JSON input is still supported for debug, fixtures, and fallback mode via `--input`.

### 4. Run the main daily pipeline

```powershell
npm run cli -- run daily --date 2026-04-03
```

This command:

1. collects threads
2. extracts learning
3. generates cards
4. syncs cards to Anki

### 5. Local-only preview mode

If you want to test the pipeline without a running Anki instance:

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-03 --dry-run --debug
```

This is useful for:

- checking extraction quality
- previewing cards
- validating summary output
- testing dashboard generation locally

<a id="command-reference"></a>

## Command Reference

### Main Commands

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

### Useful Flags

- `--dry-run`
- `--debug`
- `--force`
- `--limit`
- `--db <path>`
- `--output-dir <path>`
- `--input <path>`

### Examples

Generate a review reminder:

```powershell
npm run cli -- review remind --date 2026-04-04
```

Generate a local dashboard snapshot:

```powershell
npm run dashboard:today -- --date 2026-04-04 --db .\data\cache\codex-recall.db --output-dir .\data
```

Start the interactive local dashboard server:

```powershell
npm run cli -- dashboard today --date 2026-04-04 --serve
```

Import one local day explicitly:

```powershell
npm run cli -- import local --date 2026-04-04
```

Preview a local history import:

```powershell
npm run cli -- import history --from 2026-04-01 --to 2026-04-07 --dry-run
```

Refresh stable sessions from today:

```powershell
npm run cli -- refresh today
```

Optional Notion publishing:

```powershell
$env:NOTION_API_KEY = "your_notion_token"
$env:NOTION_DAILY_DB_ID = "your_daily_db_id"
$env:NOTION_CARDS_DB_ID = "your_cards_db_id"
npm run cli -- notion sync --date 2026-04-04
```

Custom Anki config:

```powershell
$env:ANKI_CONNECT_BASE_URL = "http://127.0.0.1:8765"
$env:ANKI_DECK_NAME = "My Deck"
$env:ANKI_MODEL_NAME = "My Note Type"
npm run cli -- anki sync --date 2026-04-04
```

JSON fallback for fixtures/debug:

```powershell
npm run cli -- run daily --date 2026-04-03 --input .\data\fixtures\codex-export-2026-04-03.json
```

<a id="automation"></a>

## Automation

Evening daily run:

```powershell
npm run automation:daily -- 2026-04-04
```

Morning review reminder:

```powershell
npm run automation:review -- 2026-04-05
```

<a id="project-structure"></a>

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

### Architecture Notes

`core` owns extraction logic, card quality rules, dedupe rules, and pipeline orchestration.

`adapters` own thread import, SQLite persistence, Anki sync, and optional Notion publishing.

`host` owns CLI contracts, runtime wiring, automation entrypoints, and dashboard entrypoints.

`ui` owns presentation for the `Today` dashboard.

<a id="design-principles"></a>

## Design Principles

- Local-first by default
- Thin host, thick core
- Anki-first review model
- Notion as optional publishing, not the main path
- Testability without a live desktop dependency
- Stable command contracts for automation

<a id="status"></a>

## Status

This repository is in active MVP development.

The current implementation already covers:

- Anki-first daily workflow
- reminder generation
- dashboard generation
- optional Notion publishing
- local test coverage for the main pipeline

The project is still being refined through an implementation and review loop, so some contracts may continue to tighten as the MVP is finalized.

<a id="documentation"></a>

## Documentation

- [Anki Dashboard MVP Plan](./docs/anki-plan-v2.md)
- [Technical Design v2](./docs/technical-design-v2.md)
