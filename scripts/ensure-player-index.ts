/** Retained entrypoint so old commands cannot recreate the incompatible index. */
if (process.argv.includes('--apply')) {
  console.error('LEGACY_PLAYER_INDEX_RETIRED: playerId_platform_unique conflicts with p_ players and i_ identity mappings. No cloud request was made.');
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({dryRun: true, retired: true, collection: 'rebuild_miao_players', primaryKey: 'p_<playerId>', identityKey: 'i_<sha256>', createIndexes: false}));
}
export {};
