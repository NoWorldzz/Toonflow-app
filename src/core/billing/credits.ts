/** Credits 计费核心
 * Halo Drama Billing System
 * 
 *  Credits 余额系统，支持充值、消费、退款
 * 
 * 表结构:
 * - o_credits: 用户 Credits 余额
 * - o_credits_transaction: 交易记录
 * - o_credits_package: 充值套餐
 * - o_subscription: 订阅信息
 */

import db from "@/utils/db";
import { v4 as uuid } from "uuid";

/** 用户 Credits 余额 */
export interface CreditsBalance {
  userId: number;
  balance: number;        // 当前余额
  totalEarned: number;    // 累计获得
  totalSpent: number;     // 累计消费
  updatedAt: number;      // 更新时间
}

/** 交易类型 */
export type TransactionType = "recharge" | "spend" | "refund" | "bonus" | "expire";

/** 交易记录 */
export interface CreditsTransaction {
  id: string;             // UUID
  userId: number;         // 用户ID
  type: TransactionType;  // 交易类型
  amount: number;         // 金额 (正数)
  balance: number;        // 交易后余额
  description: string;    // 描述
  relatedId?: string;     // 关联ID (如订单ID)
  createdAt: number;      // 创建时间
}

/** 充值套餐 */
export interface CreditsPackage {
  id: number;
  name: string;           // 套餐名称
  credits: number;        // Credits 数量
  price: number;          // 价格 (分)
  bonusCredits: number;   // 赠送 Credits
  validDays: number;      // 有效天数 (0=永久)
  isDefault: boolean;     // 是否默认套餐
}

/** 订阅类型 */
export type SubscriptionTier = "free" | "pro" | "enterprise";
export type SubscriptionPeriod = "monthly" | "yearly";

export interface Subscription {
  userId: number;
  tier: SubscriptionTier;
  period: SubscriptionPeriod;
  startDate: number;
  endDate: number;
  autoRenew: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * 获取用户 Credits 余额
 */
export async function getBalance(userId: number): Promise<CreditsBalance> {
  const row = await db("o_credits").where("userId", userId).first();
  
  if (!row) {
    // 创建初始余额
    const initial: CreditsBalance = {
      userId,
      balance: 0,
      totalEarned: 0,
      totalSpent: 0,
      updatedAt: Date.now(),
    };
    await db("o_credits").insert(initial);
    return initial;
  }
  
  return row;
}

/**
 * 添加 Credits (充值/赠送)
 */
export async function addCredits(
  userId: number,
  amount: number,
  type: "recharge" | "bonus",
  description: string,
  relatedId?: string
): Promise<CreditsBalance> {
  const balance = await getBalance(userId);
  const newBalance = balance.balance + amount;
  
  // 更新余额
  await db("o_credits")
    .where("userId", userId)
    .update({
      balance: newBalance,
      totalEarned: balance.totalEarned + amount,
      updatedAt: Date.now(),
    });
  
  // 记录交易
  const transaction: CreditsTransaction = {
    id: uuid(),
    userId,
    type,
    amount,
    balance: newBalance,
    description,
    relatedId,
    createdAt: Date.now(),
  };
  await db("o_credits_transaction").insert(transaction);
  
  return { ...balance, balance: newBalance, totalEarned: balance.totalEarned + amount };
}

/**
 * 消费 Credits (生成任务前扣费)
 */
export async function spendCredits(
  userId: number,
  amount: number,
  description: string,
  relatedId?: string
): Promise<{ success: boolean; balance: number; transaction?: CreditsTransaction }> {
  const balance = await getBalance(userId);
  
  if (balance.balance < amount) {
    return { success: false, balance: balance.balance };
  }
  
  const newBalance = balance.balance - amount;
  
  // 更新余额
  await db("o_credits")
    .where("userId", userId)
    .update({
      balance: newBalance,
      totalSpent: balance.totalSpent + amount,
      updatedAt: Date.now(),
    });
  
  // 记录交易
  const transaction: CreditsTransaction = {
    id: uuid(),
    userId,
    type: "spend",
    amount: -amount,  // 消费为负数
    balance: newBalance,
    description,
    relatedId,
    createdAt: Date.now(),
  };
  await db("o_credits_transaction").insert(transaction);
  
  return { success: true, balance: newBalance, transaction };
}

/**
 * 退款
 */
export async function refundCredits(
  userId: number,
  amount: number,
  description: string,
  relatedId?: string
): Promise<CreditsBalance> {
  return addCredits(userId, amount, "bonus", description, relatedId);
}

/**
 * 获取交易记录
 */
export async function getTransactions(
  userId: number,
  options?: { type?: TransactionType; limit?: number; offset?: number }
): Promise<CreditsTransaction[]> {
  let query = db("o_credits_transaction").where("userId", userId);
  
  if (options?.type) {
    query = query.where("type", options.type);
  }
  
  query = query.orderBy("createdAt", "desc");
  
  if (options?.limit) {
    query = query.limit(options.limit);
  }
  if (options?.offset) {
    query = query.offset(options.offset);
  }
  
  return query;
}

/**
 * 获取充值套餐列表
 */
export async function getPackages(): Promise<CreditsPackage[]> {
  return db("o_credits_package").orderBy("price", "asc");
}

/**
 * 检查订阅状态
 */
export async function getSubscription(userId: number): Promise<Subscription | null> {
  return db("o_subscription").where("userId", userId).first();
}

/**
 * 估算任务消耗
 * 根据模型类型和操作估算 Credits 消耗
 */
export function estimateCost(
  modelType: "text" | "image" | "video" | "tts",
  operation: string,
  params?: any
): number {
  // 基础费率 ( Credits)
  const baseRates: Record<string, number> = {
    text: { generate: 1, rewrite: 0.5, summarize: 0.3 },
    image: { generate: 2, edit: 3 },
    video: { generate: 10, edit: 15 },
    tts: { generate: 0.5 },
  };
  
  const typeRates = baseRates[modelType] || {};
  return typeRates[operation] || 1;
}

export default {
  getBalance,
  addCredits,
  spendCredits,
  refundCredits,
  getTransactions,
  getPackages,
  getSubscription,
  estimateCost,
};
