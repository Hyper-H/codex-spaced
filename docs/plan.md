# codex-recall MVP Implementation Plan

## Goal Description

将 `codex-recall` 落成一个本地优先、可重复执行、可增量处理的学习沉淀系统，把 Codex 线程转化为每日学习总结、知识卡片与复习队列，并将 MVP 结果同步到 Notion。

本计划默认以 `TypeScript + Node.js + SQLite` 作为实现主线，MVP 聚焦于导入线程、学习提取、摘要生成、卡片生成、固定间隔复习和 Notion 双数据库同步，不包含独立前端和复杂多用户能力。

在架构上，计划明确吸收 OpenClaw 的三个思路：

- `skill` 应保持轻量、声明式、可替换，只负责工作流触发和输出约束，不承载核心业务逻辑。
- `automation` 应视为宿主层调度能力，只调用稳定的 CLI 入口，不复制提取、排程、同步等核心逻辑。
- `host / core` 必须分层，宿主层负责 CLI、automation、外部集成与运行时上下文，核心层负责与运行环境无关的领域模型、流水线编排和规则判定。

产品指标与用户指标在 MVP 中视为趋势观察指标，不作为首版发布的硬门槛验收条件。

## Acceptance Criteria

Following TDD philosophy, each criterion includes positive and negative tests for deterministic verification.

- AC-1: 线程采集与标准化流程必须支持基于日期的增量导入，并输出稳定的标准化 `Thread` 数据。
  - Positive Tests (expected to PASS):
    - 给定某天的有效线程导出样例，`codex-recall collect --date 2026-04-03 --dry-run` 能输出标准化线程列表，包含 `thread_id`、`title`、`created_at`、`messages`、`source`。
    - 对同一日期重复执行 `collect`，SQLite 中不会重复写入已处理线程，且处理状态保持幂等。
  - Negative Tests (expected to FAIL):
    - 输入文件缺失必要字段或格式不合法时，命令以非零状态退出，并返回明确的校验错误，不写入脏数据。
    - 未指定可解析日期或日期格式错误时，命令拒绝执行，而不是默认吞掉输入。

- AC-2: 学习提取流程必须能区分“值得沉淀”与“事务性内容”，并输出结构化学习结果。
  - Positive Tests (expected to PASS):
    - 给定包含真实问题解决过程的线程，`extract` 输出 `problem`、`resolution`、`learned_points`、`review_worthy_points`、`worth_recording`、`tags`。
    - 给定纯事务性或重复性线程，`worth_recording` 被判定为 `false`，且不会进入后续卡片生成队列。
  - Negative Tests (expected to FAIL):
    - 提取结果缺失核心字段时，结果不会被标记为有效学习提取，也不会推进到 `summarize` 或 `cards generate`。
    - 一条线程被同时标记为低价值且仍生成卡片时，测试应失败。

- AC-3: 每日总结与卡片生成必须形成稳定闭环，并满足卡片质量约束。
  - Positive Tests (expected to PASS):
    - `summarize --date 2026-04-03` 能从当日高价值线程生成学习主题、核心收获、解决的问题、薄弱点和明日复习建议。
    - `cards generate --date 2026-04-03` 生成的卡片包含 `question`、`answer`、`key_points`、`tags`、`source_thread_id`、`first_learned_at`、`review_stage`、`next_review_at`。
    - 重复知识点在同一日或跨日输入下，会被去重或合并，而不是生成明显重复卡片。
  - Negative Tests (expected to FAIL):
    - 单张卡片同时覆盖多个独立知识点、答案过长或无法脱离上下文独立复习时，卡片质量校验不通过。
    - 当日没有高价值线程时，系统不应硬生成空洞总结或低质量卡片。

- AC-4: 复习调度必须在 MVP 中使用固定间隔策略，并支持后续向 FSRS 平滑演进。
  - Positive Tests (expected to PASS):
    - 新卡片创建后按 `Day 1 / Day 2 / Day 4 / Day 7 / Day 15 / Day 30` 规则写入 `next_review_at`。
    - `run review --date 2026-04-04` 只返回到期卡片，并生成当日复习队列数据。
    - `review grade` 更新卡片阶段和下次复习时间时，不破坏既有卡片与历史记录。
  - Negative Tests (expected to FAIL):
    - 尚未到期的卡片被放入当天复习队列时，调度测试应失败。
    - 调度逻辑直接绑定 FSRS 专有参数、导致固定间隔模式无法单独运行时，兼容性测试应失败。

- AC-5: Notion 同步必须以本地状态为真源，并稳定支持 MVP 的两个数据库。
  - Positive Tests (expected to PASS):
    - `notion sync` 能将 Daily Learning Log 与 Knowledge Cards 写入或更新到目标数据库，并保留本地同步状态。
    - 当同步失败时，系统保留本地总结、卡片和待重试标记，后续可安全重试。
  - Negative Tests (expected to FAIL):
    - Notion schema 缺失关键字段时，系统不得静默丢字段继续写入，而应返回显式错误。
    - 网络错误导致远端写入失败时，如果本地状态被误标为同步成功，则测试应失败。

- AC-6: 宿主层与核心层必须显式分层，核心逻辑不得泄漏到 skill、automation 或外部适配器中。
  - Positive Tests (expected to PASS):
    - `src/core/` 只依赖领域模型、调度规则、存储接口和业务编排，不直接依赖 Notion API、automation 文件或技能提示词。
    - `src/host/` 或等价宿主层负责 CLI 参数解析、配置加载、automation 入口和运行时上下文注入。
    - 通过替换 mock storage / mock notion adapter，核心用例可以在不连接外部服务的情况下独立测试。
  - Negative Tests (expected to FAIL):
    - Skill 文件直接嵌入卡片去重、排程规则或 SQLite 更新逻辑时，架构边界测试应失败。
    - 自动化任务脚本绕过 CLI 入口，直接调用内部未稳定的模块或直接改写数据库时，集成测试应失败。

- AC-7: Skill 与 Automation 组织方式必须借鉴 OpenClaw 的“薄宿主、厚核心”模式，保持声明式、可审计、可替换。
  - Positive Tests (expected to PASS):
    - `skills/codex-recall-workflow/SKILL.md` 仅定义触发场景、输出规范、命令调用约定和人工协作边界，不重复核心业务规则。
    - 至少提供两个清晰的 automation 入口：晚间 `run daily` 与早间 `run review`，二者都只依赖稳定 CLI 契约。
    - automation 运行结果可通过日志或状态表追踪，不需要阅读隐藏提示词才能理解行为。
  - Negative Tests (expected to FAIL):
    - skill 或 automation 文档与 CLI 契约不一致，导致同一能力存在多套入口语义时，契约测试应失败。
    - 自动化实现把 prompt、业务规则和外部同步逻辑揉在一起，无法单独替换宿主实现时，设计审查应失败。

- AC-8: 可运维性与开发调试能力必须覆盖 MVP 闭环，以支持重跑、排查和后续扩展。
  - Positive Tests (expected to PASS):
    - `collect`、`extract`、`summarize`、`cards generate`、`run daily`、`run review` 都支持至少 `--date`、`--dry-run`、`--debug`、`--force` 中的适用参数。
    - 本地存储中可查询线程处理状态、卡片状态、同步状态和失败重试信息。
    - 仓库提供样例输入、计划文档和后续技术设计入口，便于在无真实线上数据时完成开发与测试。
  - Negative Tests (expected to FAIL):
    - 当某一步失败后无法判断失败输入、失败阶段和是否已经部分落库时，运维性测试应失败。
    - 若开发环境必须依赖真实 Notion 或真实 Codex 实时会话才能跑通最小闭环，则本地可开发性测试应失败。

## Path Boundaries

Path boundaries define the acceptable range of implementation quality and choices.

### Upper Bound (Maximum Acceptable Scope)

实现一个完整的本地优先 CLI MVP，包含：

- 基于导出文件或本地会话记录的线程采集器
- SQLite 持久化、幂等去重和失败重试
- 学习提取、卡片质量校验、固定间隔调度与可扩展的调度接口
- Daily Learning Log 与 Knowledge Cards 的 Notion 同步
- 受 OpenClaw 启发的 `host / core / adapters / skills / automation` 分层结构
- 可用于本地开发的样例数据、测试和调试命令

该上界允许为未来 Phase 2/3 预留接口，但不要求在 MVP 内完成完整 FSRS、自定义 UI 或多用户能力。

### Lower Bound (Minimum Acceptable Scope)

实现一个能稳定跑通的单用户 MVP，至少包含：

- 一种可重复使用的线程输入格式
- 一个可增量执行的 `run daily`
- 一个可生成到期卡片的 `run review`
- SQLite 本地状态保存
- 两个 Notion 数据库的同步
- 一个 skill 文档和两个 automation 命令约定
- 明确的宿主层与核心层边界

若缺少上述任一项，则不足以支撑“学习沉淀 + 间隔复习 + 自动同步”的产品闭环。

### Allowed Choices

- Can use: `TypeScript`、`Node.js`、`SQLite`、`zod` 或等价 schema 校验库、`better-sqlite3`/`sqlite`、`ts-fsrs` 或自定义固定间隔调度接口、Notion API 或 Notion MCP、文件样例夹具、声明式 skill 文档。
- Can use: 参考 OpenClaw 的单一宿主入口、声明式技能、后台调度和本地优先思想，但只借鉴组织方式，不复制其全部运行时形态。
- Cannot use: 在 MVP 内引入独立 Web UI、微服务拆分、云端作为主状态源、把业务规则隐藏在 prompt 或 automation 脚本中、将实现强绑定到某个不可替换的 Codex 私有导出格式。

> **Note on Deterministic Designs**: 本项目对 `host / core` 分层、MVP 双数据库同步、固定间隔复习策略和“skill / automation 只做薄封装”有较强约束，因此上界与下界在架构原则上较接近，主要差异体现在工程完整度、测试深度和扩展预留上。

## Feasibility Hints and Suggestions

> **Note**: This section is for reference and understanding only. These are conceptual suggestions, not prescriptive requirements.

### Conceptual Approach

可采用如下分层作为一条可行实现路径：

```text
docs/
  codex-recall-draft.md
  plan.md
src/
  core/
    collector/
    extractor/
    summarizer/
    cards/
    scheduler/
    storage/
    domain/
  adapters/
    codex-source/
    notion/
    llm/
  host/
    cli/
    automation/
    config/
skills/
  codex-recall-workflow/
    SKILL.md
data/
  fixtures/
  raw/
  extracted/
  summaries/
```

建议的运行方式：

1. `host/cli` 解析命令与配置，构造运行上下文。
2. `adapters/codex-source` 读取线程导出或本地会话记录并标准化。
3. `core/collector` 与 `core/storage` 负责去重、状态更新与增量处理。
4. `core/extractor`、`core/summarizer`、`core/cards` 生成学习资产。
5. `core/scheduler` 计算 `next_review_at` 与每日队列。
6. `adapters/notion` 将本地产物同步到远端。
7. `host/automation` 只触发 `run daily` / `run review`，不直接操作核心模块。

这种组织方式与 OpenClaw 的 Gateway/Skills/Heartbeat/Brain-Hands 思路一致之处在于：宿主只负责编排和运行时桥接，真正可测试、可迁移的业务规则保留在内部核心层。

### Relevant References

- `D:\Projects\codex-spaced\docs\codex-recall-draft.md` - 原始产品与技术草案，是本计划的输入源。
- `D:\Projects\codex-spaced\docs\plan.md` - 当前实施计划文档，后续可继续衍生为技术设计与任务拆解。
- `D:\Projects\codex-spaced\skills\codex-recall-workflow\SKILL.md` - 规划中的技能入口，适合承载工作流约定，不应承载核心逻辑。
- `D:\Projects\codex-spaced\src\core\` - 规划中的核心业务层，负责领域模型与流水线。
- `D:\Projects\codex-spaced\src\host\` - 规划中的宿主层，负责 CLI、automation 与配置。

## Dependencies and Sequence

### Milestones
1. Milestone 1: 定义核心边界与工程骨架
   - Phase A: 建立 `docs/`、`src/core/`、`src/adapters/`、`src/host/`、`skills/`、`data/fixtures/` 的目录规划。
   - Phase B: 明确线程输入契约、SQLite schema 草案、CLI 契约和宿主层/核心层边界。
2. Milestone 2: 打通线程采集与本地状态层
   - Phase A: 实现线程输入适配器、标准化模型和幂等导入。
   - Phase B: 建立处理状态、卡片状态、同步状态和失败重试表。
3. Milestone 3: 打通学习提取与资产生成
   - Phase A: 实现结构化学习提取、`worth_recording` 判定与卡片质量约束。
   - Phase B: 实现每日总结与卡片生成，确保与源线程建立稳定关联。
4. Milestone 4: 打通复习调度与回写机制
   - Phase A: 实现固定间隔调度器与到期队列生成。
   - Phase B: 实现 `review grade` 回写与后续向 FSRS 演进的接口边界。
5. Milestone 5: 接入 Notion 与宿主工作流
   - Phase A: 实现 Daily Learning Log 与 Knowledge Cards 同步。
   - Phase B: 增加 skill 文档、automation 入口和稳定日志，形成 OpenClaw 风格的薄宿主流程层。
6. Milestone 6: 完成可开发性与可维护性加固
   - Phase A: 补充样例夹具、单元测试、集成测试和 `--dry-run` / `--debug` 路径。
   - Phase B: 基于本计划继续沉淀 `Technical Design v1` 与 `MVP Task Breakdown`。

相对依赖关系如下：

- 在未定义 `Thread`、`Learning Extraction`、`Card` 和 SQLite 状态模型前，不应进入 Notion 与 automation 实现。
- 在未稳定 CLI 契约前，不应把 skill 和 automation 固化为正式入口。
- 在未建立去重与幂等机制前，不应接入真实 Notion 写入，以免产生重复数据。
- 在未明确宿主层/核心层边界前，不应把业务规则散落到 skill、prompt 或 automation 文件中。

## Implementation Notes

### Code Style Requirements
- Implementation code and comments must NOT contain plan-specific terminology such as "AC-", "Milestone", "Step", "Phase", or similar workflow markers
- These terms are for plan documentation only, not for the resulting codebase
- Use descriptive, domain-appropriate naming in code instead
- Keep business rules in `core` and keep `host`, `skills`, and `automation` declarative and thin

--- Original Design Draft Start ---

# codex-recall 项目 Draft

## 1. 项目名称

暂定名：`codex-recall`

可选名：
- `codex-learning-loop`
- `codex-spaced`
- `codex-learnlog`

本文先统一使用 `codex-recall`。

## 2. 项目定位

`codex-recall` 是一个围绕 Codex 工作流运行的学习沉淀与间隔复习系统。

它的目标不是替代 Codex 的聊天能力，也不是做一个新的学习笔记软件，而是：

- 自动整理用户每天在 Codex 中产生的线程内容
- 提炼出“今天学了什么”
- 从高价值学习内容中自动生成复习卡片
- 按艾宾浩斯/FSRS 思路安排后续复习
- 将学习日报与复习内容同步到 Notion

一句话定义：

**把 Codex 里的工作型对话，转化为可追踪、可复习、可沉淀的长期学习资产。**

## 3. 背景与问题

用户在 Codex 中每天会产生大量线程，包括：

- 提问技术问题
- 解决 bug
- 学习新概念
- 调试工具链
- 理解架构与实现
- 反复查阅曾经问过的问题

这些内容里包含大量真实学习行为，但现在存在几个问题：

1. 学习成果没有被系统沉淀
很多线程解决完就结束了，知识没有进入长期记忆。

2. 用户不知道“今天到底学到了什么”
对话很多，但缺少日级别总结。

3. 有价值的知识没有进入复习循环
尤其是命令、概念、排错思路、工程模式，很容易忘。

4. Notion 里缺少自动化归档
用户往往想记，但不会每次手动整理。

因此，需要一个系统，把“Codex 对话记录”转换成“学习资产 + 复习系统”。

## 4. 核心目标

### 4.1 主目标

建立一个自动化流程，把用户在 Codex 的线程内容转化为：

- 每日学习总结
- 知识卡片
- 每日复习任务
- Notion 中的长期知识库

### 4.2 次目标

- 减少用户手动整理笔记的成本
- 降低学过后遗忘的概率
- 让 Codex 从“解决当下问题”升级为“积累长期能力”

### 4.3 非目标

当前版本不做：

- 替代 Codex 聊天前端
- 自建一套完整笔记产品
- 自建复杂复习 UI
- 复杂社交/协作学习功能
- 大规模知识图谱可视化

## 5. 目标用户

### 5.1 第一目标用户

高频使用 Codex 的开发者 / 技术学习者

典型特征：

- 每天在 Codex 里问很多技术问题
- 会解决问题，但记不住过程
- 愿意长期沉淀自己的学习成果
- 已经在使用 Notion 管理知识

### 5.2 第二目标用户

知识工作者 / AI 重度用户

典型特征：

- 不只是写代码，也会用 AI 进行研究、整理、写作
- 希望 AI 对话结果能自动进入自己的知识系统

## 6. 核心价值主张

`codex-recall` 提供的核心价值不是“记录所有对话”，而是：

**自动识别对话中真正值得沉淀与复习的知识，并持续帮助用户记住它。**

它的差异化在于：

- 来源是 `Codex threads`，不是普通笔记
- 目标是“学习沉淀”，不是“会话存档”
- 输出是“日报 + 卡片 + 复习”，不是单纯摘要
- 可直接接入 Notion，而不是另起一个孤立系统

## 7. 产品形态

推荐采用组合式架构：

- `CLI`：核心执行引擎
- `Skill`：Codex 工作流规则层
- `Automation`：每日自动调度
- `Notion MCP / Notion API`：结果写入
- `SQLite`：本地状态存储

### 7.1 为什么不是单独 Skill

Skill 适合定义流程，但不适合承担：

- 增量采集
- 状态持久化
- 去重
- 排程
- 定时执行

### 7.2 为什么是 CLI

CLI 最适合：

- 作为自动化入口
- 串联多步骤流水线
- 做状态管理
- 调试和重跑
- 与 Notion/API 集成

### 7.3 为什么暂时不做前端

第一版无需实现聊天前端，也不需要重做 Codex UI。
系统应该作为 Codex 的“后台增强层”存在。

## 8. 用户故事

### 8.1 每日学习总结

作为一个 Codex 用户，
我希望每天自动收到一份“今天学了什么”的总结，
这样我能知道自己真正获得了哪些新知识。

### 8.2 自动生成复习卡片

作为一个经常通过 Codex 学习的用户，
我希望系统自动把值得记忆的内容变成卡片，
这样我不需要手工做 Anki 或笔记整理。

### 8.3 每日复习提醒

作为一个容易遗忘技术细节的用户，
我希望每天自动看到该复习的内容，
这样我能持续巩固关键知识。

### 8.4 Notion 自动沉淀

作为一个用 Notion 管理知识的人，
我希望日报和卡片自动同步到 Notion，
这样我的知识库不会和工作流脱节。

## 9. 核心功能

### 9.1 线程采集

系统每天获取用户在 Codex 中新增的线程内容。

输入可来自：

- Codex 线程导出
- 本地会话记录
- 后续埋点的结构化日志

产出：

- 标准化线程对象
- 支持增量处理

### 9.2 线程学习提取

对每个线程提取以下结构化信息：

- 用户在问什么
- 最终解决了什么
- 学到了哪些知识点
- 哪些内容值得复习
- 哪些只是事务性内容，可忽略

### 9.3 每日学习总结

聚合当天所有高价值线程，生成：

- 今日学习主题
- 核心收获
- 解决的问题
- 值得关注的薄弱点
- 明日复习建议

### 9.4 自动生成知识卡片

从线程中自动生成卡片，包括：

- 问题
- 答案
- 关键点
- 标签
- 来源线程
- 初次学习时间

### 9.5 复习计划调度

根据间隔复习策略安排：

- 下次复习日期
- 当前复习阶段
- 用户反馈驱动的难度调整

### 9.6 Notion 同步

将结果同步到 Notion：

- Daily Learning Log
- Knowledge Cards
- Daily Review / Today Queue

## 10. Notion 信息架构

建议使用 3 个数据库。

### 10.1 Daily Learning Log

字段建议：

- `Title`
- `Date`
- `Summary`
- `Topics`
- `Key Learnings`
- `Threads Count`
- `Thread Links`
- `Generated At`

### 10.2 Knowledge Cards

字段建议：

- `Title`
- `Question`
- `Answer`
- `Key Points`
- `Tags`
- `Source Thread ID`
- `Source Date`
- `Review Stage`
- `Last Reviewed At`
- `Next Review At`
- `Difficulty`
- `Status`

### 10.3 Review Queue

字段建议：

- `Date`
- `Due Cards`
- `Review Status`
- `Completion Notes`
- `Generated At`

MVP 里也可以先只做前两个数据库。

## 11. 数据流设计

整体流水线：

1. 收集当天线程
2. 清洗与标准化
3. 对每个线程做学习提取
4. 合并当日结果
5. 筛选高价值知识点
6. 生成卡片
7. 更新复习计划
8. 写入 Notion
9. 记录本地状态

## 12. 数据模型 Draft

### 12.1 Thread

```json
{
  "thread_id": "t_001",
  "title": "How to fix OAuth callback",
  "created_at": "2026-04-03T10:30:00+08:00",
  "messages": [],
  "source": "codex"
}
```

### 12.2 Learning Extraction

```json
{
  "thread_id": "t_001",
  "date": "2026-04-03",
  "problem": "如何在 Next.js 中处理 OAuth callback",
  "resolution": "通过 callback route 校验 state 并处理 session",
  "learned_points": [
    "OAuth callback 需要校验 state",
    "敏感 token 不应长期存储在 localStorage"
  ],
  "review_worthy_points": [
    {
      "question": "为什么 OAuth callback 要校验 state？",
      "answer": "为了避免 CSRF 并确保回调和发起授权的是同一会话"
    }
  ],
  "worth_recording": true,
  "tags": ["oauth", "nextjs", "security"]
}
```

### 12.3 Card

```json
{
  "card_id": "card_001",
  "question": "为什么 OAuth callback 要校验 state？",
  "answer": "为了避免 CSRF 并确认回调来自同一授权流程。",
  "key_points": [
    "state 用于请求关联",
    "防止伪造回调"
  ],
  "tags": ["oauth", "security"],
  "source_thread_id": "t_001",
  "first_learned_at": "2026-04-03",
  "review_stage": 0,
  "last_reviewed_at": null,
  "next_review_at": "2026-04-04"
}
```

## 13. 复习策略

### 13.1 MVP 版本

使用固定间隔：

- Day 1
- Day 2
- Day 4
- Day 7
- Day 15
- Day 30

### 13.2 进阶版本

引入 FSRS 或类似调度模型，根据用户反馈：

- `easy`
- `good`
- `hard`
- `forgot`

动态调整：

- 间隔长度
- 下次复习时间
- 复习稳定度

### 13.3 设计原则

- 不追求把所有内容都变成卡片
- 优先复习“高价值、高易忘、可迁移”的知识
- 避免生成大量低质量卡片导致用户厌烦

## 14. 知识筛选原则

不是所有线程都值得记录。
系统应该优先保留：

- 新概念
- 通用原理
- 调试思路
- 架构理解
- 命令与工具操作
- 易忘但高频的知识点

应该弱化或过滤：

- 单纯事务性对话
- 没有泛化价值的小修补
- 纯执行型指令
- 重复问题

筛选逻辑上，可以引入 `worth_recording` 分数。

## 15. 技术架构

### 15.1 推荐技术选型

优先推荐：

- `TypeScript`
- `Node.js`
- `SQLite`
- `Notion API / MCP`
- `ts-fsrs` 或其他成熟 FSRS 库

### 15.2 原因

TypeScript 适合：

- CLI 开发
- JSON 数据流
- Notion API 集成
- 后续扩展 plugin / 本地服务

如果更偏实验性提取，也可选 Python，但从长期工程化看，TypeScript 更适合第一版。

## 16. CLI 设计

建议项目主命令为：

```bash
codex-recall
```

### 16.1 核心命令

```bash
codex-recall collect
codex-recall extract
codex-recall summarize
codex-recall cards generate
codex-recall review schedule
codex-recall review grade
codex-recall notion sync
codex-recall run daily
codex-recall run review
```

### 16.2 推荐 MVP 命令

```bash
codex-recall collect --date 2026-04-03
codex-recall extract --date 2026-04-03
codex-recall summarize --date 2026-04-03
codex-recall cards generate --date 2026-04-03
codex-recall run daily --date 2026-04-03
```

### 16.3 调试参数

- `--date`
- `--thread-id`
- `--dry-run`
- `--debug`
- `--force`
- `--limit`

## 17. Skill 设计

Skill 不负责持久化执行，而负责：

- 定义学习提取的判断标准
- 定义“什么值得记”
- 定义总结格式
- 定义卡片生成规则
- 告诉 Codex 在何时调用 CLI

Skill 可以命名为：

- `codex-learning-review`
- `codex-recall-workflow`

Skill 中包含：

- 触发场景
- 工作流说明
- 输出规范
- 可调用命令说明
- Notion 数据结构说明

## 18. 自动化设计

建议两条自动化：

### 18.1 晚间总结自动化

每天 `22:30`
执行：

```bash
codex-recall run daily --date today
```

输出：

- 今日学习总结
- 新增知识卡片
- Notion 日志页

### 18.2 早间复习自动化

每天 `09:00`
执行：

```bash
codex-recall run review --date today
```

输出：

- 今天应复习内容
- Notion Review Queue

## 19. 目录结构建议

```text
codex-recall/
├── src/
│   ├── cli.ts
│   ├── collector/
│   ├── extractor/
│   ├── summarizer/
│   ├── cards/
│   ├── scheduler/
│   ├── notion/
│   ├── storage/
│   └── shared/
├── skills/
│   └── codex-recall-workflow/
│       └── SKILL.md
├── data/
│   ├── raw/
│   ├── extracted/
│   ├── summaries/
│   └── cache/
├── prisma/ 或 migrations/
└── docs/
```

## 20. 本地状态存储

推荐 `SQLite`。

需要保存的信息：

- 哪些线程已经处理过
- 哪些提取结果已生成
- 哪些卡片已创建
- 每张卡片当前复习阶段
- 哪些内容已同步到 Notion
- 哪些同步失败需要重试

不推荐长期只用纯 JSON 文件，因为后续：

- 去重
- 查询
- 调度
- 重跑

都会变复杂。

## 21. 提示词设计原则

线程提取提示词要避免“大而泛总结”，而应强制结构化输出，例如：

- 问题是什么
- 解决方案是什么
- 哪些是用户真的学到的
- 哪些点值得复习
- 哪些点只是临时事务

卡片生成提示词要强调：

- 简洁明确
- 一卡一知识点
- 问题可独立复习
- 答案避免过长
- 保留上下文链接

## 22. 质量标准

### 22.1 好的每日总结

- 真实反映当天学习成果
- 不只是“做了什么”，而是“学到了什么”
- 结构清晰，可回看

### 22.2 好的卡片

- 可独立理解
- 足够具体
- 不含无意义废话
- 答案不过长
- 与来源线程有关联

### 22.3 好的复习队列

- 数量可控
- 优先级合理
- 不把低价值内容推给用户

## 23. 成功指标

### 23.1 产品指标

- 每天成功生成学习总结的比例
- 每天生成的高质量卡片数量
- 卡片重复率
- Notion 同步成功率

### 23.2 用户价值指标

- 用户每周回看次数
- 用户复习完成率
- 用户对生成卡片的保留率
- 用户主观感受：是否更能记住学过的内容

## 24. 风险与挑战

### 24.1 最大风险：线程数据获取

如果无法稳定获取 Codex 线程数据，整套流程会受限。

应对：

- 先支持导出文件
- 再考虑工作流埋点
- 不把实现前提压死在某个内部格式上

### 24.2 卡片质量风险

自动生成卡片容易出现：

- 太泛
- 太长
- 太碎
- 重复

应对：

- 先只生成高置信卡片
- 增加去重与质量阈值
- 支持人工筛选或标记

### 24.3 Notion 不是理想 SRS 引擎

Notion 更适合作为展示层和归档层，而不是复杂复习引擎。

应对：

- 排程逻辑保留在本地 CLI
- Notion 只做结果呈现和记录

### 24.4 过度记录

如果系统记录了太多琐碎内容，用户会失去兴趣。

应对：

- 强化筛选机制
- 控制每日卡片数量
- 优先高价值知识

## 25. MVP 范围

第一版只做以下内容：

- 读取当天线程数据
- 提取线程学习点
- 生成今日学习总结
- 自动生成卡片
- 使用固定间隔复习策略
- 同步到 Notion 两个数据库：
  - Daily Learning Log
  - Knowledge Cards

第一版不做：

- 自定义 UI
- 复杂反馈学习
- 多用户系统
- 高级分析面板
- 完整 FSRS 参数优化

## 26. 后续演化路线

### Phase 1

MVP 跑通闭环：

- collect
- extract
- summarize
- cards
- notion sync

### Phase 2

引入复习反馈：

- easy / good / hard / forgot
- review queue
- 更细致调度

### Phase 3

引入 FSRS：

- 更成熟的间隔复习算法
- 根据历史表现动态调整

### Phase 4

可能的产品化扩展：

- Codex plugin
- 复习面板
- 线程质量筛选 UI
- 周报/月报
- 学习主题趋势

## 27. 一句话产品宣言

**codex-recall 让你在 Codex 中解决过的问题，不再只是“解决过”，而是最终真正学会并记住。**

## 28. 推荐下一步

最合理的下一步不是立刻写全部代码，而是继续补这 3 份文档：

1. `PRD v1`
把这份 draft 收敛成正式需求文档

2. `Technical Design v1`
明确：
- 线程输入格式
- SQLite schema
- Notion schema
- CLI command contract
- prompt contract

3. `MVP Task Breakdown`
拆成 1-2 周可以执行的开发任务

如果你愿意，我下一步可以直接继续帮你把这份 draft 往下推进成下面二选一：

1. 更正式的 `PRD 文档版`
2. 更偏工程的 `技术设计文档版`

如果你想马上进入落地，我建议我下一步直接给你写 `Technical Design v1`。

--- Original Design Draft End ---
