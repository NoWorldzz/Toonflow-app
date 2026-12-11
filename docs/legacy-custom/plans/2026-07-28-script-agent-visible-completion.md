# Script Agent Visible Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让编剧 Agent 在最多 8 次资料读取后仍能完成最终剧本输出，并确保任何执行或持久化失败都以可见终态返回用户。

**Architecture:** 保留现有工具调用保护，仅将流步骤预算与工具执行预算分离；在消息完成前执行产物持久化；子 Agent 失败时切换到新的决策消息，并在外层错误路径重新同步活动消息。提示词只收紧资料读取范围，不改变官方逐集派发协议。

**Tech Stack:** TypeScript、AI SDK `streamText`、Socket.IO、Node test runner、Knex/MySQL。

---

### Task 1: 为最终输出保留一步

**Files:**
- Modify: `src/utils/aiToolLoopGuard.ts`
- Modify: `src/utils/ai.ts`
- Test: `src/utils/aiToolLoopGuard.test.ts`

- [ ] **Step 1: 写失败测试**

在 `aiToolLoopGuard.test.ts` 导入 `SCRIPT_AGENT_MAX_TOOL_CALLS` 和 `SCRIPT_AGENT_MAX_STEPS`，断言步骤数等于工具数加一；读取 `ai.ts` 并断言 `invoke`、`stream` 都使用 `stepCountIs(SCRIPT_AGENT_MAX_STEPS)`。

- [ ] **Step 2: 运行测试确认失败**

Run: `yarn tsx --test src/utils/aiToolLoopGuard.test.ts`

Expected: FAIL，提示两个常量尚未导出或 `ai.ts` 仍使用固定值 8。

- [ ] **Step 3: 实现最小修改**

在 `aiToolLoopGuard.ts` 增加：

```ts
export const SCRIPT_AGENT_MAX_TOOL_CALLS = 8;
export const SCRIPT_AGENT_MAX_STEPS = SCRIPT_AGENT_MAX_TOOL_CALLS + 1;
```

`ai.ts` 的工具保护使用 `SCRIPT_AGENT_MAX_TOOL_CALLS`，两个 `stopWhen` 使用 `SCRIPT_AGENT_MAX_STEPS`。重复调用上限仍为 2。

- [ ] **Step 4: 运行测试确认通过**

Run: `yarn tsx --test src/utils/aiToolLoopGuard.test.ts`

Expected: 3 tests pass, 0 fail。

### Task 2: 保证产物失败和最终说明可见

**Files:**
- Modify: `src/agents/scriptAgent/index.ts`
- Test: `src/agents/scriptAgent/streamCompletion.test.ts`
- Test: `src/agents/scriptAgent/originalReviewFlow.test.ts`

- [ ] **Step 1: 写失败行为测试**

新增 `streamCompletion.test.ts`，使用记录事件的消息对象和只输出一个文本块的异步流调用导出的 `consumeFullStream`。最终回调抛出“持久化失败”，断言没有 `text.complete` 或 `message.complete`，并且产生 `text.error` 和 `message.error`。

- [ ] **Step 2: 写失败合同测试**

在 `originalReviewFlow.test.ts` 断言产物持久化作为 `consumeFullStream` 的完成前回调传入；断言 `runAgent` 的失败分支创建新的“视频策划”消息后再抛错；断言 `consumeFullStream` 的 catch 在发送错误前同步消息。

- [ ] **Step 3: 运行测试确认失败**

Run: `yarn tsx --test src/agents/scriptAgent/streamCompletion.test.ts src/agents/scriptAgent/originalReviewFlow.test.ts`

Expected: FAIL，原因是 `consumeFullStream` 未导出、没有完成前回调，且失败分支未切换消息。

- [ ] **Step 4: 实现完成前校验**

将 `consumeFullStream` 导出并增加可选参数：

```ts
beforeComplete?: (response: string) => Promise<void> | void
```

在 `text.complete()` 和 `msg.complete()` 前规范化最终文本并执行 `beforeComplete`。catch 首先调用消息同步函数，然后追加公开错误并把内容和消息标记为 `error`。

- [ ] **Step 5: 接入持久化与失败路由**

`runAgent` 将 `persistScriptAgentExecutionArtifact` 放入 `beforeComplete` 回调。执行流或记忆保存失败时，创建新的“视频策划”消息赋给 `parentCtx.msg` 后重新抛错；成功路径保持原有消息切换。

- [ ] **Step 6: 运行测试确认通过**

Run: `yarn tsx --test src/agents/scriptAgent/streamCompletion.test.ts src/agents/scriptAgent/originalReviewFlow.test.ts src/agents/scriptAgent/executionPersistence.test.ts`

Expected: all tests pass, 0 fail。

### Task 3: 限定当前集资料读取范围

**Files:**
- Modify: `data/skills/script_execution_script.md`
- Test: `src/agents/scriptAgent/originalReviewFlow.test.ts`

- [ ] **Step 1: 写失败合同测试**

读取 `script_execution_script.md`，断言执行层只读取骨架为当前任务集映射的覆盖章节，并禁止为了连续性重复读取已完成集的小说原文和事件。

- [ ] **Step 2: 运行测试确认失败**

Run: `yarn tsx --test src/agents/scriptAgent/originalReviewFlow.test.ts`

Expected: FAIL，当前提示词没有明确禁止重复读取已完成集资料。

- [ ] **Step 3: 收紧一条执行流程说明**

将执行流程第 1 条明确为：先读取骨架和改编策略；连续性只读取上一集剧本；根据骨架的当前集覆盖章节读取原文与事件；不得读取已完成集对应章节的原文和事件。

- [ ] **Step 4: 运行测试确认通过**

Run: `yarn tsx --test src/agents/scriptAgent/originalReviewFlow.test.ts`

Expected: all tests pass, 0 fail。

### Task 4: 全量验证和生产部署

**Files:**
- Verify: `src/agents/scriptAgent/**`
- Verify: `src/core/billing/**`
- Verify: `src/core/models/**`
- Verify: `Toonflow-web/src/utils/useChat.ts`

- [ ] **Step 1: 运行后端相关测试**

Run: `yarn tsx --test src/agents/scriptAgent/*.test.ts src/utils/aiToolLoopGuard.test.ts src/core/billing/*.test.ts src/core/models/*.test.ts src/core/scriptWorkflow/*.test.ts`

Expected: 0 failures。

- [ ] **Step 2: 运行后端静态检查和构建**

Run: `yarn lint && yarn build`

Expected: exit 0。

- [ ] **Step 3: 运行前端检查和构建**

Run: `yarn type-check && yarn build`

Working directory: `../Toonflow-web`

Expected: exit 0。

- [ ] **Step 4: 审查聚焦差异**

确认仅修改工具步数策略、编剧消息终态、执行提示词、测试和文档；积分金额、退款调用、模型解析、逐集派发协议均未改变。

- [ ] **Step 5: 安全部署**

构建前端产物后，仅同步相关源码、测试外运行文件和 `dist` 到 `/tmp/halo-drama-release`，安装至 `/opt/halo-drama`，执行 `sudo /opt/halo-drama/deploy/update.sh`。不得运行旧根目录 `deploy.sh`，不得删除 Docker volume。

- [ ] **Step 6: 只读生产核验**

确认新 MySQL 备份非空、五个容器健康且重启次数为 0、运行时代码包含 9 步/8 工具策略和完成前持久化、HTTPS 返回 200。核对项目 `1785220769811` 仍只有 EP01/EP02 且最新失败退款存在；不触发新的付费模型请求。
