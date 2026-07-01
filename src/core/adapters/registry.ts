/**
 * AI 供应商适配器注册中心
 * Halo Drama AI Adapter Registry
 * 
 * 统一管理所有 AI 供应商的注册、加载和调用
 */

import { transform } from "sucrase";
import fs from "fs";
import path from "path";
import u from "@/utils";
import type { IVendorAdapter, VendorConfig, AnyModel, TextConfig, ImageConfig, VideoConfig, TTSConfig, TextModel, ImageModel, VideoModel, TTSModel } from "./types";

// 供应商缓存
const vendorCache = new Map<string, IVendorAdapter>();
const modelCache = new Map<string, AnyModel[]>();

/**
 * 获取供应商代码目录
 */
function getVendorDir(): string {
  return u.getPath("vendor");
}

/**
 * 获取供应商代码文件路径
 */
function getVendorPath(id: string): string {
  return path.join(getVendorDir(), `${id}.ts`);
}

/**
 * 读取并执行供应商代码
 */
async function loadVendor(id: string): Promise<IVendorAdapter> {
  // 检查缓存
  if (vendorCache.has(id)) {
    return vendorCache.get(id)!;
  }
  
  const vendorPath = getVendorPath(id);
  if (!fs.existsSync(vendorPath)) {
    throw new Error(`供应商文件不存在: ${id}`);
  }
  
  const code = fs.readFileSync(vendorPath, "utf-8");
  const jsCode = transform(code, { transforms: ["typescript"] }).code;
  
  // 使用 VM 执行供应商代码
  const vendorData = u.vm(jsCode);
  
  if (!vendorData || !vendorData.vendor) {
    throw new Error(`供应商加载失败: ${id}`);
  }
  
  const adapter: IVendorAdapter = {
    vendor: vendorData.vendor,
    textRequest: vendorData.textRequest,
    imageRequest: vendorData.imageRequest,
    videoRequest: vendorData.videoRequest,
    ttsRequest: vendorData.ttsRequest,
    checkForUpdates: vendorData.checkForUpdates,
    updateVendor: vendorData.updateVendor,
  };
  
  vendorCache.set(id, adapter);
  return adapter;
}

/**
 * 获取供应商配置
 */
export async function getVendor(id: string): Promise<VendorConfig> {
  const adapter = await loadVendor(id);
  return adapter.vendor;
}

/**
 * 获取供应商支持的模型列表
 */
export async function getModelList(id: string): Promise<AnyModel[]> {
  // 检查缓存
  if (modelCache.has(id)) {
    return modelCache.get(id)!;
  }
  
  const vendorConfig = await u.db("o_vendorConfig").where("id", id).first();
  const code = fs.readFileSync(getVendorPath(id), "utf-8");
  const jsCode = transform(code, { transforms: ["typescript"] }).code;
  const vendorData = u.vm(jsCode);
  
  if (!vendorData || !vendorData.vendor || !vendorData.vendor.models) {
    return [];
  }
  
  // 合并默认模型和数据库中配置的自定义模型
  const defaultModels = JSON.parse(JSON.stringify(vendorData.vendor.models));
  const customModels = JSON.parse(vendorConfig?.models ?? "[]");
  const combined = [...defaultModels, ...customModels];
  
  // 去重
  const map = new Map<string, AnyModel>();
  for (const m of combined) {
    map.set(m.modelName, m);
  }
  const models = [...map.values()];
  
  modelCache.set(id, models);
  return models;
}

/**
 * 执行文本生成
 */
export async function textRequest(config: TextConfig, model: TextModel): Promise<any> {
  const adapter = await loadVendor(model.name);
  return adapter.textRequest(config, model);
}

/**
 * 执行图片生成
 */
export async function imageRequest(config: ImageConfig, model: ImageModel): Promise<string> {
  const adapter = await loadVendor(model.name);
  return adapter.imageRequest(config, model);
}

/**
 * 执行视频生成
 */
export async function videoRequest(config: VideoConfig, model: VideoModel): Promise<string> {
  const adapter = await loadVendor(model.name);
  return adapter.videoRequest(config, model);
}

/**
 * 执行 TTS 语音合成
 */
export async function ttsRequest(config: TTSConfig, model: TTSModel): Promise<string> {
  const adapter = await loadVendor(model.name);
  return adapter.ttsRequest(config, model);
}

/**
 * 清除供应商缓存
 */
export function clearCache(id?: string): void {
  if (id) {
    vendorCache.delete(id);
    modelCache.delete(id);
  } else {
    vendorCache.clear();
    modelCache.clear();
  }
}

/**
 * 获取所有已注册的供应商 ID
 */
export async function getVendorList(): Promise<string[]> {
  const vendorDir = getVendorDir();
  if (!fs.existsSync(vendorDir)) {
    return [];
  }
  
  const files = fs.readdirSync(vendorDir);
  return files
    .filter(f => f.endsWith(".ts"))
    .map(f => f.replace(".ts", ""));
}

export default {
  getVendor,
  getModelList,
  textRequest,
  imageRequest,
  videoRequest,
  ttsRequest,
  clearCache,
  getVendorList,
};
