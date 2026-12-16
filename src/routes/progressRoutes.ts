import type {FastifyInstance} from 'fastify';
import type {PlayerProgress, PlayersStore} from '../db/players.js';
import {ProgressError, ProgressService} from '../domain/progress/ProgressService.js';
import {assetIdentity} from './assetsRoutes.js';

export function registerProgressRoutes(app: FastifyInstance, players: PlayersStore, now?: () => number, project?: (playerId:string,platform:"wechat"|"douyin", progress:PlayerProgress)=>void | Promise<void>): void {
  const progress = new ProgressService(players, now);
  app.post('/v1/saves/sync', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    let identity;
    try { identity = await assetIdentity(request); }
    catch { return reply.code(401).send({code: 'AUTH_TOKEN_INVALID'}); }
    const body = request.body as {highestClearedLevel?: unknown;progressRevision?:number;resetTutorial?:boolean} | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof body.highestClearedLevel !== 'number' || !Number.isSafeInteger(body.highestClearedLevel)
      || (body.progressRevision !== undefined && (!Number.isSafeInteger(body.progressRevision) || body.progressRevision < 0))
      || (body.resetTutorial !== undefined && (body.resetTutorial !== true || body.highestClearedLevel !== 0 || body.progressRevision === undefined))
      || body.highestClearedLevel < 0 || body.highestClearedLevel > 99999 || Object.keys(request.query ?? {}).length)
      return reply.code(400).send({code: 'REQUEST_INVALID'});
    try {
      const saved = await progress.sync('p_' + identity.playerId, identity.platform, body.highestClearedLevel, body.progressRevision, body.resetTutorial);
      await project?.(identity.playerId, identity.platform, saved);
      return saved;
    }
    catch (error) {
      if (error instanceof ProgressError && error.message === 'PLAYER_NOT_FOUND') return reply.code(404).send({code: 'PLAYER_NOT_FOUND'});
      request.log.warn({errorName: error instanceof Error ? error.name : 'unknown'}, 'progress synchronization failed');
      return reply.code(500).send({code: 'INTERNAL'});
    }
  });
}
