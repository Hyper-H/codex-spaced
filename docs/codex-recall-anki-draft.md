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
