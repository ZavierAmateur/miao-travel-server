import type { FastifyInstance } from 'fastify';
import type { PlayersStore } from '../db/players.js';
import { EnergyError, EnergyService, energyFields } from '../domain/energy/EnergyService.js';
import { assetIdentity, versionTwo } from './assetsRoutes.js';
export function registerRunRoutes(app: FastifyInstance, players: PlayersStore, now?: () => number): void {
    const energy = new EnergyService(players, now);
    app.post('/v1/runs/start', async (request, reply) => {
        reply.header('cache-control', 'no-store');
        let identity;
        try {
            identity = await assetIdentity(request);
        }
        catch {
            return reply.code(401).send({ code: 'AUTH_TOKEN_INVALID' });
        }
        if(!versionTwo(request))return reply.code(426).send({code:'WALLET_CLIENT_UPDATE_REQUIRED'});
        const body = request.body as {
            opId?: unknown;
            levelId?: unknown;
            runSeq?: unknown;
            startedAt?: unknown;
        } | null;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['opId', 'levelId', 'runSeq', 'startedAt'].includes(k)) || Object.keys(request.query ?? {}).length || typeof body.opId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.opId) || typeof body.levelId !== 'string' || !body.levelId.trim() || body.levelId.length > 64)
            return reply.code(400).send({ code: 'REQUEST_INVALID' });
        const runSeq = body.runSeq;
        if (runSeq !== undefined && (typeof runSeq !== 'number' || !Number.isSafeInteger(runSeq) || runSeq <= 0))
            return reply.code(400).send({code: 'REQUEST_INVALID'});
        try {
            // Older clients still send starts for tutorial levels. Keep normal recovery, without a debit.
            if (/^[1-5]$/.test(body.levelId)) {
                return { ...energyFields(await energy.read("p_" + identity.playerId, identity.platform)), cost: 0 };
            }
            return { ...energyFields(await energy.start("p_" + identity.playerId, identity.platform, body.opId.toLowerCase(), runSeq,
                typeof body.startedAt === 'number' ? body.startedAt : undefined)), cost: 1 };
        }
        catch (error) {
            if (error instanceof EnergyError && error.assets && (error.code === 'RUN_SEQUENCE_CONFLICT' || error.code === 'RUN_SEQUENCE_STALE'))
                return reply.code(409).send({code: error.code, ...energyFields(error.assets)});
            if (error instanceof EnergyError && error.code === 'INSUFFICIENT_ENERGY' && error.assets)
                return reply.code(402).send({ code: error.code, ...energyFields(error.assets),
                    ...(runSeq === undefined ? {} : {runSeq: error.assets.runSeq ?? 0}) });
            request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'energy start failed');
            return reply.code(500).send({ code: 'INTERNAL' });
        }
    });
}
