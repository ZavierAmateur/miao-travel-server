import type { FastifyInstance } from "fastify";
import {
  IdentityError,
  type IdentityProviders,
  type LoginPlatform,
} from "../auth/IdentityProvider.js";
import {
  isDuplicateKey,
  isNumericPlayerId,
  type PlayersStore,
  type PlayerDoc,
} from "../db/players.js";
import { hashPlatformIdentity } from "../infrastructure/persistence/IdentityHash.js";
export interface AuthRouteOptions {
  providers: IdentityProviders;
  players: PlayersStore;
  now?: () => number;
}
export function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRouteOptions,
): void {
  const now = options.now ?? Date.now;
  app.post("/v1/auth/login", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const body = request.body as { platform?: unknown; code?: unknown } | null;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      typeof body.platform !== "string" ||
      !["wechat", "douyin"].includes(String(body.platform))
    )
      return reply.code(400).send({ code: "PLATFORM_INVALID" });
    const platform = body.platform as LoginPlatform;
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!code) return reply.code(401).send({ code: "AUTH_CODE_INVALID" });
    try {
      const provider = options.providers[platform];
      if (!provider || !provider.appId)
        throw new IdentityError("INTERNAL", "PROVIDER_NOT_CONFIGURED");
      const { openId } = await provider.resolve(code);
      if (typeof openId !== "string" || !openId.trim())
        throw new IdentityError("AUTH_NO_IDENTITY", "MISSING_OPENID");
      const identity = { platform, appId: provider.appId, openId };
      const identityId = hashPlatformIdentity(identity);
      const same = (player: PlayerDoc | undefined) =>
        player &&
        player._id === identityId &&
        player.platform === platform &&
        player.appId === provider.appId &&
        player.openId === openId;
      let player = await options.players.getById(identityId);
      const time = now();
      let isNew = false;
      if (!player) {
        try {
          player = {
            _id: identityId,
            playerId: await options.players.allocatePlayerId(),
            ...identity,
            createdAt: time,
            lastLoginAt: time,
          };
          await options.players.create(player);
          isNew = true;
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          player = await options.players.getById(identityId);
          if (!same(player))
            throw new IdentityError("INTERNAL", "IDENTITY_CONFLICT");
        }
      } else if (!same(player))
        throw new IdentityError("INTERNAL", "IDENTITY_CONFLICT");
      if (!player) throw new IdentityError("INTERNAL", "PLAYER_NOT_FOUND");
      if (player.playerId === undefined) {
        const allocated = await options.players.allocatePlayerId();
        if (await options.players.assignPlayerIdIfMissing(identityId, allocated)) player = { ...player, playerId: allocated };
        else player = await options.players.getById(identityId);
      }
      if (!same(player) || !isNumericPlayerId(player?.playerId)) throw new IdentityError("INTERNAL", "PLAYER_ID_INVALID");
      const playerId = player.playerId;
      if (!isNew) await options.players.updateLastLogin(identityId, time);
      const issuedAt = Math.floor(time / 1000),
        expires = issuedAt + 7 * 86400;
      const token = await reply.jwtSign({
        playerId,
        platform,
        iat: issuedAt,
        exp: expires,
      });
      return { token, playerId, platform, expiresAt: expires * 1000, isNew };
    } catch (error) {
      const code = error instanceof IdentityError ? error.code : "INTERNAL";
      // Do not log raw provider/HTTP errors: they can contain secret-bearing URLs.
      request.log.warn(
        {
          platform,
          reason:
            error instanceof IdentityError
              ? error.reason
              : "PLAYER_STORAGE_OR_SIGNING_FAILED",
          errorName: error instanceof Error ? error.name : "unknown",
        },
        "login failed",
      );
      return reply.code(code === "INTERNAL" ? 500 : 401).send({ code });
    }
  });
}
