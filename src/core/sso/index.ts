/** SSO 模块 */
import db from "@/utils/db";
import { v4 as uuid } from "uuid";

export type SSOType = "oauth" | "saml" | "ldap";

export interface SSOConfig {
  id: string;
  type: SSOType;
  name: string;
  enabled: boolean;
  config: Record<string, any>;
}

export async function createSSOConfig(type: SSOType, name: string, config: any): Promise<string> {
  const id = uuid();
  await db("o_sso_config").insert({
    id, type, name, config: JSON.stringify(config), enabled: false,
    createdAt: Date.now(), updatedAt: Date.now()
  });
  return id;
}

export async function getSSOConfigs(type?: SSOType): Promise<SSOConfig[]> {
  let q = db("o_sso_config").where("enabled", true);
  if (type) q = q.where("type", type);
  const r = await q;
  return r.map((x: any) => ({...x, config: JSON.parse(x.config || "{}")}));
}

export default { createSSOConfig, getSSOConfigs };
