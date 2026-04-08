# codex-spaced Local Session Import and History Onboarding Plan

## Goal Description

将 `codex-spaced` 的正式输入主路径从“用户手工准备线程导出 JSON”升级为“自动读取 Codex 本地 session 文件”，并补上一个 Dashboard 内的首次历史导入引导，让普通用户在安装项目后无需手工准备输入文件就能开始使用。

这一轮的产品方向收敛为：

- 正式输入真源改为：
  - `~/.codex/sessions`
  - `~/.codex/archived_sessions`
- `session_index.jsonl` 不作为第一版的必要依赖
- 手工 JSON 导入不再作为用户主路径，但可以保留为 debug / fixture / fallback 能力
- 项目对 Codex 本地 session 文件必须是只读的，不能修改、移动或删除源文件
- 默认只追踪启用项目后的新 session
- 首次使用时，通过 Dashboard onboarding 让用户选择是否导入历史会话
- 历史导入采用“按天勾选”的交互模型，而不是按线程逐条选择
- 主处理方式仍然是按天批处理，保留 `refresh today` 作为手动即时刷新能力

这个优化的目的不是重写现有提取、制卡、Anki 同步和 Dashboard 系统，而是把输入层与首次使用体验产品化，让系统真正具备“开箱即用”的路径。

## Acceptance Criteria

Following TDD philosophy, each criterion includes positive and negative tests for deterministic verification.

- AC-1: 系统必须能够从 Codex 本地 `sessions` 与 `archived_sessions` 自动发现并读取会话，而不要求用户手工提供导出 JSON。
  - Positive Tests (expected to PASS):
    - 给定一个包含稳定 `rollout-*.jsonl` 文件的本地 session 目录，系统可以自动发现这些文件并建立待导入会话列表。
    - 给定仅存在 `sessions` 与 `archived_sessions`、不存在用户手工输入 JSON 的环境，主导入流程仍能正常工作。
    - 第一版在没有 `session_index.jsonl` 的情况下，仍能完成发现、读取与导入。
  - Negative Tests (expected to FAIL):
    - 若系统仍要求用户在主路径下提供 `--input <json>` 才能使用主要功能，则验收失败。
    - 若导入器只能处理 `session_index.jsonl` 而无法直接处理 session 正文文件，则验收失败。

- AC-2: 第一版正文读取必须以 `sessions/archived_sessions` 为真源，并能正确提取 user / assistant 消息。
  - Positive Tests (expected to PASS):
    - 对真实 `jsonl` 事件流，导入器能从 `event_msg -> payload.type = user_message -> payload.message` 提取用户消息。
    - 对真实 `jsonl` 事件流，导入器能从 `response_item -> payload.type = message -> payload.role = assistant` 提取 assistant 文本。
    - 非正文事件如 `session_meta`、`turn_context`、tool call、tool output、reasoning 不会被误当作普通聊天消息。
  - Negative Tests (expected to FAIL):
    - 如果系统把 tool output、system prompt 或 reasoning 直接混入最终消息列表，测试应失败。
    - 如果 assistant 消息解析不到 `payload.content[].text` 而导致正文缺失，测试应失败。

- AC-3: 导入器必须对本地 session 源保持只读，并对“正在写入中”的文件具备稳定性保护，避免脏读与重复处理。
  - Positive Tests (expected to PASS):
    - 导入流程只读取 `sessions` / `archived_sessions`，不会修改、移动、删除或重写任何 Codex 源文件。
    - 所有导入状态、基线信息和幂等记录都写入项目自身的 SQLite / artifact 路径，而不是写回 Codex session 目录。
    - 0 字节文件不会进入导入流程。
    - 最近仍在变化的文件会被延后处理，而不是立即当作完整 session 导入。
    - 已处理文件会通过路径、大小、hash 或等价导入状态记录实现幂等。
  - Negative Tests (expected to FAIL):
    - 如果项目会对 session 源目录执行写操作、清理操作或重命名操作，则验收失败。
    - 活跃中的 session 文件被读入后产生不完整线程时，测试应失败。
    - 同一稳定文件被重复导入并生成重复线程或重复卡片时，测试应失败。

- AC-4: 默认持续模式必须只跟踪“启用项目之后的新 session”，不会自动把全部历史会话直接灌入知识库。
  - Positive Tests (expected to PASS):
    - 新安装用户在未主动执行历史导入前，旧 session 不会自动生成知识卡或 Anki 卡片。
    - 系统会记录一个清晰的启用基线，例如首次初始化时间或首次确认时间，用于区分“旧历史”和“新 session”。
    - 项目启用后新产生的 session 能进入正常的 daily pipeline。
  - Negative Tests (expected to FAIL):
    - 首次启动时系统自动导入全部历史 session，导致大规模卡片突增，则验收失败。
    - 新旧 session 边界不可追踪，导致用户无法控制“从什么时候开始纳入知识库”，测试应失败。

- AC-5: 首次使用必须在 Dashboard 中提供历史导入 onboarding，而不是把历史导入交给 CLI 作为唯一主入口。
  - Positive Tests (expected to PASS):
    - 第一次打开 Dashboard 时，若知识库尚未初始化或尚未完成本地 session 输入设置，用户会看到 setup / onboarding 页面。
    - onboarding 会检测本地 Codex session 是否存在，并展示是否可导入历史内容。
    - onboarding 支持用户选择“不导入历史，直接从现在开始”。
    - onboarding 可以展示集成状态，如本地 session 可用性与 Anki 可用性，但历史选择与预览不要求实时 Anki 可用才可继续。
  - Negative Tests (expected to FAIL):
    - 若首次使用只能通过 CLI 执行历史导入，则验收失败。
    - 若首次 Dashboard 直接显示空的 Today 页面，而没有导入引导，用户体验验收应失败。

- AC-6: 历史导入 UI 必须按天勾选，并在确认前展示可解释的导入规模预估，而不是按线程逐条选择。
  - Positive Tests (expected to PASS):
    - Dashboard 导入页按日期列出可导入内容，每一行都可勾选。
    - 每个日期项至少展示：日期、线程数、预计知识点数、预计卡片数。
    - 提供批量操作：最近 7 天、最近 30 天、全选、清空。
    - 用户勾选日期后，可以看到预计选中天数、线程数、知识点数和卡片数，并在确认后才真正执行导入。
  - Negative Tests (expected to FAIL):
    - 第一版若要求用户逐线程勾选才能导入，则验收失败。
    - 若日期级别的预估信息缺失，导致用户无法判断导入规模，则体验验收失败。
    - 用户看不到导入规模预估就直接开始批量导入，验收失败。

- AC-7: 主处理策略必须仍然是按天批处理，同时提供 `refresh today` 作为手动即时刷新，而不是默认做实时逐线程重算。
  - Positive Tests (expected to PASS):
    - 系统支持日级批处理导入与整理。
    - 系统支持一个单独的 `refresh today` 或等价入口，用于手动刷新今天已稳定的 session。
    - `refresh today` 只处理已满足稳定性规则的 today session，不会破坏默认日级批处理模式。
  - Negative Tests (expected to FAIL):
    - 系统默认对每次线程更新都立即重新提取和重同步，则验收失败。
    - 没有日级整理能力，只能做即时会话处理，则验收失败。

- AC-8: 架构上必须把 Codex 本地 session 输入封装为 adapter 层能力，与现有 core pipeline 解耦，并复用现有日级处理链路。
  - Positive Tests (expected to PASS):
    - 新增 `codex-local-source` 或等价 adapter 层，负责发现、读取、标准化本地 session。
    - `core` 仍然只消费统一后的 `Thread` 数据结构，不直接理解 Codex 原始事件格式。
    - 现有 `collect/extract/cards/run daily` 逻辑能够复用，不需要为本地 session 输入重写核心提取层。
    - Dashboard host 可以从“写 Today 快照”演进为“提供 onboarding 交互与触发导入”的本地入口，但核心业务规则仍不进入 UI 层。
  - Negative Tests (expected to FAIL):
    - 如果把 `jsonl` 事件解析直接塞进 `core`，架构边界测试应失败。
    - 若 Dashboard 或 CLI 自己各自实现一套不同的 session 解析逻辑，设计审查应失败。
    - 若为了 onboarding 把导入判定、去重或稳定性规则直接写进 UI 组件，边界测试应失败。

- AC-9: JSON 导入应降级为内部/高级模式，而不是继续出现在用户主流程中。
  - Positive Tests (expected to PASS):
    - README、Dashboard、主 onboarding 不再把手工 JSON 导入作为主推荐路径。
    - 工程内部仍可保留 `--input` 或 fixture 路径用于测试、调试或兜底。
    - 本地 session 路径与 JSON fallback 使用相同的标准化 `Thread` 合同，避免维护两套核心处理规则。
  - Negative Tests (expected to FAIL):
    - 用户主文档和首次使用流程仍然强调“先准备导出 JSON”，则产品路径验收失败。
    - 如果为追求纯净而彻底删掉 fixture/debug 输入，导致测试和调试能力下降，则工程验收失败。

## Path Boundaries

Path boundaries define the acceptable range of implementation quality and choices.

### Upper Bound (Maximum Acceptable Scope)

实现一个完整的本地 session 自动导入 MVP，包含：

- 从 `sessions` 与 `archived_sessions` 自动发现 session 文件
- 事件流解析与稳定性判断
- 导入状态记录与幂等处理
- 一个只读的本地 session 输入适配层
- Dashboard 首次历史导入 onboarding
- 按天勾选历史导入
- 导入规模预估与确认
- `refresh today` 手动刷新
- 与现有 Anki / Dashboard / optional Notion 流程打通
- 保留但弱化 JSON 导入作为内部 fallback

该上界允许补充更多日期预估、导入进度展示、部分 session 标题增强和本地状态可视化，但不要求在第一版里引入实时监听、线程级精细选择、`session_index` 深度集成或完整前端框架重构。

### Lower Bound (Minimum Acceptable Scope)

实现一个能真正替代手工 JSON 主路径的第一版，至少包含：

- 从 `sessions` 读取稳定 session 文件
- 解析 user / assistant 正文
- 保证对 Codex 本地 session 源目录只读
- 生成标准化 `Thread`
- 建立启用基线，默认不自动导入旧历史
- 提供首次 Dashboard 历史导入页面
- 支持按天勾选导入与预估
- 保留日级批处理与 `refresh today`

若缺少上述任一项，则还不足以称为“自动本地会话导入主路径”。

### Explicit Non-Goals for V1

第一版明确不做：

- 实时文件监听后对每次 session 变化立刻重算
- 按线程逐条选择历史导入
- 强依赖 `session_index.jsonl` 才能工作
- 修改、清理或回写 Codex 本地 session 源文件
- 为了 onboarding 重写现有提取、制卡、Anki 同步核心链路
- 构建完整的自定义复习前端来替代 Anki

### Allowed Choices

- Can use: `TypeScript`、`Node.js`、`SQLite`、现有 adapter/core/host 架构、文件 hash / mtime / repeated-scan 稳定判定、Dashboard onboarding UI。
- Can use: 暂时从 session 内容、首条 user message 或已知 metadata 派生标题，而不是第一版就引入 `session_index`。
- Can use: 复用现有 preview / dry-run 风格路径来生成导入预估。
- Can use: 保留 `--input` 作为 debug / fixture / fallback 能力。
- Cannot use: 修改、移动或删除 Codex 本地 session 源文件。
- Cannot use: 依赖 Codex 私有 sqlite 表作为第一版主数据源、把实时逐线程重算当成默认模式、要求用户继续手工准备 JSON 才能进入主流程、第一版就做线程级手工选择。

> **Note on Deterministic Designs**: 这一轮优化对产品方向约束很强，尤其是“sessions 为正式输入真源”“Dashboard 首次导入”“按天勾选”“默认不导入历史”“对源文件只读”，因此设计空间相对收敛。

## Feasibility Hints and Suggestions

> **Note**: This section is for reference and understanding only. These are conceptual suggestions, not prescriptive requirements.

### Conceptual Approach

可采用如下结构：

```text
src/
  adapters/
    codex-local-source/
      session-discovery.ts
      session-reader.ts
      session-normalizer.ts
      file-stability.ts
      import-state.ts
  host/
    dashboard/
      onboarding/
  ui/
    onboarding/
```

建议的处理顺序：

1. 扫描 `sessions` 与 `archived_sessions`
2. 过滤掉不稳定文件
3. 逐行读取 `jsonl`
4. 提取 user / assistant 核心消息
5. 归一化为 `Thread`
6. 写入导入状态与启用基线
7. 进入现有 daily pipeline
8. 通过 preview / dry-run 生成按天导入预估

### Relevant References

- `D:\Projects\codex-spaced\docs\superpowers\specs\2026-04-06-codex-local-session-import-draft.md` - 本 plan 的直接输入 draft。
- `D:\Projects\codex-spaced\docs\anki-plan-v2.md` - 现有 Anki-first MVP 基础计划。
- `D:\Projects\codex-spaced\docs\technical-design-v2.md` - 当前 Anki-first 架构边界。
- `D:\Projects\codex-spaced\src\adapters\codex-source\` - 当前基于文件输入的 source 适配器，可作为参考。
- `D:\Projects\codex-spaced\src\core\domain.ts` - 当前标准化 `Thread` 与后续资产模型所在位置。
- `D:\Projects\codex-spaced\src\core\pipeline.ts` - 现有日级流水线入口，应尽可能复用。
- `D:\Projects\codex-spaced\src\host\dashboard\` - 当前 Dashboard host 入口，可作为 onboarding 演进起点。
- `C:\Users\48123\.codex\sessions` - 当前本机真实 session 真源目录。
- `C:\Users\48123\.codex\archived_sessions` - 当前本机旧 session 真源目录。

## Dependencies and Sequence

### Milestones
1. Milestone 1: 定义本地 session 输入 contract 与只读边界
   - Phase A: 明确 session 文件发现、文件身份、稳定性判定和标准化 `Thread` contract。
   - Phase B: 明确“对源文件只读”“`session_index` 第一版不接入”“启用基线”的产品边界。
2. Milestone 2: 打通本地 session 读取、解析与标准化
   - Phase A: 实现 session 目录扫描与 `jsonl` 读取。
   - Phase B: 提取 user / assistant 消息并归一化为内部 `Thread`。
3. Milestone 3: 增加导入状态、预估能力与日级集成
   - Phase A: 落地文件稳定性判断与导入状态记录，避免重复导入。
   - Phase B: 复用现有 daily / preview 路径，支持按天预估、history import 和 `refresh today`。
4. Milestone 4: 实现 Dashboard onboarding
   - Phase A: 增加首次使用导入引导与“从现在开始”分支。
   - Phase B: 增加按天勾选、导入预估、确认与导入触发。
5. Milestone 5: 收口用户输入路径
   - Phase A: 从用户主文档与主流程中移除手工 JSON 导入。
   - Phase B: 保留工程内部 fallback 能力，并补齐测试与文档。

相对依赖关系如下：

- 在未定义 `Thread` 转换 contract、文件身份和只读边界之前，不应开始 UI 导入页实现。
- 在未处理文件稳定性与导入状态之前，不应把自动读取设为正式主路径。
- 在未复用统一 preview / import 规则之前，不应承诺“导入预估”与“实际导入”大致一致。
- 在未把 Dashboard onboarding 打通前，不应对外宣称“安装后即可直接使用”。

## Implementation Notes

### Code Style Requirements
- Implementation code and comments must NOT contain plan-specific terminology such as "AC-", "Milestone", "Step", "Phase", or similar workflow markers
- These terms are for plan documentation only, not for the resulting codebase
- Use descriptive, domain-appropriate naming in code instead
- Keep Codex 本地 session 解析逻辑封装在 adapter 层
- Keep Dashboard onboarding orchestration in host/ui layers, not in core
- Treat Codex local session files as immutable external input
- Reuse the same parsing and normalization rules for preview and import whenever feasible
