# codex-recall Anki Dashboard MVP Implementation Plan

## Goal Description

将 `codex-recall` 从“本地生成复习计划并以 Notion 和本地 scheduler 为主要体验”的方向，演进为一个本地优先、可重复执行、可增量处理的 `Codex -> Anki` 学习沉淀系统，并在 MVP 中补上一个轻量但体验更好的 Web `Today` Dashboard。

本计划默认以 `TypeScript + Node.js + SQLite` 为工程主线，MVP 聚焦于：

- 采集 Codex 线程
- 提取值得沉淀的学习点
- 生成高质量知识卡
- 通过 `AnkiConnect` 写入或更新 Anki
- 从 Anki 读取到期复习信息生成提醒摘要
- 用 Dashboard 展示“今天学了什么”和“今天该复习什么”
- 可选地将每日学习总结与当天新增知识点发布到 Notion

该计划明确要求基于当前代码库迁移，而不是从零重写。现有的 collector、extractor、cards、SQLite、CLI、automation 结构应优先复用；需要被替换的是下游目标和用户主体验：Anki 成为复习真源，Notion 降级为可选输出，Dashboard 成为用户的日视图入口。

## Acceptance Criteria

Following TDD philosophy, each criterion includes positive and negative tests for deterministic verification.

- AC-1: 线程采集与标准化流程必须继续支持按日期增量导入，并在迁移后保持本地线程真源稳定。
  - Positive Tests (expected to PASS):
    - 给定某天的有效线程导出样例，`codex-recall collect --date 2026-04-06 --dry-run` 输出稳定的标准化线程列表，包含 `thread_id`、`title`、`created_at`、`messages`、`source`。
    - 对同一日期重复执行 `collect`，SQLite 不会重复写入线程；当线程内容变化时，相关提取、卡片和同步状态被正确标记为需要更新。
  - Negative Tests (expected to FAIL):
    - 输入缺失关键字段、时间戳不合法或日期无法解析时，命令以非零状态退出，并返回明确校验错误，不写入脏数据。
    - 线程日期归属无法明确判定时，系统不得静默吞掉输入或错误归档到其他日期。

- AC-2: 学习提取流程必须继续区分“值得沉淀”与“事务性内容”，并支撑每日总结、制卡和 Dashboard 展示。
  - Positive Tests (expected to PASS):
    - 给定包含真实问题解决过程的线程，`extract` 输出 `problem`、`resolution`、`learned_points`、`review_worthy_points`、`worth_recording`、`tags`。
    - 给定纯事务性、重复性或低迁移价值线程，`worth_recording` 为 `false`，并且该线程不会进入制卡、Anki 同步和每日知识摘要队列。
  - Negative Tests (expected to FAIL):
    - 提取结果缺失核心字段时，结果不会被标记为有效学习提取，也不会推进到 `cards generate`、`anki sync` 或 dashboard summary。
    - 一条线程已经被判定为低价值，却仍然产出卡片或出现在“今日新增知识点”中时，测试应失败。

- AC-3: 卡片生成流程必须产出适合映射到固定 Anki note type 的高质量知识卡，并对重复知识点执行稳定去重。
  - Positive Tests (expected to PASS):
    - `cards generate --date 2026-04-06` 生成的卡片至少包含 `question`、`answer`、`key_points`、`tags`、`source_thread_ids`、`first_learned_at`、`canonical_key`。
    - 同一知识点来自不同线程或跨日重复输入时，会被去重或合并，而不是生成明显重复卡片。
    - 当同一知识点再次出现时，系统生成“更新已有卡片”的结果，而不是无条件新建。
  - Negative Tests (expected to FAIL):
    - 单张卡片同时覆盖多个独立知识点、题干严重依赖上下文、答案过长或不适合独立复习时，卡片质量校验不通过。
    - 无稳定 `canonical_key` 或 dedupe 规则时，系统不得静默生成重复 Anki note。

- AC-4: Anki 同步必须通过 `AnkiConnect` 完成，并使用固定默认 deck 与固定默认 note type。
  - Positive Tests (expected to PASS):
    - `anki sync --date 2026-04-06` 能将当日新增或变更卡片写入或更新到默认 deck，并在本地保存 `anki_note_id`、`anki_card_ids` 或等价远端标识。
    - 同一知识点再次同步时会更新已有 Anki note，而不是重复创建。
    - 当同步失败时，本地保留卡片、同步状态和重试信息，后续可安全重试。
  - Negative Tests (expected to FAIL):
    - `AnkiConnect` 不可用、Anki 未启动、默认 deck 不存在或默认 note type 缺失关键字段时，系统必须返回显式错误，而不是误标记为成功。
    - 卡片发生新变化后若仍沿用旧的成功状态而未重新排队同步，测试应失败。

- AC-5: `run daily` 必须默认完成核心 Anki 路径，而 `Notion` 保持单独的可选发布步骤。
  - Positive Tests (expected to PASS):
    - `run daily --date 2026-04-06` 默认执行 collect、extract、cards generate、anki sync，并返回可审计的汇总结果。
    - 当 Notion 未配置或不可用时，`run daily` 仍可作为核心路径成功完成。
    - 若用户单独执行 `notion sync --date 2026-04-06`，系统会发布每日总结和当天新增知识点。
  - Negative Tests (expected to FAIL):
    - `run daily` 因 Notion 缺失而整体失败时，测试应失败。
    - 文档或实现若把 Notion 重新定义为默认主路径的一部分，契约测试应失败。

- AC-6: 复习提醒必须以 Anki 的到期结果为对外真源，且 MVP 只提供摘要与引导，不替代 Anki review flow。
  - Positive Tests (expected to PASS):
    - `review remind --date 2026-04-07` 能读取 Anki 当日到期内容，并输出至少包含 `date`、`due_count`、`topics`、可选卡片预览和跳转动作的数据。
    - Dashboard 的到期复习数据来源与 `review remind` 保持一致，且基于 Anki，而不是本地 scheduler。
    - 用户能从 Dashboard 或提醒结果中明确进入 Anki 完成实际复习。
  - Negative Tests (expected to FAIL):
    - 系统仍以本地 `review_stage`、`next_review_at` 作为“今天该复习什么”的对外真源时，测试应失败。
    - Dashboard 若尝试在 MVP 内完整替代 Anki 的答题与评分流程，范围审查应失败。

- AC-7: MVP 必须包含一个轻量但体验良好的 Web Dashboard，并以 `Today` 页面为主入口。
  - Positive Tests (expected to PASS):
    - Dashboard 主入口为 `Today` 页面，展示今日学习总结、今日新增知识点或卡片、今日到期复习摘要，以及进入 Anki 的动作。
    - Dashboard 在桌面和移动尺寸下都能正常访问，并明显优于默认 Anki UI 的可读性与信息组织。
    - 当部分数据不可用时，Dashboard 仍能优雅降级并显示已知信息。
  - Negative Tests (expected to FAIL):
    - 页面只暴露调试信息或原始 JSON，而没有用户可读的学习视图时，验收失败。
    - 若 Dashboard 的需求膨胀为完整知识管理产品或完整 review frontend，范围审查应失败。

- AC-8: 宿主层、核心层与适配器层必须继续保持薄宿主、厚核心边界，且迁移工作不能把业务规则散落到 UI、skill 或 automation 中。
  - Positive Tests (expected to PASS):
    - `src/core/` 只包含学习提取、卡片质量、去重和流水线编排逻辑，不直接依赖 Anki、Notion、Web UI 或 automation 文件。
    - `src/adapters/` 负责 Codex source、SQLite、AnkiConnect、Notion 和 dashboard 所需的数据适配。
    - `src/host/` 负责 CLI、automation、配置和 UI runtime 注入，不直接承载核心业务规则。
  - Negative Tests (expected to FAIL):
    - skill、automation 或 UI 页面中直接实现卡片去重、SQLite 更新或复习判定逻辑时，边界测试应失败。
    - `core` 直接拼接 `AnkiConnect` HTTP 请求或引用 Web UI 运行时细节时，测试应失败。

- AC-9: 可开发性、可调试性与迁移安全性必须覆盖新的 Anki + Dashboard + optional Notion 闭环。
  - Positive Tests (expected to PASS):
    - `collect`、`extract`、`cards generate`、`anki sync`、`run daily`、`review remind`、`notion sync` 支持适用的 `--date`、`--dry-run`、`--debug`、`--force`、`--limit` 参数。
    - 仓库提供样例数据、mock Anki 适配器或 HTTP stub，以及 dashboard 所需的本地开发入口，使开发者无需真实 Anki 会话也能验证主要行为。
    - 本地存储中可追踪线程处理状态、卡片去重状态、Anki 同步状态、Notion 发布状态与失败重试信息。
  - Negative Tests (expected to FAIL):
    - 若开发者必须依赖真实 Anki、真实 Notion 和手工数据库改动才能跑通 MVP，开发性测试应失败。
    - 若从当前代码库迁移到新方向需要不可审计的手工清理脚本或人工数据修复，迁移测试应失败。

## Path Boundaries

Path boundaries define the acceptable range of implementation quality and choices.

### Upper Bound (Maximum Acceptable Scope)

实现一个完整的本地优先 MVP，包含：

- 基于导出文件或本地记录的线程采集与增量处理
- 结构化学习提取与高质量卡片生成
- 基于固定默认 deck 和 note type 的 Anki 幂等同步
- 从 Anki 到期队列生成复习提醒摘要
- 一个轻量但视觉完成度较高的 `Today` Dashboard
- 可选的每日 Notion 发布页，包含 summary 与当天新增知识点
- 明确的 `host / core / adapters / skills / automation / ui` 分层
- 可用于本地开发的样例、mock 适配器、自动化入口和测试

该上界允许为未来保留更强的 UI、周报、知识列表页、更多配置项和 Notion 展示增强，但不要求在 MVP 内完成桌面通知、完整 review frontend 或全量知识管理产品。

### Lower Bound (Minimum Acceptable Scope)

实现一个能稳定跑通的单用户 MVP，至少包含：

- 一种可重复使用的线程输入格式
- 一个可增量执行并默认同步到 Anki 的 `run daily`
- 一个可写入或更新 Anki 的 `anki sync`
- 一个基于 Anki 到期结果输出摘要的 `review remind`
- 一个展示今日学习总结、今日新增知识点和到期复习摘要的 `Today` 页面
- 一个独立可选的 `notion sync`
- SQLite 本地状态保存和明确的宿主层/核心层边界

若缺少上述任一项，则不足以支撑“Codex 学习沉淀 + Anki 主复习系统 + Dashboard 日视图 + 可选 Notion 输出”的闭环。

### Allowed Choices

- Can use: `TypeScript`、`Node.js`、`SQLite`、`zod` 或等价 schema 校验库、HTTP client、`AnkiConnect`、现有 CLI/host 架构、轻量 Web UI 技术栈、文件夹具、mock adapter、声明式 skill 文档。
- Can use: 复用当前 `src/core/`、`src/host/`、`src/adapters/` 的结构，并按需要新增 `src/adapters/anki/`、UI 入口或等价抽象。
- Can use: 暂时保留部分旧的 Notion 或本地 scheduler 字段作为迁移兼容层，只要它们不再是对外主体验真源。
- Cannot use: 在 MVP 内重建完整 Anki review 体验、继续把本地 scheduler 作为对外复习真源、把业务规则隐藏到 prompt、UI 页面或 automation 脚本中、把主闭环强绑定到真实桌面 Anki 和真实 Notion 环境。

> **Note on Deterministic Designs**: 本项目对“Anki 为复习真源”“Notion 为可选输出”“Today Dashboard 为主入口”“固定默认 deck/note type”有较强约束，因此上界与下界在架构原则上较接近，主要差异体现在 UI 完成度、测试深度与迁移兼容范围。

## Feasibility Hints and Suggestions

> **Note**: This section is for reference and understanding only. These are conceptual suggestions, not prescriptive requirements.

### Conceptual Approach

可采用如下分层作为一条可行实现路径：

```text
docs/
  superpowers/specs/
  anki-plan-v2.md
  technical-design-v2.md
src/
  core/
    extractor/
    cards/
    pipeline/
    summary/
  adapters/
    codex-source/
    storage/sqlite/
    anki/
    notion/
  host/
    cli/
    automation/
    runtime/
  ui/
    today/
    shared/
data/
  fixtures/
  raw/
  dashboard/
skills/
  codex-recall-workflow/
    SKILL.md
```

建议的运行方式：

1. `host/cli` 解析命令与配置，构造运行上下文。
2. `adapters/codex-source` 读取线程导出并标准化。
3. `core` 层完成学习提取、每日总结、卡片生成和去重。
4. `adapters/storage/sqlite` 负责持久化线程、卡片、每日资产、同步状态和远端映射。
5. `adapters/anki` 负责 `AnkiConnect` 读写、默认 deck / note type 校验和到期队列读取。
6. `adapters/notion` 只负责可选的每日知识发布。
7. `ui` 层消费 host 或 adapter 提供的已整形数据，展示 `Today` 页面并提供跳转到 Anki 的动作。
8. `host/automation` 只触发 `run daily` 和 `review remind`，不直接承载核心规则。

### Relevant References

- `D:\Projects\codex-spaced\docs\superpowers\specs\2026-04-06-codex-recall-anki-design.md` - 本次生成 plan 的直接输入 spec。
- `D:\Projects\codex-spaced\docs\anki-plan.md` - 旧的 Anki 迁移 plan，可作为不含 Dashboard 的参考版本。
- `D:\Projects\codex-spaced\src\core\cards.ts` - 现有卡片生成逻辑，是稳定 dedupe 与 Anki 映射的起点。
- `D:\Projects\codex-spaced\src\core\pipeline.ts` - 现有日流水线编排入口，可演进为新的 daily path。
- `D:\Projects\codex-spaced\src\host\cli.ts` - 现有 CLI 合同入口，后续要围绕 `anki sync`、`review remind` 和 dashboard 数据输出调整。
- `D:\Projects\codex-spaced\src\host\app.ts` - 现有宿主编排入口，适合承接新的主工作流。
- `D:\Projects\codex-spaced\src\host\automation\evening-daily.ts` - 晚间日跑自动化入口，适合作为新的 daily 核心触发点。
- `D:\Projects\codex-spaced\src\host\automation\morning-review.ts` - 早间复习入口，适合作为 `review remind` 演进起点。
- `D:\Projects\codex-spaced\src\adapters\storage\sqlite\repository.ts` - 当前 SQLite 状态模型集中位置。
- `D:\Projects\codex-spaced\src\adapters\notion\client.ts` - 现有 Notion 适配器，可降级为可选输出层。

## Dependencies and Sequence

### Milestones
1. Milestone 1: 固化新的产品边界与公共契约
   - Phase A: 明确 `run daily`、`anki sync`、`review remind`、`notion sync` 和 Dashboard `Today` 页的数据合同。
   - Phase B: 明确 Anki 的默认 deck、默认 note type、固定字段映射和 Dashboard 展示字段。
2. Milestone 2: 调整本地状态模型以支撑 Anki 与每日视图
   - Phase A: 在现有卡片和同步状态模型上补齐 Anki note/card id 与日视图所需聚合数据。
   - Phase B: 设计迁移方案，确保从当前代码库平滑演进，不破坏既有本地数据。
3. Milestone 3: 打通 Anki 核心闭环
   - Phase A: 实现 `AnkiConnect` 适配器、默认 deck / note type 校验、创建/更新/读取接口。
   - Phase B: 在 `run daily` 中完成幂等 Anki 同步，并保证失败可重试。
4. Milestone 4: 打通提醒与日视图数据层
   - Phase A: 实现基于 Anki 到期结果的 `review remind`。
   - Phase B: 形成 `Today` 页面所需的数据整形接口，覆盖 summary、新增知识点和到期复习摘要。
5. Milestone 5: 引入轻量 Dashboard
   - Phase A: 实现 `Today` 页面及基础 UI 容器。
   - Phase B: 打磨桌面和移动端表现，并补足进入 Anki 的动作。
6. Milestone 6: 处理 Notion 可选输出与旧方向收口
   - Phase A: 将 `notion sync` 收敛为独立可选发布步骤，输出每日总结和当天新增知识点。
   - Phase B: 降级或重定义旧的本地 review / Notion-first 路径，避免与新主体验冲突。
7. Milestone 7: 完成验证与运维加固
   - Phase A: 增加 mock Anki、Notion、Dashboard 数据测试与 dry-run 诊断。
   - Phase B: 补充 `Technical Design v2` 与后续任务拆解。

相对依赖关系如下：

- 在未定义默认 deck / note type 和字段映射前，不应开始真实的 Anki 写入实现。
- 在未定义 `Today` 页的数据合同前，不应开始 UI 具体开发，否则容易反复返工。
- 在未明确 Anki 为提醒真源前，不应继续扩展本地 scheduler 的对外语义。
- 在未把 Notion 收敛为独立可选发布步骤前，不应把它重新耦合进 `run daily` 默认成功路径。
- 在未建立 mock Anki 和基础 UI 测试路径前，不应把 MVP 的可开发性绑到真实桌面环境。

## Implementation Notes

### Code Style Requirements
- Implementation code and comments must NOT contain plan-specific terminology such as "AC-", "Milestone", "Step", "Phase", or similar workflow markers
- These terms are for plan documentation only, not for the resulting codebase
- Use descriptive, domain-appropriate naming in code instead
- Keep business rules in `core` and keep `host`, `skills`, `automation`, and UI layers declarative and thin
- Treat Anki as the external review authority in user-facing flows, even if temporary migration fields remain locally for compatibility
- Keep Dashboard presentation logic separate from core learning and sync rules

--- Original Design Draft Start ---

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

--- Original Design Draft End ---
