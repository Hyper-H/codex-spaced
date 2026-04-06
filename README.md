# codex-spaced

Turn Codex conversations into structured learning assets, sync high-value cards to Anki, and surface daily learning + review through a lightweight dashboard.

将 Codex 对话转化为结构化学习资产，同步高价值知识卡到 Anki，并通过轻量化 Dashboard 展示每日学习与复习视图。

## Overview

`codex-spaced` is a local-first learning pipeline for people who use Codex to solve real problems and want those problem-solving sessions to become long-term knowledge.

Instead of treating AI conversations as disposable chat history, this project turns them into:

- structured learning extraction
- deduped knowledge cards
- Anki-ready review material
- a daily dashboard that answers:
  - what did I learn today?
  - what new knowledge was captured?
  - what should I review next?
- optional daily publishing to Notion

The core product direction is:

- `Anki` is the primary review engine
- `Notion` is an optional publishing/output layer
- the project itself is responsible for extraction, card generation, syncing, and the daily dashboard

## Why This Exists

When you use Codex heavily, you often:

- solve real bugs
- learn new concepts
- understand architecture by doing
- forget the details a few days later

`codex-spaced` exists to close that gap.

It captures learning from actual work, not from artificial flashcard sessions, and turns your Codex threads into reusable, reviewable knowledge.

## What It Does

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

## Current Product Model

### Primary system

- Codex is the source of learning conversations
- SQLite is the local operational source of truth
- Anki is the primary review engine

### Secondary system

- Notion is optional
- It is used as a daily learning output, not as the main review path

### Dashboard

- The dashboard is a visibility layer, not a replacement for Anki review
- The main page is `Today`
- It shows:
  - summary of the day
  - touched/new cards
  - due review summary
  - a handoff link back to Anki

## Tech Stack

- `TypeScript`
- `Node.js`
- `SQLite`
- `AnkiConnect`
- optional `Notion API`

## Quick Start

### 1. Install dependencies

```powershell
npm install
```

### 2. Install and open Anki

To use the full main workflow, you need:

- `Anki` installed
- `AnkiConnect` installed and enabled
- Anki running locally

Default runtime assumptions:

- AnkiConnect URL: `http://127.0.0.1:8765`
- Deck: `Codex Recall`
- Note type: `Codex Recall Basic`

### 3. Prepare a Codex thread export

The project can read a fixture-style JSON export, for example:

```text
data/fixtures/codex-export-2026-04-03.json
```

### 4. Run the main daily pipeline

```powershell
npm run cli -- run daily --date 2026-04-03 --input D:\Projects\codex-spaced\data\fixtures\codex-export-2026-04-03.json
```

This command:

1. collects threads
2. extracts learning
3. generates cards
4. syncs cards to Anki

## Local-Only Preview Mode

If you want to test the pipeline without a running Anki instance:

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-03 --input D:\Projects\codex-spaced\data\fixtures\codex-export-2026-04-03.json --dry-run --debug
```

This is useful for:

- checking extraction quality
- previewing cards
- validating summary output
- testing dashboard generation locally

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
npm run cli -- notion sync --date YYYY-MM-DD
npm run cli -- run daily --date YYYY-MM-DD --input <path>
```

### Useful Flags

- `--dry-run`
- `--debug`
- `--force`
- `--limit`
- `--db <path>`
- `--output-dir <path>`
- `--input <path>`

## Examples

### Generate a review reminder

```powershell
npm run cli -- review remind --date 2026-04-04
```

### Generate a local dashboard snapshot

```powershell
npm run dashboard:today -- --date 2026-04-04 --db D:\Projects\codex-spaced\data\cache\codex-recall.db --output-dir D:\Projects\codex-spaced\data
```

### Optional Notion publishing

```powershell
$env:NOTION_API_KEY = "your_notion_token"
$env:NOTION_DAILY_DB_ID = "your_daily_db_id"
$env:NOTION_CARDS_DB_ID = "your_cards_db_id"
npm run cli -- notion sync --date 2026-04-04
```

### Custom Anki config

```powershell
$env:ANKI_CONNECT_BASE_URL = "http://127.0.0.1:8765"
$env:ANKI_DECK_NAME = "My Deck"
$env:ANKI_MODEL_NAME = "My Note Type"
npm run cli -- anki sync --date 2026-04-04
```

## Automation

### Evening daily run

```powershell
npm run automation:daily -- 2026-04-04
```

### Morning review reminder

```powershell
npm run automation:review -- 2026-04-05
```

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

## Architecture

### Core

Owns:

- extraction logic
- card quality rules
- dedupe rules
- pipeline orchestration

### Adapters

Own:

- thread import
- SQLite persistence
- Anki sync
- optional Notion publishing

### Host

Owns:

- CLI contracts
- runtime wiring
- automation entrypoints
- dashboard entrypoints

### UI

Owns:

- presentation for the `Today` dashboard

## Design Principles

- Local-first by default
- Thin host, thick core
- Anki-first review model
- Notion as optional publishing, not the main path
- Testability without a live desktop dependency
- Stable command contracts for automation

## Status

This repository is in active MVP development.

The current implementation already covers:

- Anki-first daily workflow
- reminder generation
- dashboard generation
- optional Notion publishing
- local test coverage for the main pipeline

The project is still being refined through an implementation/review loop, so some contracts may continue to tighten as the MVP is finalized.

## Documentation

- [Anki Dashboard MVP Plan](D:/Projects/codex-spaced/docs/anki-plan-v2.md)
- [Anki Dashboard MVP Plan](docs/anki-plan-v2.md)
- [Technical Design v2](docs/technical-design-v2.md)

## Chinese Version

## 项目简介

`codex-spaced` 是一个本地优先的学习沉淀系统，目标是把你在 Codex 里真实发生的工作型对话，转成可复习、可追踪、可沉淀的长期知识资产。

它不是一个普通笔记工具，也不是 Anki 的替代品。

它的定位是：

- 从 Codex 线程里提取真正值得记忆的内容
- 自动生成高质量知识卡
- 同步到 Anki 做长期复习
- 用 `Today` 页面展示“今天学了什么”和“今天该复习什么”
- 可选地同步到 Notion 作为每日学习输出

## 它能做什么

核心链路如下：

`Codex threads -> collect -> extract -> cards -> anki sync -> review remind -> today dashboard -> optional notion sync`

也就是：

1. 采集某一天的 Codex 线程
2. 提取学习点
3. 生成去重后的知识卡
4. 同步到 Anki
5. 从 Anki 读取到期复习信息
6. 在 Dashboard 展示每日学习和复习摘要
7. 可选地把每日学习页发布到 Notion

## 核心特点

- 本地优先，基于 `TypeScript + Node.js + SQLite`
- 支持按日期增量处理
- 能区分“值得沉淀”和“事务性内容”
- 生成面向复习的高质量卡片
- `AnkiConnect` 同步和本地映射持久化
- `Today` Dashboard 提供更好的每日学习视图
- `Notion` 只是可选输出，不再是主路径

## 如何使用

### 1. 安装依赖

```powershell
npm install
```

### 2. 安装并打开 Anki

如果你要跑完整主流程，需要：

- 安装 `Anki`
- 安装 `AnkiConnect`
- 打开 Anki

默认会使用：

- AnkiConnect 地址：`http://127.0.0.1:8765`
- 默认 deck：`Codex Recall`
- 默认 note type：`Codex Recall Basic`

### 3. 准备 Codex 导出文件

例如：

```text
data/fixtures/codex-export-2026-04-03.json
```

### 4. 执行主流程

```powershell
npm run cli -- run daily --date 2026-04-03 --input D:\Projects\codex-spaced\data\fixtures\codex-export-2026-04-03.json
```

### 5. 只做本地预览

如果你还没装 Anki，或者只是想先看效果：

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-03 --input D:\Projects\codex-spaced\data\fixtures\codex-export-2026-04-03.json --dry-run --debug
```

## 常用命令

```powershell
npm run cli -- anki sync --date YYYY-MM-DD
npm run cli -- review remind --date YYYY-MM-DD
npm run cli -- dashboard today --date YYYY-MM-DD --output-dir <path>
npm run cli -- notion sync --date YYYY-MM-DD
npm run cli -- run daily --date YYYY-MM-DD --input <path>
```

## 适合谁

这个项目尤其适合：

- 高频使用 Codex 的开发者
- 想把 AI 对话沉淀成长期知识的人
- 已经习惯用 Anki 做复习的人
- 也希望在 Notion 里保留每日学习记录的人

## 当前状态

项目目前已经进入可运行的 MVP 阶段，主链路和主要测试已经具备，但整体仍处在持续打磨中。

如果你希望把 Codex 从“当下解题工具”变成“长期学习系统”，这个项目就是为这个目标设计的。
