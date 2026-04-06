# codex-spaced Local Session Import and History Onboarding Plan

## Goal Description

将 `codex-spaced` 的输入主路径从“用户手工准备线程导出 JSON”升级为“自动读取 Codex 本地 session 文件”，并补上一个 Dashboard 内的首次历史导入引导，让普通用户在安装项目后无需手工准备输入文件就能开始使用。

新的产品方向明确如下：

- 正式输入真源改为：
  - `~/.codex/sessions`
  - `~/.codex/archived_sessions`
- `session_index.jsonl` 不作为第一版的必要依赖
- 手工 JSON 导入不再作为用户主路径，但可以在工程内部保留为 debug / fallback 能力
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
  - Negative Tests (expected to FAIL):
    - 若系统仍要求用户在主路径下提供 `--input <json>` 才能使用主要功能，则验收失败。
    - 若导入器只能处理 `session_index.jsonl` 而无法直接处理 session 正文文件，则验收失败。

- AC-2: 第一版正文读取必须以 `sessions/archived_sessions` 为真源，并能正确提取 user / assistant 消息。
  - Positive Tests (expected to PASS):
    - 对真实 `jsonl` 事件流，导入器能从 `event_msg -> payload.type = user_message -> payload.message` 提取用户消息。
    - 对真实 `jsonl` 事件流，导入器能从 `response_item -> payload.type = message -> payload.role = assistant` 提取 assistant 文本。
    - 非正文事件如 `session_meta`、`turn_context`、tool call、reasoning 不会被误当作普通聊天消息。
  - Negative Tests (expected to FAIL):
    - 如果系统把 tool output、system prompt 或 reasoning 直接混入最终消息列表，测试应失败。
    - 如果 assistant 消息解析不到 `payload.content[].text` 而导致正文缺失，测试应失败。

- AC-3: 导入器必须对“正在写入中”的 session 文件有稳定性保护，避免脏读与重复处理。
  - Positive Tests (expected to PASS):
    - 0 字节文件不会进入导入流程。
    - 最近仍在变化的文件会被延后处理，而不是立即当作完整 session 导入。
    - 已处理文件会通过路径、大小、hash 或等价导入状态记录实现幂等。
  - Negative Tests (expected to FAIL):
    - 活跃中的 session 文件被读入后产生不完整线程时，测试应失败。
    - 同一稳定文件被重复导入并生成重复线程或重复卡片时，测试应失败。

- AC-4: 默认持续模式必须只跟踪“启用项目之后的新 session”，不会自动把全部历史会话直接灌入知识库。
  - Positive Tests (expected to PASS):
    - 新安装用户在未主动执行历史导入前，旧 session 不会自动生成知识卡或 Anki 卡片。
    - 项目启用后新产生的 session 能进入正常的 daily pipeline。
  - Negative Tests (expected to FAIL):
    - 首次启动时系统自动导入全部历史 session，导致大规模卡片突增，则验收失败。
    - 新旧 session 边界不可追踪，导致用户无法控制“从什么时候开始纳入知识库”，测试应失败。

- AC-5: 首次使用必须在 Dashboard 中提供历史导入 onboarding，而不是把历史导入交给 CLI 作为唯一主入口。
  - Positive Tests (expected to PASS):
    - 第一次打开 Dashboard 时，若知识库尚未初始化，用户会看到 setup / onboarding 页面。
    - onboarding 会检测本地 Codex session 是否存在，并展示是否可导入历史内容。
    - onboarding 支持用户选择“不导入历史，直接从现在开始”。
  - Negative Tests (expected to FAIL):
    - 若首次使用只能通过 CLI 执行历史导入，则验收失败。
    - 若首次 Dashboard 直接显示空的 Today 页面，而没有导入引导，用户体验验收应失败。

- AC-6: 历史导入 UI 必须按天勾选，而不是按线程逐条选择。
  - Positive Tests (expected to PASS):
    - Dashboard 导入页按日期列出可导入内容，每一行都可勾选。
    - 每个日期项至少展示：日期、线程数、预计知识点数、预计卡片数。
    - 提供批量操作：最近 7 天、最近 30 天、全选、清空。
  - Negative Tests (expected to FAIL):
    - 第一版若要求用户逐线程勾选才能导入，则验收失败。
    - 若日期级别的预估信息缺失，导致用户无法判断导入规模，则体验验收失败。

- AC-7: 历史导入确认前必须向用户展示导入规模预估，帮助控制知识库膨胀。
  - Positive Tests (expected to PASS):
    - 用户勾选日期后，可以看到预计选中天数、线程数、知识点数和卡片数。
    - 用户确认后才真正执行导入。
  - Negative Tests (expected to FAIL):
    - 用户看不到导入规模预估就直接开始批量导入，验收失败。
    - 导入结果远高于确认页展示的规模，且偏差不可解释，测试应失败。

- AC-8: 主处理策略必须仍然是按天批处理，同时提供 `refresh today` 作为手动即时刷新，而不是默认做实时逐线程重算。
  - Positive Tests (expected to PASS):
    - 系统支持日级批处理导入与整理。
    - 系统支持一个单独的 `refresh today` 或等价入口，用于手动刷新今天已稳定的 session。
    - `refresh today` 不会破坏默认日级批处理模式。
  - Negative Tests (expected to FAIL):
    - 系统默认对每次线程更新都立即重新提取和重同步，则验收失败。
    - 没有日级整理能力，只能做即时会话处理，则验收失败。

- AC-9: 架构上必须把 Codex 本地 session 输入封装为 adapter 层能力，与现有 core pipeline 解耦。
  - Positive Tests (expected to PASS):
    - 新增 `codex-local-source` 或等价 adapter 层，负责发现、读取、标准化本地 session。
    - `core` 仍然只消费统一后的 `Thread` 数据结构，不直接理解 Codex 原始事件格式。
    - 现有 `collect/extract/cards/run daily` 逻辑能够复用，不需要为本地 session 输入重写核心提取层。
  - Negative Tests (expected to FAIL):
    - 如果把 `jsonl` 事件解析直接塞进 `core`，架构边界测试应失败。
    - 若 Dashboard 或 CLI 自己各自实现一套不同的 session 解析逻辑，设计审查应失败。

- AC-10: JSON 导入应降级为内部/高级模式，而不是继续出现在用户主流程中。
  - Positive Tests (expected to PASS):
    - README、Dashboard、主 onboarding 不再把手工 JSON 导入作为主推荐路径。
    - 工程内部仍可保留 `--input` 或 fixture 路径用于测试、调试或兜底。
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
- Dashboard 首次历史导入 onboarding
- 按天勾选历史导入
- `refresh today` 手动刷新
- 与现有 Anki / Dashboard / optional Notion 流程打通
- 保留但弱化 JSON 导入作为内部 fallback

该上界允许补充更多日期预估、导入进度展示、部分 session 标题增强，但不要求在第一版里引入实时监听、线程级精细选择或 `session_index` 深度集成。

### Lower Bound (Minimum Acceptable Scope)

实现一个能真正替代手工 JSON 主路径的第一版，至少包含：

- 从 `sessions` 读取稳定 session 文件
- 解析 user / assistant 正文
- 生成标准化 `Thread`
- 提供首次 Dashboard 历史导入页面
- 支持按天勾选导入
- 默认不自动导入旧历史
- 保留日级批处理与 `refresh today`

若缺少上述任一项，则还不足以称为“自动本地会话导入主路径”。

### Allowed Choices

- Can use: `TypeScript`、`Node.js`、`SQLite`、现有 adapter/core/host 架构、文件哈希或 mtime 稳定判定、Dashboard onboarding UI。
- Can use: 暂时从 session 内容或首条用户消息派生标题，而不是第一版就引入 `session_index`。
- Can use: 保留 `--input` 作为 debug / fixture / fallback 能力。
- Cannot use: 依赖 Codex 私有 sqlite 表作为第一版主数据源、把实时逐线程重算当成默认模式、要求用户继续手工准备 JSON 才能进入主流程、第一版就做线程级手工选择。

> **Note on Deterministic Designs**: 这一轮优化对产品方向约束很强，尤其是“sessions 为正式输入真源”“Dashboard 首次导入”“按天勾选”“默认不导入历史”，因此设计空间相对收敛。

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
6. 写入导入状态
7. 进入现有 daily pipeline

### Relevant References

- `D:\Projects\codex-spaced\docs\superpowers\specs\2026-04-06-codex-local-session-import-draft.md` - 本 plan 的直接输入 draft。
- `D:\Projects\codex-spaced\docs\anki-plan-v2.md` - 现有 Anki-first MVP 基础计划。
- `D:\Projects\codex-spaced\docs\technical-design-v2.md` - 当前 Anki-first 架构边界。
- `D:\Projects\codex-spaced\src\adapters\codex-source\` - 当前基于文件输入的 source 适配器，可作为参考。
- `D:\Projects\codex-spaced\src\core\domain.ts` - 当前标准化 `Thread` 与后续资产模型所在位置。
- `D:\Projects\codex-spaced\src\core\pipeline.ts` - 现有日级流水线入口，应尽可能复用。
- `C:\Users\48123\.codex\sessions` - 当前本机真实 session 真源目录。
- `C:\Users\48123\.codex\archived_sessions` - 当前本机旧 session 真源目录。

## Dependencies and Sequence

### Milestones
1. Milestone 1: 定义本地 session 输入 contract
   - Phase A: 明确 session 文件发现、稳定性判定和标准化 `Thread` contract。
   - Phase B: 明确 `session_index` 第一版不接入的产品边界。
2. Milestone 2: 打通本地 session 读取与转换
   - Phase A: 实现 session 目录扫描与 `jsonl` 读取。
   - Phase B: 提取 user / assistant 消息并归一化为内部 `Thread`。
3. Milestone 3: 增加导入状态与幂等机制
   - Phase A: 落地文件稳定性判断。
   - Phase B: 落地导入状态记录，避免重复导入。
4. Milestone 4: 打通主日级流水线
   - Phase A: 让本地 session 输入进入现有 collect/extract/cards 路径。
   - Phase B: 让 daily batch 与 `refresh today` 共存。
5. Milestone 5: 实现 Dashboard onboarding
   - Phase A: 增加首次使用导入引导。
   - Phase B: 增加按天勾选、导入预估和确认。
6. Milestone 6: 收口用户输入路径
   - Phase A: 从用户主文档与主流程中移除手工 JSON 导入。
   - Phase B: 保留工程内部 fallback 能力。

相对依赖关系如下：

- 在未定义 `Thread` 转换 contract 之前，不应开始 UI 导入页实现。
- 在未处理文件稳定性之前，不应把自动读取设为正式主路径。
- 在未完成导入状态记录之前，不应开始长期自动批处理。
- 在未把 Dashboard onboarding 打通前，不应对外宣称“安装后即可直接使用”。

## Implementation Notes

### Code Style Requirements
- Implementation code and comments must NOT contain plan-specific terminology such as "AC-", "Milestone", "Step", "Phase", or similar workflow markers
- These terms are for plan documentation only, not for the resulting codebase
- Use descriptive, domain-appropriate naming in code instead
- Keep Codex 本地 session 解析逻辑封装在 adapter 层
- Keep Dashboard onboarding orchestration in host/ui layers, not in core

--- Original Design Draft Start ---

# codex-spaced Local Session Import and History Onboarding Draft

## 1. Draft Goal

为 `codex-spaced` 增加一个新的正式输入模式：

- 不再把“手工准备线程导出 JSON”作为用户主路径
- 改为默认从 Codex 本地 `sessions` 中自动读取会话
- 在首次使用时，通过 Dashboard 提供“历史会话导入”引导
- 用户可以按天勾选历史内容，导入到项目知识库，并进一步生成 Anki 卡片

这个优化的核心目标是把产品真正做成：

**用户安装项目后，不需要手工准备输入文件，就可以直接开始用。**

## 2. New Product Direction

### 2.1 Default input path

新的默认输入源应当是：

- `C:\Users\<user>\.codex\sessions`
- `C:\Users\<user>\.codex\archived_sessions`

也就是说，项目应直接从 Codex 本地会话文件读取内容，而不是要求用户先手动导出 JSON。

### 2.2 JSON import path

手工 `json` 导入不再应该作为用户主路径。

新的定位建议是：

- **用户侧：隐藏 / 不强调**
- **工程侧：保留**

保留原因：

- fixture 测试
- 本地调试
- 应急兜底

所以产品上不要再把“用户导入 JSON”当主流程，但代码里可以保留 `--input` 作为 debug / fallback 能力。

### 2.3 session_index position

`session_index.jsonl` 不再作为第一版正式输入链路的必要依赖。

建议：

- **第一版自动导入：只依赖 `sessions` / `archived_sessions`**
- `session_index.jsonl` 视为未来增强项，而不是必须项

原因：

- 真正的正文在 `sessions/*.jsonl`
- session index 更像辅助索引而不是正文真源
- 先减少依赖，会让第一版更稳

## 3. What We Learned About Codex Local Data

### 3.1 sessions

Codex 本地 `sessions` 目录结构目前看起来是：

```text
sessions/
  YYYY/
    MM/
      DD/
        rollout-<timestamp>-<session-id>.jsonl
```

也就是说：

- 按天分文件夹
- 一天里可能有很多个 `jsonl`
- 基本可以理解为：一个 session / thread 一个 `jsonl`

### 3.2 archived_sessions

`archived_sessions` 存放已归档的旧会话，同样使用 `jsonl`。

### 3.3 session_index

`session_index.jsonl` 主要包含：

- `id`
- `thread_name`
- `updated_at`

它更像：

- 线程索引
- 标题索引
- 更新时间索引

但不是聊天正文主来源。

## 4. Where User Chat Content Actually Lives

在 `sessions/*.jsonl` 中：

### 4.1 user message

用户聊天内容位于：

- top-level `type = "event_msg"`
- `payload.type = "user_message"`
- 正文在 `payload.message`

### 4.2 assistant message

assistant 回复位于：

- top-level `type = "response_item"`
- `payload.type = "message"`
- `payload.role = "assistant"`
- 正文通常位于 `payload.content[].text`

### 4.3 mixed event stream

同一个 session 文件中还会包含：

- `session_meta`
- `turn_context`
- tool calls
- tool outputs
- reasoning
- system / developer prompt

因此它是事件流，不是“干净的 transcript JSON”。

## 5. Recommended Read Strategy

### 5.1 First version

第一版建议：

- **只读 `sessions` 和 `archived_sessions`**
- 不强依赖 `session_index`

### 5.2 Why

因为：

- 正文已经足够提取学习点
- 标题可以先从 session 内容或首条 user message 派生
- 这样可以更快落地自动导入主路径

### 5.3 Later enhancement

如果未来发现有必要，再加 `session_index` 作为增强项，用来：

- 补标题
- 更快发现更新线程
- 减少扫描成本

## 6. Recommended User Experience

这次优化不建议做成：

- 实时监听线程一更新就立刻整理

我更推荐两层产品行为：

### 6.1 Default continuous mode

默认持续模式：

- 自动读取新的本地 session
- 但按天批量整理

### 6.2 First-use history import

首次使用时提供一个 onboarding：

- 让用户决定是否导入过去的历史会话

## 7. First-Use History Import

这是这次讨论中最重要的新方向之一。

### 7.1 Why it matters

如果项目只从“安装之后的新 session”开始记录，会有明显问题：

- 用户第一次打开时内容太少
- 过去积累的大量高价值学习记录无法进入知识库

### 7.2 Recommended default rule

我推荐：

- 默认 **不自动导入全部历史会话**
- 用户首次使用时，由用户明确选择是否导入历史

如果用户不导入：

- 默认此前的旧 session 都不进入知识库
- 只从启用本项目之后的新 session 开始持续追踪

这个规则清晰、可解释，也不容易让用户一开始被大量卡片淹没。

## 8. Why This Should Live In The Dashboard

这个功能非常适合放在 Dashboard，而不是以 CLI 为主入口。

原因：

- 大部分普通用户不会喜欢用 CLI
- 历史导入涉及选择、预览、确认，更适合图形界面
- Dashboard 本来就是“每日学习入口”，把首次导入也放进去更自然

所以推荐的产品形态是：

### 8.1 First launch

第一次打开 Dashboard 时，先进入一个 setup / onboarding 页面，而不是直接进空的 `Today` 页面。

### 8.2 Onboarding responsibilities

这个 onboarding 页面负责：

- 检测本地 Codex session 是否存在
- 检测 Anki / AnkiConnect 是否可用
- 让用户决定是否导入历史会话
- 让用户选择导入哪些日期
- 展示预估结果
- 触发导入任务

## 9. History Import Selection Design

你刚才的新要求我觉得非常合理：

### 9.1 By-day checkbox selection

历史导入不做成“按线程逐个选择”，而做成：

- **按天勾选**

每一行代表一天，用户只需要勾选想导入的日期。

### 9.2 Each date row should show

建议每个日期行展示：

- 日期
- 线程数
- 预计可提取知识点数
- 预计生成卡片数

### 9.3 Convenience actions

建议增加：

- `Select recent 7 days`
- `Select recent 30 days`
- `Select all`
- `Clear all`

### 9.4 Import confirmation

用户勾选后，在真正导入前展示：

- 选中了多少天
- 预计多少线程
- 预计多少卡片

这样用户更容易控制规模。

## 10. Recommended Processing Strategy

### 10.1 Daily batch mode

主模式仍然建议是：

- 按天批处理
- 默认整理“昨天”或“今天之前稳定完成的会话”

### 10.2 Manual refresh today

保留一个可选入口：

- `refresh today`
- 只在用户想立即看到今天总结时使用

### 10.3 Avoid real-time thread rebuilds

不建议：

- 线程一更新就立刻重算

原因：

- 文件可能还在写
- 会重复提取
- 会重复制卡
- 会让 Anki / Dashboard / Notion 抖动

## 11. Stability Rules

读取 `sessions` 时需要稳定性保护：

- 跳过 0 字节文件
- 跳过最近仍在变化的文件
- 记录已处理文件的：
  - path
  - size
  - hash
  - last_seen_at

建议文件稳定判定：

- 文件最后修改时间距离当前至少 N 分钟
- 或连续两次扫描大小不变

## 12. Recommended Architecture

建议新增一个本地 session 输入适配层：

```text
src/
  adapters/
    codex-local-source/
      session-discovery.ts
      session-reader.ts
      session-normalizer.ts
      file-stability.ts
      import-state.ts
```

职责建议：

- `session-discovery.ts`
  - 扫描 `sessions` 和 `archived_sessions`
- `session-reader.ts`
  - 按行读取 `jsonl`
- `session-normalizer.ts`
  - 只提取 user / assistant 核心消息
  - 转成内部 `Thread`
- `file-stability.ts`
  - 判断 session 文件是否可安全读取
- `import-state.ts`
  - 记录哪些文件已经导入过

## 13. Recommended Product Commands

虽然 Dashboard 是主入口，但底层仍然建议有命令支持：

### 13.1 import history

```bash
codex-spaced import history --from YYYY-MM-DD --to YYYY-MM-DD
```

### 13.2 import local by date

```bash
codex-spaced import local --date YYYY-MM-DD
```

### 13.3 refresh today

```bash
codex-spaced refresh today
```

但这些更像：

- automation / debug / advanced user入口

真正面向用户的主入口还是 Dashboard。

## 14. Scope Boundaries

这一轮优化建议聚焦于：

- 从本地 session 自动读取正文
- 首次使用时提供历史导入
- Dashboard 中按天勾选导入
- 与现有提取 / 卡片 / Anki 流程打通

当前不建议顺手做：

- 逐线程实时监听并秒级更新
- 依赖 Codex 私有 sqlite 表作为主数据源
- 第一版就做按线程细粒度 UI 选择
- 自动写回 Codex

## 15. Product Recommendation

综合我们刚才的讨论，我推荐的新正式方向是：

1. `sessions/archived_sessions` 作为唯一正式输入真源
2. `session_index` 暂时不接入第一版主链路
3. 手工 JSON 导入从用户主路径移除，但代码里可保留为 debug / fallback
4. 默认只追踪新 session
5. 首次启动通过 Dashboard 提供历史导入
6. 历史导入按天勾选
7. 主流程按天批处理
8. 额外提供 `refresh today` 作为手动即时更新模式

## 16. Recommended Next Step

基于当前清晰度，我认为：

- **这份新的整合版 draft 已经足够直接交给 `humanize-gen-plan`**
- 不一定还需要再走一轮 superpowers

只有当你还想继续讨论这些问题时，才值得再来一轮 superpowers：

- 第一版要不要完全不显示线程标题
- 历史导入是否默认推荐最近 7 天还是 30 天
- `refresh today` 要不要放在 Today 页主按钮里
- 历史导入完成后要不要立即同步到 Anki

如果这些你已经大致接受了，我建议下一步直接：

1. 你检查这份 draft
2. 确认后我用 `humanize-gen-plan`
3. 再用 `humanize-rlcr`

## 17. One-Sentence Recommendation

**把自动读取本地 `sessions/jsonl` 作为正式输入源，把首次历史导入做进 Dashboard，并采用“按天勾选导入 + 默认不导入旧历史 + 日级批处理”的方案，是当前最自然、最可用、最符合产品形态的优化方向。**

--- Original Design Draft End ---
