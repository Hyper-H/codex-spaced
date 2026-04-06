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
