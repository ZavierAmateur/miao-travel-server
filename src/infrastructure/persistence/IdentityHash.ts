import { createHash } from "node:crypto";

/**
 * 使用不可逆键定位平台身份，键本身不暴露明文 openid；具体记录字段由对应仓储定义。
 * JSON 数组编码避免简单字符串拼接产生边界碰撞。
 */
export function hashPlatformIdentity(identity: {readonly platform: string; readonly appId: string; readonly openId: string}): string {
  return createHash("sha256")
    .update(JSON.stringify([identity.platform, identity.appId, identity.openId]))
    .digest("hex");
}

export function hashOptionalIdentifier(identifier: string | undefined): string | undefined {
  if (!identifier) return undefined;
  return createHash("sha256").update(identifier).digest("hex");
}
