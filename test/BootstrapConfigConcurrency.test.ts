import { describe, expect, it, vi } from "vitest";
import { CloudBaseBootstrapConfigRepository } from "../src/infrastructure/repositories/CloudBaseBootstrapConfigRepository.js";
import type { CloudBaseCollectionReference } from "../src/infrastructure/persistence/CloudBaseDatabase.js";
import { DEFAULT_BOOTSTRAP_CONFIG, type BootstrapConfigRecord } from "../src/domain/config/BootstrapConfig.js";

const REMOVE = Symbol("remove");

function database(seed?: BootstrapConfigRecord) {
  let document: (BootstrapConfigRecord & { _id: string }) | undefined = seed ? { ...seed, _id: "bootstrap" } : undefined;
  const update = vi.fn((query: { revision: number }, next: BootstrapConfigRecord) => {
    // 模拟数据库禁止更新不可变主键，读取文档确实会包含_id。
    if ("_id" in next) return Promise.reject(new Error("immutable _id"));
    if (!document || document.revision !== query.revision) return Promise.resolve({ updated: 0 });
    const patched = { ...document };
    const data = patched as Record<string, unknown>;
    for (const [key, value] of Object.entries(next)) {
      if (value === REMOVE) delete data[key];
      else data[key] = value;
    }
    document = patched;
    return Promise.resolve({ updated: 1 });
  });
  const collection = {
    doc: () => ({ get: () => Promise.resolve({ data: document ? [document] : [] }) }),
    where: (query: { revision: number }) => ({ update: (next: BootstrapConfigRecord) => update(query, next) }),
    add: vi.fn((next: BootstrapConfigRecord & { _id: string }) => {
      if (document) return Promise.reject(new Error("duplicate id")); document = next; return Promise.resolve({});
    }),
  } as unknown as CloudBaseCollectionReference;
  return { collection, update, record: () => document };
}
describe("启动配置原子更新", () => {
  it("修改真实读取的文档时不把_id放入update，旧revision不能覆盖", async () => {
    const db = database({ ...DEFAULT_BOOTSTRAP_CONFIG, revision: 3 });
    const repo = new CloudBaseBootstrapConfigRepository(db.collection);
    const current = (await repo.find())!;
    expect(await repo.compareAndSet(3, { ...current, revision: 4, maintenanceMessage: "正在维护" })).toBe(true);
    expect(await repo.compareAndSet(3, { ...current, revision: 4, maintenanceMessage: "过期更新" })).toBe(false);
    expect(db.record()?.maintenanceMessage).toBe("正在维护");
  });
  it("清理版本字段仅修改指定文档，保留维护和云存档设置", async () => {
    const legacy = { ...DEFAULT_BOOTSTRAP_CONFIG, revision: 3, latestClientVersion: "1.4.0",
      minimumClientVersion: "1.2.0", maintenanceEnabled: true, cloudSaveEnabled: false };
    const db = database(legacy);
    const repo = new CloudBaseBootstrapConfigRepository(db.collection);
    expect(await repo.removeLegacyVersionFields(2, () => REMOVE)).toBe(false);
    expect(db.record()).toHaveProperty("latestClientVersion", "1.4.0");
    expect(await repo.removeLegacyVersionFields(3, () => REMOVE)).toBe(true);
    expect(db.update.mock.calls.at(-1)?.[0]).toEqual({ _id: "bootstrap", revision: 3 });
    expect(db.record()).toMatchObject({ revision: 4, maintenanceEnabled: true, cloudSaveEnabled: false });
    expect(db.record()).not.toHaveProperty("latestClientVersion");
    expect(db.record()).not.toHaveProperty("minimumClientVersion");
  });
  it("首次初始化并发用固定ID，只有一个写入成功", async () => {
    const db = database(); const repo = new CloudBaseBootstrapConfigRepository(db.collection);
    const record = { ...DEFAULT_BOOTSTRAP_CONFIG, revision: 1 };
    const results = await Promise.all([repo.compareAndSet(0, record), repo.compareAndSet(0, record)]);
    expect(results.sort()).toEqual([false, true]); expect(db.record()?.revision).toBe(1);
  });
});
