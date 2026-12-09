import type { FastifyInstance } from "fastify";
import { isNumericPlayerId, type PlayerAssets, type PlayersStore } from "../db/players.js";

function valid(value: unknown): value is PlayerAssets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const a = value as PlayerAssets;
  return Number.isSafeInteger(a.coins) && a.coins >= 0
    && a.energyMax === 10 && Number.isSafeInteger(a.energy) && a.energy >= 0 && a.energy <= 10
    && Number.isSafeInteger(a.energyRecoverAt) && a.energyRecoverAt >= 0
    && (a.energy === 10 ? a.energyRecoverAt === 0 : a.energyRecoverAt > 0);
}
export function registerAssetsRoutes(app: FastifyInstance, players: PlayersStore): void {
  app.get("/v1/assets", async (request, reply) => {
    reply.header("cache-control", "no-store");
    let playerId: string, platform: "wechat" | "douyin";
    try {
      await request.jwtVerify();
      const user = request.user as { playerId?: unknown; platform?: unknown };
      if (!isNumericPlayerId(user.playerId) || (user.platform !== "wechat" && user.platform !== "douyin")) throw new Error("INVALID_IDENTITY");
      playerId = user.playerId; platform = user.platform;
    } catch { return reply.code(401).send({ code: "AUTH_TOKEN_INVALID" }); }
    if (Object.keys(request.query ?? {}).length) return reply.code(400).send({ code: "REQUEST_INVALID" });
    try {
      let player = await players.getByPlayerId(playerId, platform);
      if (!player) return reply.code(404).send({ code: "PLAYER_NOT_FOUND" });
      if (player.playerId !== playerId || player.platform !== platform) throw new Error("ASSET_OWNER_INVALID");
      if (player.assets === undefined) {
        const created = await players.initializeAssetsIfMissing(player._id);
        if (created) player = { ...player, assets: { coins: 0, energy: 10, energyMax: 10, energyRecoverAt: 0 } };
        else player = await players.getById(player._id);
      }
      if (!player || player.playerId !== playerId || player.platform !== platform || !valid(player.assets)) throw new Error("ASSETS_INVALID");
      const { coins, energy, energyMax, energyRecoverAt } = player.assets;
      return { coins, energy, energyMax, energyRecoverAt };
    } catch (error) {
      request.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "asset read failed");
      return reply.code(500).send({ code: "INTERNAL" });
    }
  });
}
