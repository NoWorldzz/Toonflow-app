# 积分充值与微信支付 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** 上线微信 Native/H5 充值、幂等到账和真实用量积分结算，并确保最优惠套餐下平台模型支付手续费后毛利率不低于 85%。

**Architecture:** MySQL 是支付订单、计费操作、余额和流水的唯一业务状态源。模型调用先创建持久化计费操作并预扣，成功后按实际图片数、视频秒数或 LLM 每步 Token 结算，失败幂等退款；微信回调和主动查单共用同一个事务到账入口。微信协议封装在 WechatPayGateway，前端只展示服务端订单状态。

**Tech Stack:** TypeScript、Express 5、Knex、MySQL 8、BullMQ/Redis、AI SDK 6、Vue 3、TDesign、wechatpay-axios-plugin@0.9.6、qrcode@1.5.4、Node test、Playwright。

---

## 文件结构

后端新增：

- src/core/billing/usagePricing.ts：唯一用量价格、取整和毛利门禁。
- src/core/billing/usageSettlement.ts：预授权、成功结算和失败退款事务。
- src/core/billing/commercialBillingSchema.ts：计费操作和支付订单 schema。
- src/core/billing/billableText.ts：AI SDK usage 适配。
- src/core/billing/paymentTypes.ts：稳定支付类型。
- src/core/billing/paymentConfig.ts：微信配置启用门禁。
- src/core/billing/wechatPayGateway.ts：微信 API v3 适配层。
- src/core/billing/paymentOrderService.ts：创建、查询、关单和状态转换。
- src/core/billing/rechargeCreditService.ts：一次性到账。
- src/core/billing/paymentReconciler.ts：查单补偿与过期关单。
- src/routes/billing/recharge.ts：同一挂载点内的订单创建、查询、关单和通知 HTTP 边界。
- src/core/billing/paymentRateLimit.ts：基于 Redis 的跨进程创建订单限流。
- src/core/billing/paymentStatementReconciler.ts：微信日账单、本地订单和积分流水三方对账。
- src/core/billing/marginMonitor.ts：实际成本毛利监控和连续低毛利自动停用。

前端新增：

- Toonflow-web/src/utils/rechargeOrder.ts：订单状态恢复和轮询。
- Toonflow-web/src/utils/rechargeOrder.test.ts：轮询、终态和刷新测试。

关键修改：

- 后端 package.json、yarn.lock、src/app.ts、src/router.ts、src/lib/initDB.ts、src/lib/fixDB.ts、src/types/database.d.ts。
- src/core/billing/credits.ts、媒体计费 wrapper、恢复模块和真实生成路由。
- src/utils/ai.ts，以及 Task 6 明列的全部 Ai.Text().invoke/stream 调用文件。
- 模型目录类型、保存/上架 API 和管理员模型目录页面。
- src/worker.ts、根 docker-compose.yml、.env.deploy.example。
- 前端 billingConfig.vue、billingCosts.ts、全部语言文件和当前价格展示页面。

---

### Task 1: 唯一用量定价内核

**Files:**
- Create: src/core/billing/usagePricing.ts
- Create: src/core/billing/usagePricing.test.ts

- [ ] **Step 1: 写失败测试**

~~~ts
test("标准价格和 BYOK 25%", () => {
  assert.equal(calculateUsageCredits({ capability: "image", imageCount: 1 }, "platform").finalCredits, 2);
  assert.equal(calculateUsageCredits({ capability: "video", durationSec: 8 }, "user").finalCredits, 64);
  assert.equal(calculateUsageCredits({
    capability: "text",
    llmSteps: [{ inputTokens: 4000, outputTokens: 1000 }],
  }, "platform").finalCredits, 2.6);
  assert.equal(calculateUsageCredits({
    capability: "text",
    llmSteps: [{ inputTokens: 1, outputTokens: 1 }],
  }, "user").finalCredits, 0.5);
});

test("最优惠套餐下基准能力毛利不少于 85%", () => {
  assert.ok(grossMarginAtWorstPackage({ credits: 2, providerCostYuan: 0.02 }) >= 0.85);
  assert.ok(grossMarginAtWorstPackage({ credits: 32, providerCostYuan: 0.4 }) >= 0.85);
  assert.doesNotThrow(() => validateMarginFloor({ credits: 1, providerCostYuan: 0.013 }));
  assert.throws(() => validateMarginFloor({ credits: 1, providerCostYuan: 0.02 }), /85%/);
});
~~~

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/usagePricing.test.ts

Expected: FAIL，Cannot find module './usagePricing'。

- [ ] **Step 3: 实现公式**

~~~ts
export const PRICING_VERSION = "2026-08-03";
export const WORST_NET_YUAN_PER_CREDIT = 129 * (1 - 0.006) / 1400;
export const BASE_PRICE = {
  image: 2,
  videoSecond: 32,
  llmInputPer1k: 0.4,
  llmOutputPer1k: 1,
  llmMinimumPerStep: 2,
} as const;

export type UsagePriceProfile = {
  image: number;
  videoSecond: number;
  llmInputPer1k: number;
  llmOutputPer1k: number;
  llmMinimumPerStep: number;
};

export function calculateUsageCredits(
  measure: UsageMeasure,
  source: ModelSource,
  price: UsagePriceProfile = BASE_PRICE,
) {
  let standardCredits = 0;
  if (measure.capability === "image") standardCredits = measure.imageCount * price.image;
  if (measure.capability === "video") standardCredits = measure.durationSec * price.videoSecond;
  if (measure.capability === "text") {
    standardCredits = measure.llmSteps.reduce((sum, step) => sum + Math.max(
      price.llmMinimumPerStep,
      step.inputTokens / 1000 * price.llmInputPer1k
        + step.outputTokens / 1000 * price.llmOutputPer1k,
    ), 0);
  }
  if (!Number.isFinite(standardCredits) || standardCredits <= 0) throw new Error("成功用量必须大于 0");
  return {
    standardCredits,
    finalCredits: applyModelBillingRate(standardCredits, source),
    pricingVersion: PRICING_VERSION,
  };
}

export function grossMarginAtWorstPackage(input: { credits: number; providerCostYuan: number }) {
  const netRevenue = input.credits * WORST_NET_YUAN_PER_CREDIT;
  return (netRevenue - input.providerCostYuan) / netRevenue;
}
~~~

validateMarginFloor 在 margin < 0.85 时抛中文错误。所有数量和 Token 必须校验为有限非负数，最终成功用量必须大于零。

- [ ] **Step 4: 验证绿灯并提交**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/usagePricing.test.ts

Expected: 2 tests PASS，0 failures。

~~~bash
git add src/core/billing/usagePricing.ts src/core/billing/usagePricing.test.ts
git commit -m "feat: define commercial usage pricing"
~~~

---

### Task 2: 持久化计费操作和原子结算

**Files:**
- Create: src/core/billing/commercialBillingSchema.ts
- Create: src/core/billing/usageSettlement.ts
- Create: src/core/billing/usageSettlement.test.ts
- Modify: src/lib/initDB.ts
- Modify: src/lib/fixDB.ts
- Modify: src/types/database.d.ts
- Modify: src/core/billing/credits.ts

- [ ] **Step 1: 写 MySQL 并发失败测试**

建立用户 991001 和 1000 积分。并发 reserve 同一 operation 只产生一条 spend；预扣 10、实际 2.6 后只有一条 7.4 refund；重复 settle 不改余额；失败全退；settled/refunded 是终态。

~~~ts
const first = await reserveUsageCredits({
  userId: 991001,
  billingOperationId: "test-usage-1",
  reservedCredits: 10,
  capability: "text",
  modelSource: "platform",
  description: "测试",
});
assert.equal(first.duplicate, false);

const settled = await settleUsageCredits({
  userId: 991001,
  billingOperationId: "test-usage-1",
  measure: { capability: "text", llmSteps: [{ inputTokens: 4000, outputTokens: 1000 }] },
});
assert.equal(settled.finalCredits, 2.6);
assert.equal(settled.refundCredits, 7.4);
~~~

- [ ] **Step 2: 验证红灯**

Run in the MySQL-backed app container: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/usageSettlement.test.ts

Expected: FAIL，缺少 o_billing_operation 或 usageSettlement。

- [ ] **Step 3: 建表并挂入初始化/修复流程**

o_billing_operation 字段：id(128) 主键、userId、capability、modelSource、status(reserved|settled|refunded)、reservedCredits、finalCredits、refundCredits、usageJson、priceSnapshot、description、createdAt、updatedAt、settledAt；索引 (userId,status,updatedAt)。

initDB.ts 和 fixDB.ts 都调用 ensureCommercialBillingSchema；database.d.ts 增加精确类型。禁止改动 o_credits 现有余额值。

- [ ] **Step 4: 实现三个事务入口**

~~~ts
reserveUsageCredits(input): Promise<ReserveResult>
settleUsageCredits(input): Promise<SettleResult>
refundUsageCredits(input): Promise<RefundResult>
~~~

三者在同一 Knex 事务锁定 o_credits 和 o_billing_operation。消费流水键为 usage:{operationId}，退款键为 usage-refund:{operationId}。settle 更新原消费流水最终 priceSnapshot；实际用量超过预授权时抛 USAGE_EXCEEDS_RESERVATION，禁止负余额。

- [ ] **Step 5: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/usageSettlement.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/credits.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/credits.once.test.ts
~~~

Expected: 全部 exit 0，并发仅一条 spend 和 refund。

~~~bash
git add src/core/billing/commercialBillingSchema.ts src/core/billing/usageSettlement.ts src/core/billing/usageSettlement.test.ts src/lib/initDB.ts src/lib/fixDB.ts src/types/database.d.ts src/core/billing/credits.ts
git commit -m "feat: add idempotent usage settlement"
~~~

---

### Task 3: 模型成本档案和 85% 上架门禁

**Files:**
- Modify: src/core/models/modelCatalogTypes.ts
- Modify: src/core/models/modelCatalog.ts
- Modify: src/core/models/modelPricing.ts
- Modify: src/core/models/modelPricing.test.ts
- Modify: src/routes/admin/modelCatalog/upsert.ts
- Modify: src/routes/admin/modelCatalog/setStatus.ts
- Modify: src/routes/admin/modelCatalog/previewQuote.ts
- Modify: Toonflow-web/src/components/setting/components/modelCatalog.vue

- [ ] **Step 1: 写低毛利模型不可上架测试**

图片 2 积分、成本 0.02 可上架；图片 1 积分、成本 0.02 被拒绝；文本档案同时校验输入 5 元/M 和输出 13 元/M。

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx src/core/models/modelPricing.test.ts

Expected: FAIL，缺 validateCatalogMargin 或 costProfile。

- [ ] **Step 3: 实现成本档案**

~~~ts
export type ModelCostProfile =
  | { kind: "image"; yuanPerImage: number }
  | { kind: "video"; yuanPerSecond: number }
  | { kind: "text"; inputYuanPerMillion: number; outputYuanPerMillion: number };

export type ModelUsagePriceProfile = UsagePriceProfile;
~~~

完整档案写 extra.costProfile 和 extra.usagePriceProfile，costHint/creditPrice 只做列表摘要与兼容展示。upsertCatalog 和 setCatalogStatus(..., "active") 必须服务端调用 validateCatalogMargin；缺档案或低于 85% 禁止激活。默认档案为 text 输入 0.4/千、输出 1/千、每步最低 2，image 2/张，video 32/秒。更高成本模型可以提高自己的 usagePriceProfile，但历史任务继续使用冻结快照。

- [ ] **Step 4: 更新管理员页面**

图片显示元/张，视频显示元/秒，文本显示输入/输出元/M Token；实时预览最优惠套餐毛利。前端预览不是安全门禁，服务端仍必须拒绝。

- [ ] **Step 5: 验证并分仓提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx src/core/models/modelPricing.test.ts
cd ../Toonflow-web
npm run type-check
~~~

Expected: exit 0，0 type errors。后端精确暂存 modelCatalogTypes.ts、modelCatalog.ts、modelPricing.ts、modelPricing.test.ts 和三个 admin/modelCatalog 路由，提交 feat: enforce model margin floor；前端仓库只暂存 modelCatalog.vue，单独提交 feat: show model margin validation。

---

### Task 4: 图片和视频按成功单位结算

**Files:**
- Modify: src/core/billing/imageGenerationBilling.ts
- Modify: src/core/billing/imageGenerationBilling.test.ts
- Modify: src/core/billing/imageGenerationRecovery.ts
- Modify: src/core/billing/imageGenerationRecovery.test.ts
- Modify: src/core/billing/videoGenerationBilling.ts
- Modify: src/core/billing/videoGenerationBilling.test.ts
- Modify: src/core/billing/videoGenerationRecovery.ts
- Modify: src/core/billing/videoGenerationRecovery.test.ts
- Modify: src/routes/assetsGenerate/generateAssets.ts
- Modify: src/routes/production/assets/batchGenerateAssetsImage.ts
- Modify: src/routes/production/storyboard/batchGenerateImage.ts
- Modify: src/routes/production/workbench/generateVideo.ts
- Modify: src/routes/production/workbench/batchGenerateVideo.ts
- Modify: src/routes/production/imageGenerationBillingRoutes.test.ts
- Modify: src/routes/production/workbench/videoGenerationBillingRoutes.test.ts

- [ ] **Step 1: 写失败测试**

图片 1 张最终 2；视频请求 8 秒预扣 256、实际交付 6 秒结算 192 并退 64；供应商成功但 OSS/数据库写入失败时全退；重复恢复不重复退。

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/imageGenerationBilling.test.ts src/core/billing/videoGenerationBilling.test.ts

Expected: FAIL，旧 wrapper 不支持实际单位 settle。

- [ ] **Step 3: 替换 wrapper 合同**

runImageGenerationWithBilling 接收 reservedImageCount 和冻结的 usagePriceProfile，回调返回 { value, deliveredImageCount }；视频对应 reservedDurationSec 和 deliveredDurationSec。wrapper 内依次 reserve、生成并持久化、settle；任何异常 refund。

- [ ] **Step 4: 调整路由和恢复**

五个路由把供应商返回、OSS 写入和数据库可读取结果写入放进成功回调。批量每项独立稳定 operation ID。恢复模块查询 reserved operation，不再从负数流水反推退款。

- [ ] **Step 5: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/imageGenerationBilling.test.ts src/core/billing/videoGenerationBilling.test.ts src/core/billing/imageGenerationRecovery.test.ts src/core/billing/videoGenerationRecovery.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx --test src/routes/production/imageGenerationBillingRoutes.test.ts src/routes/production/workbench/videoGenerationBillingRoutes.test.ts
yarn lint
~~~

Expected: 全部通过，0 type errors。

~~~bash
git add -- src/core/billing/imageGenerationBilling.ts src/core/billing/imageGenerationBilling.test.ts src/core/billing/imageGenerationRecovery.ts src/core/billing/imageGenerationRecovery.test.ts src/core/billing/videoGenerationBilling.ts src/core/billing/videoGenerationBilling.test.ts src/core/billing/videoGenerationRecovery.ts src/core/billing/videoGenerationRecovery.test.ts src/routes/assetsGenerate/generateAssets.ts src/routes/production/assets/batchGenerateAssetsImage.ts src/routes/production/storyboard/batchGenerateImage.ts src/routes/production/workbench/generateVideo.ts src/routes/production/workbench/batchGenerateVideo.ts src/routes/production/imageGenerationBillingRoutes.test.ts src/routes/production/workbench/videoGenerationBillingRoutes.test.ts
git commit -m "feat: settle media credits by delivered usage"
~~~

---

### Task 5: AI SDK 边界的 LLM Token 结算

**Files:**
- Create: src/core/billing/billableText.ts
- Create: src/core/billing/billableText.test.ts
- Modify: src/utils/ai.ts

- [ ] **Step 1: 写多步、流式、失败测试**

两步 usage [{1000,1000},{1000,1000}] 收两次最低共 4，不是总调用最低 2；usage 缺失拒绝结算；同 operation 重试不重复预扣；流式 onError 全退，onFinish 只结算一次。

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/billableText.test.ts

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现合同**

~~~ts
export type TextBillingContext = {
  billingOperationId: string;
  description: string;
  catalogId?: string;
  maxOutputTokens: number;
};

export function normalizeLlmSteps(steps: Array<{ usage?: LanguageModelUsage }>) {
  return steps.map(({ usage }) => {
    const inputTokens = usage?.inputTokens;
    const outputTokens = usage?.outputTokens;
    if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) {
      throw new Error("模型未返回可信 Token usage");
    }
    return { inputTokens: Number(inputTokens), outputTokens: Number(outputTokens) };
  });
}
~~~

预授权以剥离函数后的请求 UTF-8 字节数作为输入 Token 安全上界，加 maxOutputTokens * 最大步骤数。无明确上界的正式调用直接拒绝。

- [ ] **Step 4: 修改 AiText**

invoke 和 stream 增加必填 TextBillingContext。先用现有 resolveModelSource 冻结 source/owner/model，再从 catalog 冻结 usagePriceProfile 并预授权；BYOK 使用基准标准价后应用 25%。非流式读取 result.steps；流式包装终态并读取最终 steps/usage。平台模型缺可信 usage 时全额退款、自动转 maintenance 并告警。仅 requireAdmin 后的供应商诊断允许 billingMode: admin_diagnostic，且写审计日志。

- [ ] **Step 5: 验证核心通过、调用点红灯并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/billableText.test.ts
yarn lint
~~~

Expected: billableText PASS；lint 因未迁移业务调用缺第二参数而 FAIL，证明漏费被类型系统拦住。

~~~bash
git add src/core/billing/billableText.ts src/core/billing/billableText.test.ts src/utils/ai.ts
git commit -m "feat: bill llm calls from actual token usage"
~~~

---

### Task 6: 迁移全部文本调用点

**Files:**
- Modify: src/routes/artStyle/extractStylePrompt.ts
- Modify: src/routes/assetsGenerate/batchPolishAssetsPrompt.ts
- Modify: src/routes/assetsGenerate/polishAssetsPrompt.ts
- Modify: src/routes/cornerScape/batchBindAudio.ts
- Modify: src/routes/production/assets/batchGenerateAssetsImage.ts
- Modify: src/routes/production/workbench/batchGeneratePrompt.ts
- Modify: src/routes/production/workbench/generateVideoPrompt.ts
- Modify: src/routes/script/extractAssets.ts
- Modify: src/routes/script/getAiRegex.ts
- Modify: src/routes/novel/generateFromIdea.ts
- Modify: src/core/novelGeneration/runtime.ts
- Modify: src/utils/cleanNovel.ts
- Modify: src/core/billing/novelEvent.ts
- Modify: src/utils/agent/memory.ts
- Modify: src/agents/scriptAgent/index.ts
- Modify: src/agents/productionAgent/index.ts
- Modify: src/routes/setting/vendorConfig/modelTest.ts
- Modify: src/routes/setting/vendorConfig/modelTest/textTest.ts
- Create: src/core/billing/textCallsiteContract.test.ts

- [ ] **Step 1: 写静态合同测试**

扫描 src 中 Ai.Text().invoke/stream。除两个管理员诊断路由外，每处必须包含 billingOperationId、description；novelEvent.ts 不得再包含 EVENT_ANALYSIS_BASE_COST 或固定 30 积分消费。

- [ ] **Step 2: 验证红灯并核对漏点**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/textCallsiteContract.test.ts

Expected: FAIL 并列出漏点；与 rg -n '\\.invoke\\(|\\.stream\\(' src 人工结果一致。

- [ ] **Step 3: 迁移普通和批量路由**

请求 schema 接受可选 UUID，缺失时服务端生成并返回。单项键 feature:requestId，批量键 feature:requestId:itemId。HTTP 重放沿用 requestId，内部重试不得重建。

- [ ] **Step 4: 迁移小说和 Agent**

事件分析键 novel-event:runId:chapterId；cleanNovel 返回实际 usage，settleNovelEvent 只负责持久化，不再固定扣费。长篇键使用 jobId/batchIndex。脚本 Agent 使用 messageId:agentKey:stepIndex，制作 Agent 使用 jobId:itemId:agentKey:stepIndex，页面断开不等于失败退款。

- [ ] **Step 5: 管理员诊断显式豁免**

两个 modelTest 路由必须 requireAdmin，并传 admin_diagnostic；记录 admin userId、vendor、model、时间和结果。普通用户路径没有无计费重载。

- [ ] **Step 6: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/textCallsiteContract.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/novelEvent.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx --test src/agents/scriptAgent/streamCompletion.test.ts src/agents/productionAgent/streamErrorHandling.test.ts
yarn lint
~~~

Expected: 全部通过，rg 不再发现未计费普通文本调用。

~~~bash
git add -- src/routes/artStyle/extractStylePrompt.ts src/routes/assetsGenerate/batchPolishAssetsPrompt.ts src/routes/assetsGenerate/polishAssetsPrompt.ts src/routes/cornerScape/batchBindAudio.ts src/routes/production/assets/batchGenerateAssetsImage.ts src/routes/production/workbench/batchGeneratePrompt.ts src/routes/production/workbench/generateVideoPrompt.ts src/routes/script/extractAssets.ts src/routes/script/getAiRegex.ts src/routes/novel/generateFromIdea.ts src/routes/setting/vendorConfig/modelTest.ts src/routes/setting/vendorConfig/modelTest/textTest.ts src/core/novelGeneration/runtime.ts src/core/billing/novelEvent.ts src/core/billing/textCallsiteContract.test.ts src/utils/cleanNovel.ts src/utils/agent/memory.ts src/agents/scriptAgent/index.ts src/agents/productionAgent/index.ts
git commit -m "feat: settle all text generation by token usage"
~~~

---

### Task 7: 套餐迁移和支付订单 schema

**Files:**
- Modify: src/core/billing/commercialBillingSchema.ts
- Create: src/core/billing/paymentTypes.ts
- Create: src/core/billing/paymentSchema.test.ts
- Modify: src/lib/initDB.ts、src/lib/fixDB.ts、src/types/database.d.ts

- [ ] **Step 1: 写 schema 和老余额测试**

迁移前后每个用户 balance/totalEarned/totalSpent 不变；套餐为 (990,100,0)、(4990,500,20)、(12900,1300,100)；支付唯一索引存在。

- [ ] **Step 2: 验证红灯**

Run in MySQL app container: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentSchema.test.ts

Expected: FAIL，o_payment_order 不存在。

- [ ] **Step 3: 建支付表**

字段严格采用 spec：id、唯一 orderNo、userId/clientRequestId 联合唯一、channel、tradeType、status、完整套餐快照、唯一可空 wechatTransactionId、prepayId/codeUrl/h5Url、通知摘要、exceptionReason、expiresAt/paidAt/creditedAt/closedAt/createdAt/updatedAt。金额用 integer 分，积分 decimal(14,2)。

- [ ] **Step 4: 更新当前套餐**

只 upsert o_credits_package 三行，绝不修改 o_credits 或历史流水。订单创建后永远使用快照。

- [ ] **Step 5: 验证并提交**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentSchema.test.ts

Expected: PASS，余额差异数 0。

~~~bash
git add src/core/billing/commercialBillingSchema.ts src/core/billing/paymentTypes.ts src/core/billing/paymentSchema.test.ts src/lib/initDB.ts src/lib/fixDB.ts src/types/database.d.ts
git commit -m "feat: add recharge orders and commercial packages"
~~~

---

### Task 8: 微信 API v3 网关和配置

**Files:**
- Modify: package.json、yarn.lock
- Create: src/core/billing/paymentConfig.ts
- Create: src/core/billing/wechatPayGateway.ts
- Create: src/core/billing/wechatPayGateway.test.ts
- Modify: /Users/zhangzg/Toonflow/.env.deploy.example
- Modify: /Users/zhangzg/Toonflow/docker-compose.yml

- [ ] **Step 1: 安装和审计**

Run:

~~~bash
yarn add --exact wechatpay-axios-plugin@0.9.6
yarn audit --groups dependencies
npx license-checker --production
~~~

Expected: 精确版本 0.9.6；审计或许可证出现阻断项则停止并记录，不得忽略。

- [ ] **Step 2: 写配置和网关失败测试**

WECHAT_PAY_ENABLED=0 不读取私钥；启用后缺任一配置立即失败；Native/H5 只接受服务端金额；验签失败不解密。

- [ ] **Step 3: 实现配置**

变量：WECHAT_PAY_ENABLED、MCH_ID、APP_ID、API_V3_KEY、MERCHANT_SERIAL、PRIVATE_KEY_PATH、PLATFORM_KEY_ID、PLATFORM_KEY_PATH、NOTIFY_URL、H5_DOMAIN，均使用 WECHAT_PAY_ 前缀。日志只输出 configured true/false。

- [ ] **Step 4: 实现唯一网关接口**

~~~ts
export interface WechatPayGateway {
  createNative(input: CreatePayInput): Promise<{ codeUrl: string }>;
  createH5(input: CreatePayInput & { payerClientIp: string }): Promise<{ h5Url: string }>;
  createJsapi(input: CreatePayInput & { openid: string }): Promise<{ prepayId: string }>;
  queryByOrderNo(orderNo: string): Promise<WechatTrade>;
  close(orderNo: string): Promise<void>;
  downloadTradeBill(date: string): Promise<WechatTradeBillRow[]>;
  verifyAndDecryptNotification(rawBody: Buffer, headers: WechatNotifyHeaders): Promise<WechatTradeNotification>;
}
~~~

wechatpay-axios-plugin 对象只能在适配层出现，上层使用 fake interface 测试。通知验签同时校验 Wechatpay-Timestamp 与当前时间相差不超过 5 分钟，超出窗口即拒绝并且不解密。当前账号 schema 没有可信 OpenID 绑定，订单服务收到 JSAPI 时返回 WECHAT_OPENID_NOT_LINKED；该分支有测试，但本期不新增身份绑定。

- [ ] **Step 5: 验证并分边界提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/wechatPayGateway.test.ts
yarn lint
~~~

Expected: PASS，0 type errors，日志无密钥。

应用仓只暂存 package.json、yarn.lock、paymentConfig.ts、wechatPayGateway.ts 和测试，提交 feat: add WeChat Pay v3 gateway。/Users/zhangzg/Toonflow 当前不是 Git 仓库，docker-compose.yml 和 .env.deploy.example 只做精确内容校验并记录 diff，不伪造提交状态。

---

### Task 9: 订单服务和一次性到账

**Files:**
- Create: src/core/billing/paymentOrderService.ts
- Create: src/core/billing/rechargeCreditService.ts
- Create: src/core/billing/paymentService.test.ts

- [ ] **Step 1: 写快照、篡改和并发测试**

创建后修改套餐，到账仍按快照；通知少 1 分进入 exception 且余额不变；同通知并发 20 次只有一条 recharge 和至多一条 bonus；主动查单与通知并发仍一次到账。

- [ ] **Step 2: 验证红灯**

Run in app container: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentService.test.ts

Expected: FAIL，services 不存在。

- [ ] **Step 3: 实现订单服务**

createRechargeOrder 只接收 userId/packageId/tradeType/clientRequestId/clientIp。服务端读套餐并生成不含隐私的订单号；联合唯一冲突返回原订单。查询和关单强制 userId 所有权。

- [ ] **Step 4: 实现到账事务**

锁订单和账户，校验微信单号/金额后插入基础 recharge 和可选 bonus，更新一次余额和 totalEarned，最后写 credited。两条流水 relatedId 均为 wechat:orderNo，依赖现有 (userId,relatedId,type) 唯一键。

- [ ] **Step 5: 实现统一 trade 入口**

通知、主动查单、人工补单都调用 applyWechatTrade，校验 mchid/appid/out_trade_no/currency/total/trade_state；任何不一致进入 exception，不到账。

- [ ] **Step 6: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentService.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/transactions.test.ts
yarn lint
~~~

Expected: 全部通过，20 并发一次到账。

~~~bash
git add src/core/billing/paymentOrderService.ts src/core/billing/rechargeCreditService.ts src/core/billing/paymentService.test.ts
git commit -m "feat: credit verified WeChat orders once"
~~~

---

### Task 10: HTTP 订单和原始微信通知

**Files:**
- Modify: src/app.ts、src/router.ts
- Replace: src/routes/billing/recharge.ts
- Create: src/core/billing/paymentRateLimit.ts
- Create: src/core/billing/paymentRateLimit.test.ts
- Create: src/routes/billing/paymentRoutes.test.ts

- [ ] **Step 1: 写认证和 raw body 测试**

合法通知无 JWT 可到 handler；创建/查询无 JWT 返回 401；用户 A 查 B 返回 404；客户端提交 amountFen/credits 被拒绝；金额不符不到账；过期 5 分钟的签名时间戳被拒绝；同一用户或 IP 超过每分钟 10 次创建订单返回 429。

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/routes/billing/paymentRoutes.test.ts

Expected: FAIL，当前通知被认证拦截或 rawBody 缺失。

- [ ] **Step 3: 保留精确路径 raw body**

~~~ts
app.use(express.json({
  limit: "100mb",
  verify(req, _res, buffer) {
    if (req.originalUrl === "/api/billing/recharge/notify/wechat") {
      (req as RawBodyRequest).rawBody = Buffer.from(buffer);
    }
  },
}));
~~~

认证白名单只增加这个精确路径，禁止前缀放行。

- [ ] **Step 4: 实现并注册路由**

最终路径：

~~~text
POST /api/billing/recharge/orders
GET  /api/billing/recharge/orders/:orderNo
POST /api/billing/recharge/orders/:orderNo/close
POST /api/billing/recharge/notify/wechat
~~~

recharge.ts 在现有 /api/billing/recharge 挂载点内实现四个子路由。通知要求四个 Wechatpay 签名头和 raw body；事务提交后才回 200，临时失败返回非 2xx。创建订单先用 Redis 的 INCR/EXPIRE 按 userId 和可信客户端 IP 分别限制每分钟 10 次；Redis 故障时拒绝新建订单但不影响通知到账。运行现有 buildRoute 生成流程后复查路由仍在。

- [ ] **Step 5: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/routes/billing/paymentRoutes.test.ts src/core/billing/paymentRateLimit.test.ts src/core/billing/paymentService.test.ts
yarn lint
yarn build
~~~

Expected: 全部 exit 0。

~~~bash
git add src/app.ts src/router.ts src/routes/billing/recharge.ts src/routes/billing/paymentRoutes.test.ts src/core/billing/paymentRateLimit.ts src/core/billing/paymentRateLimit.test.ts
git commit -m "feat: expose verified recharge payment routes"
~~~

---

### Task 11: 查单补偿、关单和监控

**Files:**
- Create: src/core/billing/paymentReconciler.ts
- Create: src/core/billing/paymentReconciler.test.ts
- Create: src/core/billing/paymentStatementReconciler.ts
- Create: src/core/billing/paymentStatementReconciler.test.ts
- Create: src/core/billing/marginMonitor.ts
- Create: src/core/billing/marginMonitor.test.ts
- Modify: src/worker.ts
- Modify: src/core/operations/dashboard.ts
- Modify: src/core/operations/dashboard.test.ts
- Modify: src/routes/operations/dashboard.ts

- [ ] **Step 1: 写 60 秒查单和 15 分钟关单测试**

SUCCESS 进入统一到账；NOTPAY 未过期保持 paying；过期先查单再 close；exception 只告警不改余额；两个 reconciler 并发仍一次到账。

- [ ] **Step 2: 验证红灯**

Run: DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentReconciler.test.ts

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现有界扫描**

每分钟最多 100 个 paying，按 createdAt 升序。创建超过 60 秒才查；到 expiresAt 先确认未支付再关。单笔失败记录脱敏 orderNo/errorCode 后继续。

- [ ] **Step 4: 挂 Worker 生命周期**

仅 WECHAT_PAY_ENABLED=1 启动，启动立即跑一次，SIGTERM/SIGINT 清 timer。指标：查单、补单到账、关单、异常和耗时。

- [ ] **Step 5: 实现每日三方对账**

每天北京时间 03:20 下载前一日微信交易账单，按 out_trade_no 对比 o_payment_order 的 amountFen/status/wechatTransactionId，再核对同一 orderNo 的 recharge/bonus 流水合计等于 totalCredits。差异写结构化告警并在运营仪表盘显示数量；禁止自动猜测修改余额。测试覆盖微信有本地无、本地有微信无、金额不符、已支付未到账和完全一致五类结果。

- [ ] **Step 6: 实现实际毛利监控和自动停用**

每分钟读取新增 settled 计费操作的 providerCost 与 finalCredits 快照，使用实际微信结算费率；免费赠送、历史余额、BYOK 分组统计。某 catalogId 连续 3 笔实际毛利低于 85% 时，事务更新模型为 maintenance/disabled 并发出告警；已启动任务按冻结价格完成或退款。测试覆盖单次异常不下架、连续 3 次下架、BYOK 不触发和恢复上架仍需管理员重新校验。

- [ ] **Step 7: 验证并提交**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/paymentReconciler.test.ts src/core/billing/paymentStatementReconciler.test.ts src/core/billing/marginMonitor.test.ts src/core/operations/dashboard.test.ts
yarn lint
yarn build
~~~

Expected: exit 0，禁用支付不创建 timer。

~~~bash
git add -- src/core/billing/paymentReconciler.ts src/core/billing/paymentReconciler.test.ts src/core/billing/paymentStatementReconciler.ts src/core/billing/paymentStatementReconciler.test.ts src/core/billing/marginMonitor.ts src/core/billing/marginMonitor.test.ts src/core/operations/dashboard.ts src/core/operations/dashboard.test.ts src/routes/operations/dashboard.ts src/worker.ts
git commit -m "feat: reconcile pending WeChat payments"
~~~

---

### Task 12: 充值中心和全局真实价格展示

**Files:**
- Modify: Toonflow-web/package.json、package-lock.json
- Create: Toonflow-web/src/utils/rechargeOrder.ts、rechargeOrder.test.ts
- Modify: Toonflow-web/src/utils/billingCosts.ts
- Modify: Toonflow-web/src/components/setting/components/billingConfig.vue
- Modify: Toonflow-web/src/locales/language/*.json
- Modify: Toonflow-web/src/components/setting/components/vendorTest/ImageModelTest.vue
- Modify: Toonflow-web/src/components/setting/components/vendorTest/TextModelTest.vue
- Modify: Toonflow-web/src/components/setting/components/vendorTest/VideoModelTest.vue
- Modify: Toonflow-web/src/views/assets/components/generateImage.vue
- Modify: Toonflow-web/src/views/assets/index.vue
- Modify: Toonflow-web/src/views/cornerScape/index.vue
- Modify: Toonflow-web/src/views/novel/components/event.vue
- Modify: Toonflow-web/src/views/novel/components/generateNovelFromIdea.vue
- Modify: Toonflow-web/src/views/novel/index.vue
- Modify: Toonflow-web/src/views/production/components/editImage/generatedNode.vue
- Modify: Toonflow-web/src/views/production/components/rightChatBox/index.vue
- Modify: Toonflow-web/src/views/production/components/workbench/generate/components/track.vue
- Modify: Toonflow-web/src/views/production/components/workbench/generate/components/video.vue
- Modify: Toonflow-web/src/views/production/components/workbench/generate/index.vue
- Modify: Toonflow-web/src/views/production/node/storyboard.vue
- Modify: Toonflow-web/src/views/script/components/batchAddScript.vue
- Modify: Toonflow-web/src/views/script/index.vue
- Modify: Toonflow-web/src/views/scriptAgent/index.vue

- [ ] **Step 1: 安装二维码并写轮询失败测试**

Run:

~~~bash
cd ../Toonflow-web
npm install --save-exact qrcode@1.5.4
npm install --save-dev --save-exact @types/qrcode@1.5.6
~~~

测试 paying 每 2 秒轮询，credited/closed/exception 停止，卸载停止，刷新从 sessionStorage 恢复，重复点击复用 clientRequestId。

- [ ] **Step 2: 验证红灯**

Run: npx tsx --test src/utils/rechargeOrder.test.ts

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现状态工具**

~~~ts
export type RechargeOrderStatus =
  | "created" | "paying" | "paid" | "credited" | "closed" | "exception";
export const RECHARGE_POLL_INTERVAL_MS = 2000;
export const isTerminal = (status: RechargeOrderStatus) =>
  ["credited", "closed", "exception"].includes(status);
~~~

sessionStorage 只存 orderNo/clientRequestId/expiresAt，不存支付 URL、token 或 OpenID。

- [ ] **Step 4: 实现 Native/H5 UI**

桌面用 QRCode.toDataURL 渲染 codeUrl；普通移动端只跳服务端 h5Url；微信内浏览器收到 WECHAT_OPENID_NOT_LINKED 时显示“请在系统浏览器打开”，不尝试伪造 JSAPI 参数。到账后重新拉余额、收入和流水，禁止前端加法。套餐显示 100、500+20、1300+100，删除未开放文案。

- [ ] **Step 5: 修正全局价格**

图片 2/张、视频 32/秒、LLM 输入 0.4/千 Token、输出 1/千 Token、每步最低 2。事件分析 30、Agent 50、视频 100/条不再显示为最终固定扣费；统一 BYOK 25%。

- [ ] **Step 6: 验证类型、构建和浏览器**

Run:

~~~bash
npx tsx --test src/utils/rechargeOrder.test.ts
npm run i18n:check
npm run type-check
npm run build-only
~~~

Expected: 全部 exit 0。Playwright 在 1440x900 和 390x844 检查二维码、H5 按钮、刷新恢复、到账刷新，无重叠和 console error。

- [ ] **Step 7: 精确提交前端**

~~~bash
git add -- package.json package-lock.json src/utils/rechargeOrder.ts src/utils/rechargeOrder.test.ts src/utils/billingCosts.ts src/components/setting/components/billingConfig.vue src/components/setting/components/vendorTest/ImageModelTest.vue src/components/setting/components/vendorTest/TextModelTest.vue src/components/setting/components/vendorTest/VideoModelTest.vue src/locales/language/zh-CN.json src/locales/language/zh-TW.json src/locales/language/en.json src/locales/language/th_TH.json src/locales/language/vi-VN.json src/locales/language/ja_JP.json src/locales/language/ru_RU.json src/views/assets/components/generateImage.vue src/views/assets/index.vue src/views/cornerScape/index.vue src/views/novel/components/event.vue src/views/novel/components/generateNovelFromIdea.vue src/views/novel/index.vue src/views/production/components/editImage/generatedNode.vue src/views/production/components/rightChatBox/index.vue src/views/production/components/workbench/generate/components/track.vue src/views/production/components/workbench/generate/components/video.vue src/views/production/components/workbench/generate/index.vue src/views/production/node/storyboard.vue src/views/script/components/batchAddScript.vue src/views/script/index.vue src/views/scriptAgent/index.vue
git diff --cached --name-only
git commit -m "feat: add WeChat credit recharge experience"
~~~

暂存列表不得包含用户原有无关改动。

---

### Task 13: 全链路验证与生产发布

**Files:**
- Create: docs/operations/wechat-pay-runbook.md
- Modify: 仅验证发现的本功能缺陷文件

- [ ] **Step 1: 写运行手册**

包含密钥挂载/轮换、通知 URL、H5 域名、启停、查单、补单、关单、对账、异常处理、入口回滚但继续处理已付款订单，以及禁止 docker compose down -v。

- [ ] **Step 2: 后端全量验证**

Run:

~~~bash
DB_SKIP_AUTO_INIT=1 npx tsx --test src/core/billing/usagePricing.test.ts src/core/billing/usageSettlement.test.ts src/core/billing/billableText.test.ts src/core/billing/wechatPayGateway.test.ts src/core/billing/paymentService.test.ts src/core/billing/paymentRateLimit.test.ts src/core/billing/paymentReconciler.test.ts src/core/billing/paymentStatementReconciler.test.ts src/core/billing/marginMonitor.test.ts src/routes/billing/paymentRoutes.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/credits.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/credits.once.test.ts
DB_SKIP_AUTO_INIT=1 npx tsx src/core/billing/novelEvent.test.ts
yarn lint
yarn build
~~~

Expected: 全部通过，0 failures，0 type errors。

- [ ] **Step 3: 前端全量验证**

Run:

~~~bash
cd ../Toonflow-web
npx tsx --test src/utils/rechargeOrder.test.ts
npm run i18n:check
npm run type-check
npm run build-only
~~~

Expected: 全部 exit 0。

- [ ] **Step 4: 生产前门禁**

确认真实商户配置齐全。检查实时 Compose、容器和卷，记录 o_credits 行数/余额总和/totalEarned 总和并做 MySQL 压缩备份；不得复用旧拓扑快照。

- [ ] **Step 5: 部署但关闭公开入口**

构建 app/worker/web，仅重建应用服务，不停止或删除 MySQL/Redis 卷。执行 schema 后逐用户余额差异为 0，套餐正确，健康和认证 billing/balance 返回 200。

- [ ] **Step 6: 真实支付和模型验收**

管理员灰度完成 Native、H5 各一笔 9.9 元体验包：核对微信金额、本地 credited、recharge/bonus 流水、余额增量和重复通知。再真实生成图片、视频、LLM，核对供应商 usage、最终流水、priceSnapshot；BYOK 精确 25%；可控失败只退一次。fake gateway 不能作为生产证据。

- [ ] **Step 7: 对账开放**

微信账单、本地订单、积分流水一致，保守毛利不低于 85%，至少观察一个补单周期，无异常和密钥日志后全量开放。

- [ ] **Step 8: 提交运行手册**

~~~bash
git add docs/operations/wechat-pay-runbook.md
git commit -m "docs: add WeChat Pay operations runbook"
~~~

发布证据记录时间、版本、脱敏订单号、余额前后和流水数量；不得记录密钥、完整微信单号或隐私。

---

## 完成门槛

- 静态合同证明没有漏接的普通 LLM 调用。
- 图片 2/张、视频 32/秒、LLM 输入 0.4/千、输出 1/千、每步最低 2；BYOK 25%。
- 通知、主动查单、人工补单和并发重试只到账一次。
- 老余额逐用户差异为 0，积分永久有效。
- 低于 85% 毛利的模型无法服务端上架或接受新平台调用。
- 后端测试/类型/构建和前端测试/i18n/类型/构建全部通过。
- Native、H5、平台模型和 BYOK 都有真实生产证据。
- 回滚不丢已付款订单，MySQL/Redis 持久卷从未删除。
