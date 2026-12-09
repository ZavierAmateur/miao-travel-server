export type LoginPlatform = "wechat" | "douyin";
export type IdentityErrorCode =
  "AUTH_CODE_INVALID" | "AUTH_NO_IDENTITY" | "INTERNAL";
export class IdentityError extends Error {
  constructor(
    readonly code: IdentityErrorCode,
    readonly reason: string,
  ) {
    super(reason);
    this.name = "IdentityError";
  }
}
export interface IdentityProvider {
  readonly platform: LoginPlatform;
  readonly appId: string;
  resolve(code: string): Promise<{ openId: string }>;
}
export type IdentityProviders = Partial<
  Record<LoginPlatform, IdentityProvider>
>;
export interface ProviderOptions {
  appId: string;
  secret: string;
  fetcher?: typeof fetch;
}
export async function fetchIdentity(
  url: URL,
  fetcher: typeof fetch,
  prefix: string,
): Promise<Record<string, unknown>> {
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok)
      throw new IdentityError("INTERNAL", prefix + "_HTTP_" + response.status);
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new IdentityError("INTERNAL", prefix + "_RESPONSE_INVALID");
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof IdentityError) throw error;
    throw new IdentityError("INTERNAL", prefix + "_NETWORK");
  }
}
export function identityOpenId(data: Record<string, unknown>): {
  openId: string;
} {
  if (typeof data.openid !== "string" || !data.openid.trim())
    throw new IdentityError("AUTH_NO_IDENTITY", "MISSING_OPENID");
  return { openId: data.openid };
}
