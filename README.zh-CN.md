# codex-spaced

[English](./README.md) | [简体中文](./README.zh-CN.md)

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-local--first-003B57?logo=sqlite&logoColor=white)
![Review](https://img.shields.io/badge/Review-Anki--first-7A3E9D)
![Status](https://img.shields.io/badge/Status-MVP-EA580C)

将 Codex 对话转化为长期可复用的学习资产，包括每日摘要、去重知识卡、Anki 复习材料，以及一个轻量的 Today Dashboard。

`codex-spaced` 是一个本地优先的学习沉淀系统，面向那些高频使用 Codex 解决真实问题、并希望把这些过程沉淀为长期知识的人。

## 目录

- [项目能做什么](#项目能做什么)
- [工作方式](#工作方式)
- [适合谁使用](#适合谁使用)
- [环境要求](#环境要求)
- [安装](#安装)
- [最快速的首次运行](#最快速的首次运行)
- [首次接入本地 Session](#首次接入本地-session)
- [日常工作流](#日常工作流)
- [命令参考](#命令参考)
- [配置说明](#配置说明)
- [项目结构](#项目结构)
- [开发方式](#开发方式)
- [常见问题](#常见问题)
- [当前状态](#当前状态)
- [相关文档](#相关文档)
- [许可证](#许可证)

## 项目能做什么

这个项目不会把 AI 对话当成一次性聊天记录，而是把它们转成：

- 结构化学习提取结果
- 去重后的知识卡片
- 可直接进入 Anki 的复习材料
- 一个回答以下问题的每日 Dashboard：
  - 我今天学到了什么？
  - 今天新增了哪些知识？
  - 接下来应该复习什么？
- 可选的 Notion 发布内容

当前产品模型是明确偏向主工作流的：

- `Anki` 是主要复习引擎
- `Notion` 是可选的发布层
- `SQLite` 是本地运行时事实源
- 项目本身负责收集、提取、制卡、同步和 Dashboard 展示

## 工作方式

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

默认输入来自本地 Codex session 目录：

- `~/.codex/sessions`
- `~/.codex/archived_sessions`

手工 JSON 输入仍然支持，可通过 `--input` 用于 fixture、debug 和 fallback 场景。

## 适合谁使用

这个项目尤其适合：

- 高频使用 Codex 的开发者
- 想把 AI 辅助工作沉淀为长期知识的人
- 已经习惯用 Anki 做复习的人
- 希望采用本地优先工作流，同时保留可选 Notion 输出的人

## 环境要求

- `Node.js >= 24`
- 本地 Codex session 文件位于 `~/.codex/sessions`
- 完整主流程需要 `Anki + AnkiConnect`
- 如果要发布到 Notion，需要额外配置 Notion 凭据

## 安装

先克隆仓库，安装 Node.js，然后安装项目依赖：

```powershell
git clone https://github.com/Hyper-H/codex-spaced.git
cd codex-spaced
npm install
```

如果你要使用完整 Anki 工作流，还需要确保：

- 已安装 Anki
- 已安装并启用 AnkiConnect
- Anki 正在本地运行

默认 Anki 运行假设：

- Base URL：`http://127.0.0.1:8765`
- Deck：`Codex Recall`
- Note Type：`Codex Recall Basic`

## 最快速的首次运行

如果你第一次只是想确认整条流水线能跑通，最稳妥的方式是先不连接 Anki：

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-28 --dry-run --debug
```

这个模式适合用来：

- 确认本地 session 能被找到
- 检查学习提取质量
- 预览卡片与摘要输出
- 确认输出目录和数据库路径是否正常

确认没问题后，再跑真实主流程：

```powershell
npm run cli -- run daily --date 2026-04-28
```

这条命令会依次执行：

1. 收集线程
2. 提取学习点
3. 生成知识卡
4. 同步到 Anki

## 首次接入本地 Session

如果你的工作区里已经有大量 Codex session，但这个项目还没有为它们初始化，推荐入口是交互式 Dashboard：

```powershell
npm run cli -- dashboard today --date 2026-04-28 --serve
```

首次接入时最重要的 3 个动作是：

- `Start from now`
  - 从当前时刻开始追踪，不回补更早的本地历史
- `Refresh today`
  - 导入今天已经稳定写完的本地 session
- `Import selected history`
  - 直接从 Dashboard 回补你选中的历史日期

对应的 CLI 命令：

```powershell
npm run cli -- import local --date 2026-04-28
npm run cli -- import history --from 2026-04-01 --to 2026-04-27 --dry-run
npm run cli -- import history --from 2026-04-01 --to 2026-04-27
npm run cli -- refresh today
```

推荐初始化顺序：

1. 先开 `dashboard today --serve`
2. 如果要补历史，用 `Import selected history`
3. 如果你只想从现在开始，用 `Start from now`
4. 初始化后，用 `Refresh today` 拉取当天稳定 session

## 日常工作流

典型日常用法一般是这样：

1. 跑当天主流程：

```powershell
npm run cli -- run daily --date 2026-04-28
```

2. 查看今天沉淀了什么：

```powershell
npm run cli -- dashboard today --date 2026-04-28 --serve
```

3. 生成下一次学习前的复习提醒：

```powershell
npm run cli -- review remind --date 2026-04-29
```

4. 如果需要，把摘要和卡片发布到 Notion：

```powershell
$env:NOTION_API_KEY = "your_notion_token"
$env:NOTION_DAILY_DB_ID = "your_daily_db_id"
$env:NOTION_CARDS_DB_ID = "your_cards_db_id"
npm run cli -- notion sync --date 2026-04-28
```

## 命令参考

### 核心命令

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

### 常用参数

- `--dry-run`
- `--debug`
- `--force`
- `--limit`
- `--db <path>`
- `--output-dir <path>`
- `--input <path>`
- `--sessions-root <path>`
- `--archived-sessions-root <path>`

### 常见示例

生成复习提醒：

```powershell
npm run cli -- review remind --date 2026-04-29
```

生成静态 Dashboard 快照：

```powershell
npm run dashboard:today -- --date 2026-04-28 --db .\data\cache\codex-recall.db --output-dir .\data
```

不连接 Anki 跑完整日流程：

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-28 --debug
```

使用 JSON fixture 而不是本地实时 session：

```powershell
npm run cli -- run daily --date 2026-04-28 --input .\data\fixtures\codex-export-2026-04-28.json
```

## 配置说明

### 重要环境变量

| 变量 | 作用 | 默认值 |
| --- | --- | --- |
| `ANKI_CONNECT_DISABLED` | 设为 `1` 时禁用实时 Anki 集成 | 未设置 |
| `ANKI_CONNECT_BASE_URL` | AnkiConnect 地址 | `http://127.0.0.1:8765` |
| `ANKI_DECK_NAME` | 目标 Deck | `Codex Recall` |
| `ANKI_MODEL_NAME` | 目标 Note Type | `Codex Recall Basic` |
| `NOTION_API_KEY` | Notion 集成 Token | 未设置 |
| `NOTION_DAILY_DB_ID` | Daily Summary 对应的 Notion 数据库 | 未设置 |
| `NOTION_CARDS_DB_ID` | Cards 对应的 Notion 数据库 | 未设置 |

### 默认本地路径

不额外传 CLI 参数时，运行时默认使用：

- session 输入：`~/.codex/sessions`
- archived session 输入：`~/.codex/archived_sessions`
- SQLite 数据库：`data/cache/codex-recall.db`
- 产物输出目录：`data/`

### 自动化输出

自动化脚本会把 JSON 结果写到：

- `data/automation/evening-daily-YYYY-MM-DD.json`
- `data/automation/morning-review-YYYY-MM-DD.json`

## 项目结构

```text
src/
  core/         领域逻辑与确定性流水线规则
  adapters/     Codex 来源、SQLite、Anki、Notion、产物输出
  host/         CLI、运行时、自动化、Dashboard 入口
  ui/           Today Dashboard 渲染
tests/          单元测试与集成风格测试
docs/           计划与技术设计文档
data/           Fixtures、缓存与本地产物
```

架构说明：

- `core` 负责提取逻辑、去重规则和流水线编排
- `adapters` 负责 Codex 导入、SQLite 持久化、Anki 同步和可选 Notion 同步
- `host` 负责 CLI 契约、运行时装配、自动化入口和 Dashboard 入口
- `ui` 负责 Today Dashboard 展示层

## 开发方式

常用开发命令：

```powershell
npm install
npm run check
npm test
npm run cli -- run daily --date 2026-04-28 --dry-run --debug
```

推荐开发流程：

1. 本地调试时先禁用 Anki
2. 先跑 `--dry-run --debug`
3. 提交前跑 `npm run check`
4. 发版或合并前跑 `npm test`

## 常见问题

### `npm run cli` 一运行就失败

先检查：

- 你是否已经在仓库目录里
- 是否已经跑过 `npm install`
- Node.js 版本是否至少是 24

### Anki 同步失败

检查：

- Anki 是否正在运行
- AnkiConnect 是否安装并启用
- 目标 Deck 和 Note Type 是否存在
- Note Type 是否包含项目要求的字段

如果你只是想测试主流程，可以临时禁用 Anki：

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
```

### 没有检测到本地 Session

检查：

- `~/.codex/sessions` 是否存在
- 你是否在正确的用户环境下运行
- 是否需要显式传 `--sessions-root` / `--archived-sessions-root`

### Dashboard 一直显示 onboarding

这通常意味着以下之一还没完成：

- 本地 session 初始化还没有完成
- 你导入的历史日期里存在 partial day
- 仍有稳定历史日期尚未完成 setup acknowledgement

可以重新打开 `dashboard today --serve`，然后完成 `Start from now`、`Refresh today` 或 `Import selected history`。

## 当前状态

这个仓库目前仍处于活跃的 MVP 开发阶段，但当前版本已经覆盖：

- 以 Anki 为核心的每日工作流
- 本地 Codex session 的 onboarding 与刷新
- 复习提醒生成
- Today Dashboard 渲染
- 可选的 Notion 发布
- 对 import、onboarding、refresh 行为的较完整本地测试覆盖

## 相关文档

- [English README](./README.md)
- [Anki Dashboard MVP 计划](./docs/anki-plan-v2.md)
- [技术设计 v2](./docs/technical-design-v2.md)
- [本地 Session 导入计划](./docs/local-session-import-plan.md)

## 许可证

仓库当前还没有提供 `LICENSE` 文件。

在正式发布许可证之前，请把它视为 source-available，而不是已经明确开源授权的仓库。
