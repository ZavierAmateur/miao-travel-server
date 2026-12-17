export type RebuildEnvironment = "test" | "production";
/** One deployment selects one complete set; request input cannot choose collections. */
export function rebuildDataTarget(environment: RebuildEnvironment) {
  const prefix = environment === "test" ? "rebuild_miao" : "rebuild_miao_production";
  return {environment, announcementsCollection:prefix+"_announcements", collection:prefix+"_players",profilesCollection:prefix+"_player_profiles",leaderboardCollection:prefix+"_level_leaderboard"};
}
