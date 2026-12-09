import {
  IdentityError,
  fetchIdentity,
  identityOpenId,
  type IdentityProvider,
  type ProviderOptions,
} from "./IdentityProvider.js";
export function createDouyinProvider(
  options: ProviderOptions,
): IdentityProvider {
  return {
    platform: "douyin",
    appId: options.appId,
    async resolve(code) {
      if (!options.appId || !options.secret)
        throw new IdentityError("INTERNAL", "TT_CONFIG_MISSING");
      const url = new URL(
        "https://minigame.zijieapi.com/mgplatform/api/apps/jscode2session",
      );
      url.search = new URLSearchParams({
        appid: options.appId,
        secret: options.secret,
        code,
      }).toString();
      const data = await fetchIdentity(url, options.fetcher ?? fetch, "TT");
      if (typeof data.error !== "number")
        throw new IdentityError("INTERNAL", "TT_RESPONSE_INVALID");
      if (data.error !== 0) {
        // Some responses use error as a generic status and errcode for the specific failure.
        const detail =
          typeof data.errcode === "number" ? data.errcode : data.error;
        throw new IdentityError(
          detail === 40018 ? "AUTH_CODE_INVALID" : "INTERNAL",
          "TT_" + String(detail),
        );
      }
      return identityOpenId(data);
    },
  };
}
