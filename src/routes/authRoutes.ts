import {RewardAssetsService} from "../domain/rewards/RewardAssetsService.js";
import {validSave} from "../domain/progress/ProgressService.js";
import {initialWallet} from '../domain/gold/WalletModel.js';
import type { FastifyInstance } from "fastify";
import {
  IdentityError,
  type IdentityProviders,
  type LoginPlatform,
} from "../auth/IdentityProvider.js";
import {
  initialPlayerAssets,
  isDuplicateKey,
  isNumericPlayerId,
  type PlayersStore,
  type PlayerDoc,
  type PlayerProgress,
  type IdentityDoc,
} from "../db/players.js";
import { hashPlatformIdentity } from "../infrastructure/persistence/IdentityHash.js";
export interface AuthRouteOptions {
  onLogin?(playerId: string, platform: LoginPlatform, progress: PlayerProgress): void | Promise<void>;
  providers: IdentityProviders;
  players: PlayersStore;
  now?: () => number;
}
export function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRouteOptions,
): void {
  const now = options.now ?? Date.now;
  const rewards = new RewardAssetsService(options.players, now);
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
      const identityHash = hashPlatformIdentity(identity);
      const identityId = "i_" + identityHash;
      const ownsIdentity = (row: {openId?: string; identityHash?: string}) =>
        (row.identityHash === undefined || row.identityHash === identityHash) &&
        (row.openId === undefined ? row.identityHash === identityHash : row.openId === openId);
      const sameIdentity = (mapping: IdentityDoc | undefined): mapping is IdentityDoc =>
        !!mapping && mapping._id === identityId && mapping.kind === "identity" &&
        mapping.platform === platform && mapping.appId === provider.appId &&
        ownsIdentity(mapping) && isNumericPlayerId(mapping.playerId);
      let mapping = await options.players.getIdentityById(identityId);
      const time = now();
      if (!mapping) {
        const claim: IdentityDoc = {_id: identityId, kind: "identity",
          playerId: await options.players.allocatePlayerId(), ...identity, identityHash, createdAt: time};
        try {
          // Claim first so a losing race never creates an orphan player.
          await options.players.createIdentity(claim);
          mapping = claim;
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          mapping = await options.players.getIdentityById(identityId);
        }
      }
      if (!sameIdentity(mapping)) throw new IdentityError("INTERNAL", "IDENTITY_CONFLICT");
      const playerId = mapping.playerId, playerKey = "p_" + playerId;
      const samePlayer = (player: PlayerDoc | undefined) =>
        player && player.kind === "player" && player._id === playerKey && player.playerId === playerId &&
        player.platform === platform && player.appId === provider.appId && ownsIdentity(player);
      let player = await options.players.getById(playerKey);
      let isNew = false;
      if (!player) {
        try {
          player = {_id: playerKey, kind: "player", playerId, ...identity, identityHash, createdAt: mapping.createdAt, lastLoginAt: time,assets:initialPlayerAssets(),wallet:initialWallet()};
          await options.players.create(player);
          isNew = true;
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          player = await options.players.getById(playerKey);
        }
      }
      if (!samePlayer(player)) throw new IdentityError("INTERNAL", "PLAYER_IDENTITY_CONFLICT");
      if (!isNew) await options.players.updateLastLogin(playerKey, time);
      const issuedAt = Math.floor(time / 1000),
        expires = issuedAt + 7 * 86400;
      const token = await reply.jwtSign({
        playerId,
        platform,
        iat: issuedAt,
        exp: expires,
      });
      // Project only the authenticated row already read above. Invalid saves must
      // use the normal sync error path, never look like a new player's level 1.
      const save = player!.save;
      const progress = validSave(save)
        ? {highestClearedLevel: save.highestClearedLevel, progressRevision: save.progressRevision ?? 0, saveUpdatedAt: save.saveUpdatedAt}
        : !Object.hasOwn(player!, "save") ? {highestClearedLevel: 0, progressRevision: 0, saveUpdatedAt: 0} : undefined;
      if (progress) {
        await options.onLogin?.(playerId, platform, save === undefined
          ? { ...progress, saveUpdatedAt: player!.createdAt } : progress);
      }
      const assets = !isNew && request.headers["x-miao-wallet-version"] === "2"
        ? rewards.loginSnapshot(player!, now()) : undefined;
      return { token, playerId, platform, expiresAt: expires * 1000, isNew, progress,
        ...(assets ? {assets} : {}), ...(platform === "wechat" ? {openId} : {}) };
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
