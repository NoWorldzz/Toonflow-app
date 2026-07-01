/**
 * AI 供应商适配器接口定义
 * Halo Drama AI Adapter System
 * 
 * 统一所有 AI 供应商的接口规范，便于扩展和维护
 */

// ============================================================
// 模型类型定义
// ============================================================

export type ModelType = "text" | "image" | "video" | "tts";

export interface TextModel {
  name: string;
  modelName: string;
  type: "text";
  think: boolean;
}

export interface ImageModel {
  name: string;
  modelName: string;
  type: "image";
  mode: ("text" | "singleImage" | "multiReference")[];
  associationSkills?: string;
}

export interface VideoModel {
  name: string;
  modelName: string;
  type: "video";
  mode: VideoMode[];
  associationSkills?: string;
  audio: "optional" | false | true;
  durationResolutionMap: { duration: number[]; resolution: string[] }[];
}

export interface TTSModel {
  name: string;
  modelName: string;
  type: "tts";
  voices: { title: string; voice: string }[];
}

export type AnyModel = TextModel | ImageModel | VideoModel | TTSModel;

// ============================================================
// 配置类型定义
// ============================================================

export interface ReferenceList {
  type: "image" | "audio" | "video";
  sourceType: "base64";
  base64: string;
}

export interface TextConfig {
  prompt: string;
  think?: boolean;
  thinkLevel?: 0 | 1 | 2 | 3;
}

export interface ImageConfig {
  prompt: string;
  referenceList?: { type: "image"; sourceType: "base64"; base64: string }[];
  size: "1K" | "2K" | "4K";
  aspectRatio: `${number}:${number}`;
}

export interface VideoConfig {
  duration: number;
  resolution: string;
  aspectRatio: "16:9" | "9:16";
  prompt: string;
  referenceList?: ReferenceList[];
  audio?: boolean;
  mode: VideoMode[];
}

export interface TTSConfig {
  text: string;
  voice: string;
  speechRate: number;
  pitchRate: number;
  volume: number;
  referenceList?: { type: "audio"; sourceType: "base64"; base64: string }[];
}

export type VideoMode =
  | "singleImage"
  | "startEndRequired"
  | "endFrameOptional"
  | "startFrameOptional"
  | "text"
  | (`videoReference:${number}` | `imageReference:${number}` | `audioReference:${number}`)[];

// ============================================================
// 供应商配置
// ============================================================

export interface VendorInput {
  key: string;
  label: string;
  type: "text" | "password" | "url";
  required: boolean;
  placeholder?: string;
  disabled?: boolean;
}

export interface VendorConfig {
  id: string;
  version: string;
  name: string;
  author: string;
  description?: string;
  icon?: string;
  inputs: VendorInput[];
  inputValues: Record<string, string>;
  models: AnyModel[];
}

// ============================================================
// 任务结果
// ============================================================

export interface TaskResult {
  completed: boolean;
  data?: string;
  error?: string;
}

export interface UpdateInfo {
  hasUpdate: boolean;
  latestVersion: string;
  notice: string;
}

// ============================================================
// 供应商适配器接口 (所有供应商必须实现)
// ============================================================

export interface IVendorAdapter {
  /** 供应商配置 */
  vendor: VendorConfig;
  
  /**
   * 文本生成请求
   * @param config - 文本配置
   * @param model - 文本模型
   * @returns 生成文本
   */
  textRequest(config: TextConfig, model: TextModel): Promise<any>;
  
  /**
   * 图片生成请求
   * @param config - 图片配置
   * @param model - 图片模型
   * @returns Base64 图片数据
   */
  imageRequest(config: ImageConfig, model: ImageModel): Promise<string>;
  
  /**
   * 视频生成请求
   * @param config - 视频配置
   * @param model - 视频模型
   * @returns Base64 视频数据
   */
  videoRequest(config: VideoConfig, model: VideoModel): Promise<string>;
  
  /**
   * TTS 语音合成请求
   * @param config - TTS 配置
   * @param model - TTS 模型
   * @returns Base64 音频数据
   */
  ttsRequest(config: TTSConfig, model: TTSModel): Promise<string>;
  
  /**
   * 检查供应商更新
   */
  checkForUpdates?(): Promise<UpdateInfo>;
  
  /**
   * 更新供应商
   */
  updateVendor?(): Promise<string>;
}

export default {};
