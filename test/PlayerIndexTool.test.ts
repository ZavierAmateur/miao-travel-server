import {expect, it} from "vitest";
import {mkdtempSync, writeFileSync, existsSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
it("retired secondary-index entrypoint rejects apply before invoking any cloud CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "player-index-test-"));
  const cli = join(dir, "fake-cli.cjs"), called = join(dir, "called");
  writeFileSync(cli, `require('node:fs').writeFileSync(${JSON.stringify(called)}, 'called'); process.exit(23);`);
  try {
    const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/ensure-player-index.ts", "--apply"], {
      env: {...process.env, CLOUDBASE_ENV_ID: "cloud1-d3guut2kr1085b24f", CLOUDBASE_CLI: cli}, encoding: "utf8", timeout: 5000,
    });
    expect(existsSync(called)).toBe(false);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("LEGACY_PLAYER_INDEX_RETIRED");
  } finally {rmSync(dir, {recursive: true, force: true});}
});
