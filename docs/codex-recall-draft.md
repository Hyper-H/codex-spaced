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
