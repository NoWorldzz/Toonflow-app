/** 订阅管理系统
 * Halo Drama Subscription System
 */

import db from "@/utils/db";

/** 订阅套餐定义 */
export const SUBSCRIPTION_TIERS = {
  free: { name: "免费版", credits: 50, concurrency: 2, storage: 1024, features: ["novel", "basic"] },
  pro: { name: "专业版", credits: 500, concurrency: 10, storage: 10240, features: ["novel", "image", "video"] },
  enterprise: { name: "企业版", credits: 20000, concurrency: 100, storage: 102400, features: ["novel", "image", "video", "api", "sso"] },
};

/** 价格 (分) */
export const SUBSCRIPTION_PRICES = {
  monthly: { free: 0, pro: 9900, enterprise: 49900 },
  yearly: { free: 0, pro: 99000, enterprise: 499000 },
};

/** 创建订阅 */
export async function createSubscription(userId, tier, period) {
  const now = Date.now();
  const duration = period === "yearly" ? 365 : 30;
  const endDate = now + duration * 24 * 60 * 60 * 1000;
  
  const existing = await db("o_subscription").where("userId", userId).first();
  if (existing && existing.endDate > now) {
    return { success: false, error: "已有有效订阅" };
  }
  
  if (existing) {
    await db("o_subscription").where("userId", userId).update({
      tier, period, startDate: now, endDate, updatedAt: now
    });
  } else {
    await db("o_subscription").insert({
      userId, tier, period, startDate: now, endDate, autoRenew: false, createdAt: now, updatedAt: now
    });
  }
  
  return { success: true };
}

/** 获取用户权限 */
export function getUserPermissions(tier) {
  const config = SUBSCRIPTION_TIERS[tier] || SUBSCRIPTION_TIERS.free;
  return {
    maxConcurrency: config.concurrency,
    storage: config.storage,
    features: config.features,
    canUseFeature: (feature) => config.features.includes(feature),
  };
}

export default { SUBSCRIPTION_TIERS, SUBSCRIPTION_PRICES, createSubscription, getUserPermissions };
