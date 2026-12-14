import type {LoginPlatform} from '../../auth/IdentityProvider.js';
import type {PlayerProgress, PlayersStore} from '../../db/players.js';

export class ProgressError extends Error {}
export function validSave(value: unknown): value is PlayerProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const save = value as PlayerProgress;
  return (save.progressRevision === undefined || Number.isSafeInteger(save.progressRevision) && save.progressRevision >= 0)
    && Number.isSafeInteger(save.highestClearedLevel) && save.highestClearedLevel >= 0 && save.highestClearedLevel <= 99999
    && Number.isSafeInteger(save.saveUpdatedAt) && save.saveUpdatedAt >= 0;
}
/** Only an explicit rollback starts a new revision. The clock must also advance for legacy CAS filters. */
export function resetProgress(before:PlayerProgress|undefined, highestClearedLevel:number, now:number):PlayerProgress {
  const progressRevision = (before?.progressRevision ?? 0) + 1;
  const saveUpdatedAt = Math.max(now, (before?.saveUpdatedAt ?? 0) + 1);
  if (!Number.isSafeInteger(progressRevision) || !Number.isSafeInteger(saveUpdatedAt)) throw new ProgressError('SAVE_INVALID');
  return {highestClearedLevel,saveUpdatedAt,progressRevision};
}
export class ProgressService {
  constructor(private readonly players: PlayersStore, private readonly now: () => number = Date.now) {}
  private async read(id: string, platform: LoginPlatform): Promise<PlayerProgress | undefined> {
    const row = await this.players.getById(id);
    if (!row || row._id !== id || row.kind !== 'player' || row.platform !== platform || 'p_' + row.playerId !== id)
      throw new ProgressError('PLAYER_NOT_FOUND');
    if (row.save === undefined && !Object.hasOwn(row, 'save')) return undefined;
    if (!validSave(row.save)) throw new ProgressError('SAVE_INVALID');
    return row.save;
  }
  async sync(id: string, platform: LoginPlatform, target: number, revision = 0, resetTutorial = false): Promise<PlayerProgress> {
    if (!Number.isSafeInteger(target) || target < 0 || target > 99999) throw new ProgressError('TARGET_INVALID');
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await this.read(id, platform);
      if (revision !== (before?.progressRevision ?? 0)) {
        if (before) return before;
        throw new ProgressError('SAVE_INVALID');
      }
      if (!resetTutorial && before && before.highestClearedLevel >= target) return before;
      const next = resetTutorial ? resetProgress(before, 0, this.now()) : {highestClearedLevel: target, ...(revision ? {progressRevision: revision} : {}), saveUpdatedAt: Math.max(before?.saveUpdatedAt ?? 0, this.now())};
      if (await this.players.updateProgressIfUnchanged(id, before, next)) {
        const saved = await this.read(id, platform);
        if (saved && ((saved.progressRevision ?? 0) > revision || !resetTutorial && saved.highestClearedLevel >= target)) return saved;
        throw new ProgressError('SAVE_UPDATE_FAILED');
      }
    }
    const saved = await this.read(id, platform);
    if (saved && ((saved.progressRevision ?? 0) > revision || !resetTutorial && saved.highestClearedLevel >= target)) return saved;
    throw new ProgressError('SAVE_BUSY');
  }
}
