export interface ApiResponse {
  code: number;
  data: any;
  message: string;
}

// 成功回调
export function success<T>(data: T | null = null, message: string = "成功"): ApiResponse {
  return {
    code: 200,
    data,
    message,
  };
}

// 错误响应：message 用于前端展示，statusCode 对应 HTTP 状态码（默认 400）
// 返回体中的 code 字段始终为实际 HTTP 状态码，确保前端能正确提取 message
export function error(message: string = "操作失败", statusCode: number = 400): ApiResponse {
  return {
    code: statusCode,
    data: null,
    message,
  };
}
