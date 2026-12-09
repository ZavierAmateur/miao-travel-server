import {
  IdentityError,
  fetchIdentity,
  identityOpenId,
  type IdentityProvider,
  type ProviderOptions,
} from "./IdentityProvider.js";
export function createWechatProvider(
  options: ProviderOptions,
): IdentityProvider {
  return {
    platform: "wechat",
    appId: options.appId,
    async resolve(code) {
      if (!options.appId || !options.secret)
        throw new IdentityError("INTERNAL", "WX_CONFIG_MISSING");
      const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
      url.search = new URLSearchParams({
        appid: options.appId,
        secret: options.secret,
        js_code: code,
        grant_type: "authorization_code",
      }).toString();
      const data = await fetchIdentity(url, options.fetcher ?? fetch, "WX");
      if (data.errcode != null && data.errcode !== 0) {
        if (typeof data.errcode !== "number")
          throw new IdentityError("INTERNAL", "WX_RESPONSE_INVALID");
        const invalidCode = [40029, 40163].includes(data.errcode);
        throw new IdentityError(
          invalidCode ? "AUTH_CODE_INVALID" : "INTERNAL",
          "WX_" + String(data.errcode),
        );
      }
      return identityOpenId(data);
    },
  };
}
