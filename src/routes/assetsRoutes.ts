import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isNumericPlayerId, type PlayersStore } from '../db/players.js';
import { EnergyError, EnergyService } from '../domain/energy/EnergyService.js';
export async function assetIdentity(request: FastifyRequest): Promise<{
    playerId: string;
    platform: "wechat" | "douyin";
}> {
    await request.jwtVerify();
    const user = request.user as {
        playerId?: unknown;
        platform?: unknown;
    };
    if (!isNumericPlayerId(user.playerId) || (user.platform !== 'wechat' && user.platform !== 'douyin'))
        throw Error('INVALID_IDENTITY');
    return { playerId: user.playerId, platform: user.platform };
}
export function registerAssetsRoutes(app: FastifyInstance, players: PlayersStore, now?: () => number): void {
    const energy = new EnergyService(players, now);
    app.get('/v1/assets', async (request, reply) => {
        reply.header('cache-control', 'no-store');
        let identity;
        try {
            identity = await assetIdentity(request);
        }
        catch {
            return reply.code(401).send({ code: 'AUTH_TOKEN_INVALID' });
        }
        if (Object.keys(request.query ?? {}).length)
            return reply.code(400).send({ code: 'REQUEST_INVALID' });
        try {
            const a = await energy.read(identity.playerId, identity.platform);
            return { coins: a.coins, energy: a.energy, energyMax: a.energyMax, energyRecoverAt: a.energyRecoverAt };
        }
        catch (error) {
            if (error instanceof EnergyError && error.code === 'PLAYER_NOT_FOUND')
                return reply.code(404).send({ code: error.code });
            request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'asset read failed');
            return reply.code(500).send({ code: 'INTERNAL' });
        }
    });
}
