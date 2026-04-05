# codex-recall Anki MVP Implementation Plan

## Goal Description

将 `codex-recall` 从“本地生成复习计划并以 Notion 为主要落点”的方向，调整为一个本地优先、可重复执行、可增量处理的 `Codex -> Anki` 学习沉淀后台。

新的 MVP 主线仍以 `TypeScript + Node.js + SQLite` 为工程基础，但产品闭环调整为：

- 采集 Codex 线程
- 提取值得沉淀的学习点
- 生成高质量的一问一卡内容
- 通过 `AnkiConnect` 写入或更新 Anki
- 从 Anki 读取当日到期卡片并生成复习提醒

在这个方向下，Anki 是长期复习与调度的真源；本地系统负责“识别学习价值、生成卡片、做去重与同步、输出提醒”，而不再把自建 `review_stage / next_review_at` 作为对外主调度能力。

现有仓库中已经存在的线程采集、学习提取、卡片生成、SQLite 存储和 CLI 结构应尽可能复用，但需要围绕 Anki 重新定义下游同步与提醒边界。Notion 可以保留为未来的可选归档方向，但不再是此 MVP 的硬门槛。

## Acceptance Criteria

Following TDD philosophy, each criterion includes positive and negative tests for deterministic verification.

- AC-1: 线程采集与标准化流程必须继续支持按日期增量导入，并保持稳定的本地线程真源。
  - Positive Tests (expected to PASS):
    - 给定某天的有效线程导出样例，`codex-recall collect --date 2026-04-05 --dry-run` 能输出稳定的标准化线程列表，包含 `thread_id`、`title`、`created_at`、`messages`、`source`。
    - 对同一日期重复执行 `collect`，SQLite 中不会重复写入已处理线程；当线程内容变化时，系统会标记相关下游产物需要重算。
  - Negative Tests (expected to FAIL):
    - 输入文件缺失关键字段、时间戳格式不合法或日期无法解析时，命令以非零状态退出，并返回明确校验错误，不写入脏数据。
    - 未指定有效日期、或日期与线程本地日期归属不一致且无法被明确判定时，命令拒绝继续，而不是静默吞掉数据。

- AC-2: 学习提取流程必须继续区分“值得沉淀”与“事务性内容”，并输出适合制卡的结构化学习结果。
  - Positive Tests (expected to PASS):
    - 给定包含真实问题解决过程的线程，`extract` 输出 `problem`、`resolution`、`learned_points`、`review_worthy_points`、`worth_recording`、`tags`。
    - 给定纯事务性、重复性或低迁移价值线程，`worth_recording` 被判定为 `false`，并且该线程不会进入制卡和 Anki 同步队列。
  - Negative Tests (expected to FAIL):
    - 提取结果缺失核心字段或字段为空时，不会被标记为有效学习提取，也不会推进到 `cards generate` 或 `anki sync`。
    - 一条线程已经被判定为低价值，却仍然产出可同步卡片或提醒内容时，测试应失败。

- AC-3: 卡片生成流程必须产出可映射到 Anki note 的高质量知识卡，并提供稳定去重键。
  - Positive Tests (expected to PASS):
    - `cards generate --date 2026-04-05` 生成的卡片至少包含 `question`、`answer`、`key_points`、`tags`、`source_thread_ids`、`first_learned_at`、`canonical_key`。
    - 同一知识点来自不同线程或跨日重复输入时，会被去重或合并，而不是生成明显重复的 Anki note。
    - 卡片输出能稳定映射到目标 deck、note type 和字段结构，即使实际映射在 `anki sync` 阶段完成。
  - Negative Tests (expected to FAIL):
    - 单张卡片同时覆盖多个独立知识点、题干依赖上下文、答案过长或不适合独立复习时，卡片质量校验不通过。
    - 缺少稳定 `canonical_key` 或无法判断是否应合并时，系统不得静默创建重复 note。

- AC-4: Anki 同步必须通过 `AnkiConnect` 完成写入或更新，并保持本地状态为同步真源。
  - Positive Tests (expected to PASS):
    - `anki sync --date 2026-04-05` 能将当日新增或变更卡片写入/更新到目标 deck，并在本地保存 `anki_note_id`、`anki_card_ids` 或等价远端标识。
    - 同一张本地卡片再次同步时会优先执行幂等更新，而不是创建重复 note。
    - 当同步失败时，本地保留卡片、同步状态和重试信息，后续可安全重试。
  - Negative Tests (expected to FAIL):
    - `AnkiConnect` 不可用、Anki 未启动、deck 不存在或 note model 缺失关键字段时，系统必须返回显式错误，而不是把本地状态误记为成功。
    - 已发生新变更的卡片如果保留旧的成功标记或旧远端映射而未重新排队同步，测试应失败。

- AC-5: 每日复习提醒必须从 Anki 的到期结果构建，而不是继续依赖本地自建调度作为对外真源。
  - Positive Tests (expected to PASS):
    - `review remind --date 2026-04-06` 或等价命令能读取 Anki 当日到期内容，并输出提醒载荷，至少包含 `date`、`due_count`、`topics` 和可选卡片预览。
    - `run review --date 2026-04-06` 若被保留，语义应明确等价于“读取 Anki 到期队列并生成提醒”，而不是本地重新排程。
    - 在 dry-run、fixture 或 mock adapter 模式下，提醒流可在无真实 Anki 运行时被确定性验证。
  - Negative Tests (expected to FAIL):
    - 系统仍以本地 `review_stage`、`next_review_at` 决定“今天该复习什么”并对外输出结果时，测试应失败。
    - 提醒流在无网络、无 AnkiConnect 或远端返回异常时静默回退为过期本地调度结果，测试应失败。

- AC-6: 宿主层、核心层与适配器层必须继续保持薄宿主、厚核心边界，Anki 逻辑不得泄漏进 `core` 之外的不稳定位置。
  - Positive Tests (expected to PASS):
    - `src/core/` 只包含线程处理、学习提取、卡片质量、去重规则和编排逻辑，不直接依赖 `AnkiConnect`、Notion API、automation 文件或 skill prompt。
    - `src/adapters/anki/` 或等价适配器层负责 HTTP 协议、deck/model 校验、远端读写与错误映射。
    - `src/host/` 负责 CLI 参数解析、配置加载、automation 入口与运行时注入，自动化只调用稳定 CLI 或 host contract。
  - Negative Tests (expected to FAIL):
    - Skill、automation 或脚本文件直接嵌入卡片去重、Anki note 生成、SQLite 更新或 reminder 规则时，架构边界测试应失败。
    - `core` 代码直接拼接 `AnkiConnect` HTTP 请求或引用运行时环境变量时，边界测试应失败。

- AC-7: CLI、skill 与 automation 入口必须围绕 Anki 闭环重新定义，并保持可审计、可替换。
  - Positive Tests (expected to PASS):
    - CLI 至少稳定暴露 `collect`、`extract`、`cards generate`、`anki sync`、`review remind`、`run daily` 等入口；若保留 `run review`，其输出和语义需与提醒方向一致。
    - `skills/codex-recall-workflow/SKILL.md` 只描述触发场景、CLI 契约和人工协作边界，不重复业务规则。
    - 至少提供两个清晰的 automation 入口：晚间 `run daily` 和早间 `review remind`，并且二者都只依赖稳定 CLI 契约。
  - Negative Tests (expected to FAIL):
    - 文档、skill、automation 与 CLI 契约不一致，导致“同步到 Anki”和“生成复习提醒”存在多套入口语义时，契约测试应失败。
    - 自动化脚本绕过 CLI，直接读写数据库或直接拼接 Anki 请求时，集成测试应失败。

- AC-8: 可开发性、可迁移性与调试能力必须覆盖 Anki MVP 闭环，且不要求真实线上环境才能验证。
  - Positive Tests (expected to PASS):
    - `collect`、`extract`、`cards generate`、`anki sync`、`review remind`、`run daily` 支持适用的 `--date`、`--dry-run`、`--debug`、`--force`、`--limit` 参数。
    - 仓库提供样例输入、mock Anki 适配器或 HTTP stub、以及可重复的测试夹具，使开发者无需真实 Anki 会话也能跑通最小闭环。
    - SQLite 中可追踪线程处理状态、卡片去重状态、Anki 同步状态、失败重试信息和远端 id 映射。
  - Negative Tests (expected to FAIL):
    - 若系统只有在真实 Anki 正在运行、且手工预置 deck/model 后才能完成本地开发与测试，则本地可开发性测试应失败。
    - 若从当前代码库迁移到 Anki 方向时需要手工改数据库、手工删状态或依赖隐藏脚本清理历史数据，迁移测试应失败。

## Path Boundaries

Path boundaries define the acceptable range of implementation quality and choices.

### Upper Bound (Maximum Acceptable Scope)

实现一个完整的本地优先 CLI MVP，包含：

- 基于导出文件或本地记录的线程采集与增量处理
- 结构化学习提取与高质量卡片生成
- 面向 Anki 的稳定去重键与 note 映射
- 基于 `AnkiConnect` 的幂等同步、远端 id 回写和失败重试
- 从 Anki 到期队列生成每日提醒
- 明确的 `host / core / adapters / skills / automation` 分层
- 可用于本地开发的样例、mock 适配器、自动化入口和测试

该上界允许为未来保留 Notion 归档、周报、卡片筛选或更复杂的 deck/model 策略接口，但不要求在 MVP 内完成独立前端、云同步服务或自建 SRS 引擎。

### Lower Bound (Minimum Acceptable Scope)

实现一个能稳定跑通的单用户 MVP，至少包含：

- 一种可重复使用的线程输入格式
- 一个可增量执行的 `run daily`
- 一个可把卡片写入 Anki 的 `anki sync`
- 一个可读取 Anki 到期卡片并输出提醒的 `review remind`
- SQLite 本地状态保存，包括线程、卡片和同步映射
- 一个 skill 文档和两个 automation 命令约定
- 明确的宿主层与核心层边界

若缺少上述任一项，则不足以支撑“Codex 学习沉淀 + 自动制卡 + Anki 长期复习”的产品闭环。

### Allowed Choices

- Can use: `TypeScript`、`Node.js`、`SQLite`、`zod` 或等价 schema 校验库、HTTP client、`AnkiConnect`、文件夹具、mock adapter、声明式 skill 文档。
- Can use: 延续当前 `src/core/`、`src/host/`、`src/adapters/` 的结构，并在此基础上新增 `Anki` 适配层或等价抽象。
- Can use: 暂时保留现有 Notion 或本地 review 相关模块作为迁移中的兼容实现，只要它们不再是 MVP 的主闭环或对外真源。
- Cannot use: 在 MVP 内重新实现完整 SRS 算法、继续把本地 `review_stage / next_review_at` 作为对外主调度系统、把业务规则隐藏在 prompt 或 automation 脚本中、把测试强绑定到真实运行中的 Anki 桌面客户端。

> **Note on Deterministic Designs**: 本项目对“Anki 作为复习真源”“薄宿主、厚核心”“CLI 为唯一稳定宿主入口”有较强约束，因此上界与下界在架构原则上较接近，主要差异体现在迁移完整度、测试深度与兼容保留范围。

## Feasibility Hints and Suggestions

> **Note**: This section is for reference and understanding only. These are conceptual suggestions, not prescriptive requirements.

### Conceptual Approach

可采用如下分层作为一条可行实现路径：

```text
docs/
  codex-recall-anki-draft.md
  anki-plan.md
  technical-design-v2.md
src/
  core/
    collector/
    extractor/
    cards/
    quality/
    storage/
  adapters/
    codex-source/
    storage/sqlite/
    anki/
    artifacts/
  host/
    cli/
    automation/
    config/
data/
  fixtures/
  raw/
  reminders/
skills/
  codex-recall-workflow/
    SKILL.md
```

建议的运行方式：

1. `host/cli` 解析命令与配置，构造运行上下文。
2. `adapters/codex-source` 读取线程导出并标准化。
3. `core` 层完成提取、筛选、卡片生成和去重。
4. `adapters/storage/sqlite` 负责持久化线程、卡片、同步状态和远端映射。
5. `adapters/anki` 负责 `AnkiConnect` 读写与 schema 校验。
6. `host/automation` 只触发 `run daily` 与 `review remind`，不直接实现业务规则。

这种方式可以最大化复用当前仓库已经存在的本地流水线，同时把原先“自建复习调度 + Notion 输出”的下游部分替换为“Anki 同步 + 到期提醒”。

### Relevant References

- `D:\Projects\codex-spaced\docs\codex-recall-anki-draft.md` - 新方向草案，是本计划的直接输入源。
- `D:\Projects\codex-spaced\docs\plan.md` - 旧方向的 MVP 计划，可作为对比分层与验收写法的参考。
- `D:\Projects\codex-spaced\src\core\cards.ts` - 现有卡片生成逻辑，是迁移到 Anki note 映射的直接起点。
- `D:\Projects\codex-spaced\src\host\cli.ts` - 现有 CLI 契约入口，后续需要围绕 Anki 调整命令面。
- `D:\Projects\codex-spaced\src\host\app.ts` - 现有宿主编排入口，适合承接新 `run daily` / `review remind` 工作流。
- `D:\Projects\codex-spaced\src\adapters\storage\sqlite\repository.ts` - 当前 SQLite 状态模型与同步状态管理的集中位置。
- `D:\Projects\codex-spaced\src\adapters\notion\client.ts` - 旧方向的远端适配器，可参考其 schema 校验与失败处理方式，但不应继续作为 MVP 主闭环。
- `D:\Projects\codex-spaced\tests\notion-sync.test.ts` - 现有远端同步测试模式，可迁移为 Anki 同步测试结构。
- `D:\Projects\codex-spaced\skills\codex-recall-workflow\SKILL.md` - 当前 skill 合同，需要从 Notion / local review 语义调整到 Anki 闭环。

## Dependencies and Sequence

### Milestones
1. Milestone 1: 定义 Anki 方向的公共契约与迁移边界
   - Phase A: 固化 `anki sync`、`review remind`、`run daily` 的 CLI 语义与输出结构。
   - Phase B: 明确 Anki deck、note type、字段映射、去重键和本地远端 id 保存策略。
2. Milestone 2: 调整本地卡片与同步状态模型
   - Phase A: 在现有卡片域模型上补齐 Anki note 映射所需字段与约束。
   - Phase B: 设计并落地 SQLite 迁移，使远端 note/card id 与同步状态可追踪、可重试。
3. Milestone 3: 打通 Anki 同步闭环
   - Phase A: 实现 `AnkiConnect` 适配器、schema 校验、创建/更新/读取接口。
   - Phase B: 实现 `anki sync` 与 `run daily` 中的幂等同步和失败回写。
4. Milestone 4: 打通提醒流与自动化
   - Phase A: 实现 `review remind` 或等价入口，从 Anki due queue 构建提醒载荷。
   - Phase B: 更新 skill 文档与 automation 入口，使晚间和早间任务都只依赖稳定 CLI。
5. Milestone 5: 处理旧方向兼容与收口
   - Phase A: 识别并降级旧的 Notion / 自建 review 公共入口，避免与新闭环冲突。
   - Phase B: 保留必要迁移兼容，删除或标记不再作为 MVP 主路径的行为。
6. Milestone 6: 完成本地可开发性与验证加固
   - Phase A: 增加样例夹具、mock Anki 测试、错误路径测试和 dry-run 诊断。
   - Phase B: 基于本计划继续沉淀 `Technical Design v2` 与 `MVP Task Breakdown v2`。

相对依赖关系如下：

- 在未定义 deck / note type / 字段映射与远端 id 保存策略前，不应开始真正的 Anki 写入实现。
- 在未确定“Anki 是 reminder 真源”前，不应继续扩展本地调度对外语义。
- 在未建立 mock Anki 或可替代测试接口前，不应把最小闭环绑定到真实桌面环境。
- 在未清晰区分迁移兼容与 MVP 主路径前，不应同时维护两套对外公共工作流。

## Implementation Notes

### Code Style Requirements
- Implementation code and comments must NOT contain plan-specific terminology such as "AC-", "Milestone", "Step", "Phase", or similar workflow markers
- These terms are for plan documentation only, not for the resulting codebase
- Use descriptive, domain-appropriate naming in code instead
- Keep business rules in `core` and keep `host`, `skills`, and `automation` declarative and thin
- Treat Anki as the external review authority in user-facing flows, even if temporary migration fields remain locally for compatibility

--- Original Design Draft Start ---

# codex-recall Anki 方向 Draft

## 1. 项目定位

`codex-recall` 调整为一个围绕 Codex 工作流运行的学习采集与 Anki 制卡后台。

它不再自己承担完整的复习算法，而是把：

- Codex 线程中的学习行为
- 可复习的知识点
- 高质量的一问一卡内容

自动转换成 Anki 卡片，并把后续复习调度交给 Anki 本身。

一句话定义：

**把 Codex 中的学习型对话，自动转成 Anki 卡片，并用 Anki 管理长期复习。**

## 2. 核心思路

新方向下，系统职责收敛为四件事：

1. 收集 Codex 全量线程中的学习内容
2. 识别真正值得记忆的知识点
3. 自动生成质量可控的 Anki 卡片
4. 每天查询 Anki 到期内容并提醒用户复习

系统不再负责：

- 自己设计和维护完整 SRS 算法
- 自己维护长期 `review_stage / next_review_at` 作为主调度系统
- 重新实现 Anki 已经成熟提供的复习引擎

## 3. 为什么改成 Anki

相比自建复习系统，Anki 方向更合理，因为：

- Anki 已有成熟复习算法与用户心智
- 用户可以直接在熟悉的复习界面完成复习
- 项目可以专注在“识别学习点”和“制卡质量”
- 可以减少自建 review queue / scheduler / UI 的工程负担

因此，本项目的差异化不再是“自己做复习算法”，而是：

**更聪明地从 Codex 线程里发现学习行为，并生成足够好的 Anki 卡片。**

## 4. 目标用户

第一目标用户：

- 高频使用 Codex 的开发者
- 在 Codex 里学技术、排错、理解原理
- 希望把学到的内容沉淀进 Anki

第二目标用户：

- 已经有 Anki 使用习惯的人
- 不想手工做卡片
- 希望 AI 自动整理学习内容并进入自己的长期记忆系统

## 5. 核心输出

系统核心输出调整为：

- Daily Learning Summary
- Anki Notes / Cards
- Daily Review Reminder

其中：

- `Summary` 用于回答“今天学了什么”
- `Anki Notes` 用于进入复习系统
- `Reminder` 用于每天提示“今天该复习什么”

## 6. 核心功能

### 6.1 线程采集

读取 Codex 线程或导出数据，支持：

- 全量线程输入
- 按日期增量处理
- 去重与重跑

### 6.2 学习提取

从线程中提取：

- 用户在学什么
- 最终解决了什么
- 学到的知识点
- 哪些点值得做卡
- 哪些只是事务性内容

### 6.3 Anki 卡片生成

将学习点转成高质量卡片，要求：

- 一卡一知识点
- 问题可独立复习
- 答案简洁
- 支持标签、来源线程、来源日期

### 6.4 Anki 同步

将生成的卡片写入或更新到 Anki，优先通过：

- `AnkiConnect`

系统要支持：

- 去重
- 更新已有卡片
- 保留外部 note/card id

### 6.5 每日复习提醒

系统每天从 Anki 读取“今天到期的卡片”并生成提醒内容：

- 今日待复习数量
- 今日重点主题
- 可选的卡片预览

## 7. 技术路线

推荐保留当前工程主线：

- `TypeScript`
- `Node.js`
- `SQLite`
- `CLI`

新增重点适配：

- `AnkiConnect`

保留当前已有价值的模块：

- collector
- extractor
- cards
- storage
- host/cli

弱化或移除：

- 自建 review scheduler 作为主调度
- 以 Notion 为主的 review queue 逻辑

## 8. 推荐集成方式

### 8.1 Anki 接入

优先方案：

- 本地运行 Anki
- 启用 `AnkiConnect`
- 通过本地 HTTP API 创建 / 查询 / 更新 note

### 8.2 Notion 的角色

新方向下，Notion 可以降级为可选：

- 用于 Daily Summary 归档
- 或者完全不作为 MVP 必选项

MVP 的核心闭环应以：

- Codex
- 本地 SQLite
- Anki

为主。

## 9. CLI 方向

建议保留并重命名命令语义，使其更明确：

```bash
codex-recall collect --date 2026-04-05
codex-recall extract --date 2026-04-05
codex-recall cards generate --date 2026-04-05
codex-recall anki sync --date 2026-04-05
codex-recall review remind --date 2026-04-06
codex-recall run daily --date 2026-04-05
```

其中：

- `run daily`
  - collect
  - extract
  - cards generate
  - anki sync
  - optional summary

- `review remind`
  - read due cards from Anki
  - produce reminder payload

## 10. 数据模型方向

本地仍建议保留：

- threads
- learning_extractions
- cards
- sync_state

新增或强化：

- `anki_notes`
- `anki_note_id / card_id`
- card hash / dedupe key

## 11. MVP 范围

第一版建议只做：

- 线程采集
- 学习提取
- 自动制卡
- 同步到 Anki
- 查询今日到期卡片并生成提醒

第一版不做：

- 自建 SRS 算法
- 自建完整 review queue 系统
- 复杂复习前端
- 多用户

## 12. 核心风险

### 12.1 卡片质量

最大风险仍然是：

- 卡片太泛
- 卡片重复
- 卡片不适合独立复习

### 12.2 Anki 接入稳定性

需要考虑：

- Anki 未启动
- AnkiConnect 不可用
- note model / deck 不存在

### 12.3 过度生成

如果每天生成太多卡片，用户会放弃。

因此要控制：

- 每日新增卡片上限
- 只保留高价值知识点

## 13. 成功标准

新方向下的成功标准更应关注：

- 每天识别出的高价值学习点数量
- Anki 制卡成功率
- 重复卡片率
- 用户真正完成的复习数量
- 用户是否愿意长期保留这些自动生成卡片

## 14. 下一步建议

基于新方向，最合理的文档输出顺序是：

1. `Anki-oriented Plan`
2. `Technical Design v2`
3. `MVP Task Breakdown v2`

优先明确：

- AnkiConnect contract
- note model / deck strategy
- dedupe strategy
- reminder strategy

--- Original Design Draft End ---
