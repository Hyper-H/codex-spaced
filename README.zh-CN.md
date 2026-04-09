# codex-spaced

[English](./README.md) | [简体中文](./README.zh-CN.md)

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-local--first-003B57?logo=sqlite&logoColor=white)
![Review Model](https://img.shields.io/badge/Review-Anki--first-7A3E9D)
![Status](https://img.shields.io/badge/Status-MVP%20in%20progress-EA580C)

将 Codex 对话转化为结构化学习资产，同步高价值知识卡到 Anki，并通过轻量化 Dashboard 展示每日学习与复习视图。

`codex-spaced` 是一个本地优先的学习沉淀系统，面向那些高频使用 Codex 解决真实问题、并希望把这些过程沉淀为长期知识的人。

<a id="zh-quick-links"></a>

## 快速导航

- [项目简介](#zh-overview)
- [为什么做这个项目](#zh-why)
- [工作流](#zh-workflow)
- [核心能力](#zh-features)
- [适合谁使用](#zh-audience)
- [当前产品模型](#zh-product-model)
- [技术栈](#zh-tech-stack)
- [快速开始](#zh-quick-start)
- [命令参考](#zh-commands)
- [自动化](#zh-automation)
- [项目结构](#zh-structure)
- [设计原则](#zh-principles)
- [当前状态](#zh-status)
- [文档](#zh-docs)

<a id="zh-overview"></a>

## 项目简介

它不会把 AI 对话当成一次性聊天记录，而是把这些对话转成：

- 结构化学习提取结果
- 去重后的知识卡片
- 可直接进入 Anki 的复习材料
- 一个回答以下问题的每日 Dashboard：
  - 我今天学到了什么？
  - 今天新增了哪些知识？
  - 接下来应该复习什么？
- 可选的 Notion 每日发布内容

项目的核心产品方向是：

- `Anki` 是主要复习引擎
- `Notion` 是可选的发布与输出层
- 项目自身负责提取、制卡、同步和每日 Dashboard

<a id="zh-why"></a>

## 为什么做这个项目

当你高频使用 Codex 时，常常会：

- 解决真实 bug
- 学到新的概念
- 在动手过程中理解架构
- 过几天就忘记细节

`codex-spaced` 的目标就是补上这个缺口。

它沉淀的是工作中真实学到的内容，而不是人为制造的刷题式记忆卡片；它把 Codex 线程变成可复用、可复习的长期知识。

<a id="zh-workflow"></a>

## 工作流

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

<a id="zh-features"></a>

## 核心能力

- 基于 `TypeScript + Node.js + SQLite` 的本地优先流水线
- 支持按日期增量收集线程
- 从 Codex 导出中提取结构化学习点
- 生成高质量、去重后的知识卡
- 通过 `AnkiConnect` 同步，并保留本地映射和可重试的同步状态
- 基于 Anki 的复习提醒流程
- 提供 `Today` Dashboard 展示每日学习和复习视图
- 可选地把每日摘要和卡片发布到 Notion
- 通过 fixture 和 mock transport 在无 Anki 的情况下测试主流程

<a id="zh-audience"></a>

## 适合谁使用

这个项目尤其适合：

- 高频使用 Codex 的开发者
- 想把 AI 对话沉淀成长期知识的人
- 已经习惯用 Anki 做复习的人
- 希望采用本地优先工作流，同时保留可选 Notion 输出的人

<a id="zh-product-model"></a>

## 当前产品模型

### 主系统

- Codex 是学习对话来源
- SQLite 是本地运行时事实源
- Anki 是主要复习引擎

### 次系统

- Notion 是可选的
- 它用于每日学习输出，而不是主复习路径

### Dashboard

- Dashboard 是可视化层，不替代 Anki 复习
- 主页面是 `Today`
- 它会展示：
  - 当日学习摘要
  - 新增或触达的卡片
  - 到期复习摘要
  - 返回 Anki 的跳转入口

<a id="zh-tech-stack"></a>

## 技术栈

- `TypeScript`
- `Node.js`
- `SQLite`
- `AnkiConnect`
- 可选的 `Notion API`

<a id="zh-quick-start"></a>

## 快速开始

### 环境要求

- `Node.js >= 24`
- 完整同步流程需要 `Anki + AnkiConnect`
- 本地 `~/.codex/sessions` 下的 Codex session 文件

### 1. 安装依赖

```powershell
npm install
```

### 2. 安装并打开 Anki

如果你要使用完整主流程，需要：

- 安装 `Anki`
- 安装并启用 `AnkiConnect`
- 保持 Anki 本地运行

默认运行时假设：

- AnkiConnect 地址：`http://127.0.0.1:8765`
- Deck：`Codex Recall`
- Note Type：`Codex Recall Basic`

### 3. 准备 Codex 导出文件

默认产品路径会直接读取本地 Codex session 文件：

```text
~/.codex/sessions
~/.codex/archived_sessions
```

正常使用主流程时，不需要再手工准备 JSON 导出。

手工 JSON 输入仍然保留为 debug、fixture 和 fallback 模式，可通过 `--input` 显式启用。

### 4. 运行主流程

```powershell
npm run cli -- run daily --date 2026-04-03
```

这条命令会：

1. 收集线程
2. 提取学习点
3. 生成知识卡
4. 同步卡片到 Anki

### 5. 仅本地预览模式

如果你想在没有运行 Anki 的情况下先体验整个流程：

```powershell
$env:ANKI_CONNECT_DISABLED = "1"
npm run cli -- run daily --date 2026-04-03 --dry-run --debug
```

这个模式适合用来：

- 检查提取质量
- 预览知识卡
- 验证摘要输出
- 在本地测试 Dashboard 生成

<a id="zh-commands"></a>

## 命令参考

### 主要命令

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

### 使用示例

生成复习提醒：

```powershell
npm run cli -- review remind --date 2026-04-04
```

生成本地 Dashboard 快照：

```powershell
npm run dashboard:today -- --date 2026-04-04 --db .\data\cache\codex-recall.db --output-dir .\data
```

启动交互式本地 Dashboard 服务：

```powershell
npm run cli -- dashboard today --date 2026-04-04 --serve
```

显式导入某一天的本地 session：

```powershell
npm run cli -- import local --date 2026-04-04
```

预览历史导入范围：

```powershell
npm run cli -- import history --from 2026-04-01 --to 2026-04-07 --dry-run
```

刷新今天已经稳定的 session：

```powershell
npm run cli -- refresh today
```

可选的 Notion 发布：

```powershell
$env:NOTION_API_KEY = "your_notion_token"
$env:NOTION_DAILY_DB_ID = "your_daily_db_id"
$env:NOTION_CARDS_DB_ID = "your_cards_db_id"
npm run cli -- notion sync --date 2026-04-04
```

自定义 Anki 配置：

```powershell
$env:ANKI_CONNECT_BASE_URL = "http://127.0.0.1:8765"
$env:ANKI_DECK_NAME = "My Deck"
$env:ANKI_MODEL_NAME = "My Note Type"
npm run cli -- anki sync --date 2026-04-04
```

JSON fallback 用于 fixture / debug：

```powershell
npm run cli -- run daily --date 2026-04-03 --input .\data\fixtures\codex-export-2026-04-03.json
```

<a id="zh-automation"></a>

## 自动化

晚间每日运行：

```powershell
npm run automation:daily -- 2026-04-04
```

早间复习提醒：

```powershell
npm run automation:review -- 2026-04-05
```

<a id="zh-structure"></a>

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

### 架构说明

`core` 负责提取逻辑、卡片质量规则、去重规则和流水线编排。

`adapters` 负责线程导入、SQLite 持久化、Anki 同步和可选的 Notion 发布。

`host` 负责 CLI 契约、运行时装配、自动化入口和 Dashboard 入口。

`ui` 负责 `Today` Dashboard 的展示层。

<a id="zh-principles"></a>

## 设计原则

- 默认本地优先
- 薄 Host，厚 Core
- Anki-first 复习模型
- Notion 是可选发布层，不是主路径
- 即使没有桌面依赖也要具备可测试性
- 为自动化保留稳定命令契约

<a id="zh-status"></a>

## 当前状态

这个仓库目前处在活跃的 MVP 开发阶段。

当前实现已经覆盖：

- 以 Anki 为核心的每日工作流
- 复习提醒生成
- Dashboard 生成
- 可选的 Notion 发布
- 主流程的本地测试覆盖

项目仍在通过实现与评审循环持续收敛，因此在 MVP 最终定型前，部分契约还可能继续调整。

<a id="zh-docs"></a>

## 文档

- [Anki Dashboard MVP 计划](./docs/anki-plan-v2.md)
- [技术设计 v2](./docs/technical-design-v2.md)
