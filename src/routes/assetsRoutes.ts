import {AdEnergyService} from "../domain/energy/AdEnergyService.js";
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isNumericPlayerId, type PlayersStore } from '../db/players.js';
import { EnergyError } from '../domain/energy/EnergyService.js';
import { GoldError, GoldService } from '../domain/gold/GoldService.js';
import {RewardAssetsService, TOOL_KEYS, isRewardNotFound} from '../domain/rewards/RewardAssetsService.js';
import type {PlayerTools} from '../db/players.js';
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
    const rewards = new RewardAssetsService(players, now);
    const gold = new GoldService(players);
    const adEnergy = new AdEnergyService(players, now);
    for(const kind of ['seven','tools'] as const)app.post(kind==='seven'?'/v1/checkin/seven':'/v1/assets/tools/apply',async(request,reply)=>{
        reply.header('cache-control','no-store');
        let identity;try{identity=await assetIdentity(request);}catch{return reply.code(401).send({code:'AUTH_TOKEN_INVALID'});}
        const body=request.body as {opId?:unknown;delta?:unknown}|null;
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(request.query??{}).length)return reply.code(400).send({code:'REQUEST_INVALID'});
        if(kind==='seven' ? Object.keys(body).length>0 : Object.keys(body).some(k=>k!=='opId'&&k!=='delta')||typeof body.opId!=='string'||!/^[0-9a-zA-Z-]{8,64}$/.test(body.opId))return reply.code(400).send({code:'REQUEST_INVALID'});
        if(kind==='tools') {
            const delta=body.delta;
            if(!delta||typeof delta!=='object'||Array.isArray(delta)||Object.keys(delta).some(k=>!TOOL_KEYS.includes(k as keyof PlayerTools))||!Object.values(delta).some(v=>v!==0)||Object.values(delta).some(v=>typeof v!=='number'||!Number.isInteger(v)||v < -99||v>99))return reply.code(400).send({code:'REQUEST_INVALID'});
        }
        try {
            if(kind==='tools')return await rewards.applyTools('p_'+identity.playerId,identity.platform,body.opId as string,body.delta as Partial<PlayerTools>);
            const result=await rewards.claimSeven('p_'+identity.playerId,identity.platform);
            return reply.code(result.already?409:200).send(result.state);
        }catch(error){
            if(isRewardNotFound(error))return reply.code(404).send({code:'PLAYER_NOT_FOUND'});
            request.log.warn({errorName:error instanceof Error?error.name:'unknown'},'reward asset operation failed');return reply.code(500).send({code:'INTERNAL'});
        }
    });
    app.post('/v1/assets/energy/ad', async (request, reply) => {
        reply.header('cache-control', 'no-store');
        let identity;
        try { identity = await assetIdentity(request); }
        catch { return reply.code(401).send({code: 'AUTH_TOKEN_INVALID'}); }
        const body = request.body as {claimId?: unknown} | null;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'claimId')
            || Object.keys(request.query ?? {}).length || typeof body.claimId !== 'string' || !/^[0-9a-zA-Z-]{8,64}$/.test(body.claimId))
            return reply.code(400).send({code: 'REQUEST_INVALID'});
        try { return await adEnergy.claim('p_' + identity.playerId, identity.platform, body.claimId); }
        catch (error) {
            if (error instanceof EnergyError && error.code === 'PLAYER_NOT_FOUND') return reply.code(404).send({code: 'PLAYER_NOT_FOUND'});
            request.log.warn({errorName: error instanceof Error ? error.name : 'unknown'}, 'ad energy grant failed');
            return reply.code(500).send({code: 'INTERNAL'});
        }
    });
    app.post('/v1/assets/coins', async (request, reply) => {
        reply.header('cache-control', 'no-store');
        let identity;
        try { identity = await assetIdentity(request); }
        catch { return reply.code(401).send({code: 'AUTH_TOKEN_INVALID'}); }
        const body = request.body as {balance?: unknown; delta?: unknown} | null;
        if (!body || typeof body !== 'object' || Array.isArray(body)
            || Object.keys(body).some(key => !['balance', 'delta'].includes(key))
            || Object.keys(request.query ?? {}).length
            || typeof body.balance !== 'number' || !Number.isSafeInteger(body.balance)
            || (body.delta !== undefined && (typeof body.delta !== 'number' || !Number.isSafeInteger(body.delta) || body.delta < 0)))
            return reply.code(400).send({code: 'REQUEST_INVALID'});
        try { return await gold.sync('p_' + identity.playerId, identity.platform, body.balance); }
        catch (error) {
            if (error instanceof GoldError && error.message === 'PLAYER_NOT_FOUND')
                return reply.code(404).send({code: 'PLAYER_NOT_FOUND'});
            request.log.warn({errorName: error instanceof Error ? error.name : 'unknown'}, 'gold synchronization failed');
            return reply.code(500).send({code: 'INTERNAL'});
        }
    });
    const started = new WeakMap<FastifyRequest, number>();
    app.get('/v1/assets', {
        onRequest: (request, _reply, done) => {
            started.set(request, performance.now());
            done();
        },
        onSend: (request, reply, payload, done) => {
            const begin = started.get(request);
            if (begin !== undefined) reply.header('server-timing', `app;dur=${(performance.now() - begin).toFixed(2)}`);
            started.delete(request);
            done(null, payload);
        },
    }, async (request, reply) => {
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
            return await rewards.read("p_" + identity.playerId, identity.platform);
        }
        catch (error) {
            if (isRewardNotFound(error))
                return reply.code(404).send({ code: 'PLAYER_NOT_FOUND' });
            request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'asset read failed');
            return reply.code(500).send({ code: 'INTERNAL' });
        }
    });
}
