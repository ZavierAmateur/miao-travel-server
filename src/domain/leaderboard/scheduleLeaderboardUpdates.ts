import type {LoginPlatform} from "../../auth/IdentityProvider.js";
import type {PlayerProgress} from "../../db/players.js";
import type {RebuildLeaderboardService} from "./RebuildLeaderboardService.js";

const MAX_RECENT = 4096;
const IN_FLIGHT_MS = 5000;
const CONFIRMED_MS = 60000;

interface RecentScore {
  highest: number;
  revision: number;
  until: number;
}

/**
 * Per-app hints only. A login or save must not wait on the ranking store.
 * The board read and admin repair paths always bypass these hints.
 */
export function scheduleLeaderboardUpdates(
  ranking: Pick<RebuildLeaderboardService, "syncConfirmed">,
  failed: () => void,
  now: () => number = Date.now,
) {
  const recent = new Map<string, RecentScore>();
  return (playerId: string, platform: LoginPlatform, saved: PlayerProgress): void => {
    const key = platform + ":" + playerId;
    const prior = recent.get(key);
    const highest = saved.highestClearedLevel;
    const revision = saved.progressRevision ?? 0;
    const time = now();
    if (prior && prior.until > time && prior.highest === highest && prior.revision === revision) return;

    recent.delete(key);
    if (recent.size >= MAX_RECENT) {
      const oldest = recent.keys().next();
      if (!oldest.done) recent.delete(oldest.value);
    }
    const entry = {highest, revision, until: time + IN_FLIGHT_MS};
    recent.set(key, entry);
    // A late failure cannot invalidate a newer submission for the same player.
    void ranking.syncConfirmed(playerId, platform, {...saved}).then(() => {
      entry.until = now() + CONFIRMED_MS;
    }, () => {
      if (recent.get(key) === entry) recent.delete(key);
      failed();
    });
  };
}
