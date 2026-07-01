/**
 * 数据库抽象层类型定义
 * Halo Drama Database Layer
 */

import type { DB } from "@/types/database";

// 表名类型
export type TableName = keyof DB & string;

// 基础 Repository 接口
export interface IRepository<T> {
  findById(id: number): Promise<T | null>;
  findAll(): Promise<T[]>;
  findWhere(where: Partial<T>): Promise<T[]>;
  create(data: Partial<T>): Promise<number>;
  update(id: number, data: Partial<T>): Promise<number>;
  delete(id: number): Promise<number>;
}

// 分页参数
export interface PaginationParams {
  page: number;
  pageSize: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

// 分页结果
export interface PagedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// 查询构建器接口
export interface IQueryBuilder<T> {
  select(...fields: string[]): IQueryBuilder<T>;
  where(conditions: Partial<T>): IQueryBuilder<T>;
  whereIn(field: string, values: any[]): IQueryBuilder<T>;
  whereNull(field: string): IQueryBuilder<T>;
  whereNotNull(field: string): IQueryBuilder<T>;
  orderBy(field: string, direction?: "asc" | "desc"): IQueryBuilder<T>;
  limit(count: number): IQueryBuilder<T>;
  offset(count: number): IQueryBuilder<T>;
  first(): Promise<T | null>;
  all(): Promise<T[]>;
  count(): Promise<number>;
}

// 事务接口
export interface ITransaction {
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

// 数据库连接配置
export interface DatabaseConfig {
  client: "better-sqlite3";
  connection: {
    filename: string;
  };
  useNullAsDefault: boolean;
}

// 迁移接口
export interface Migration {
  id: string;
  name: string;
  up(knex: any): Promise<void>;
  down(knex: any): Promise<void>;
}

export default {};
