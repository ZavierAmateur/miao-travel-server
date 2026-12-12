import { describe, expect, it } from "vitest";
import { loadRebuildAdminConfig } from "../src/admin/RebuildAdminConfig.js";
import { AdminAuthService } from "../src/domain/admin/AdminAuthService.js";
import { InMemoryAdminUserRepository, InMemoryAdminSessionRepository, InMemoryAdminAuditRepository } from "../src/infrastructure/repositories/InMemoryAdminRepositories.js";
describe("明确指定的管理员账密",()=>{
  it("新后台接受8位口令并可登录，仍拒绝更短或占位口令",async()=>{
    const base={ADMIN_ENABLED:"true",APP_ENV:"test",ADMIN_WEB_ORIGIN:"https://admin-test.sujiegame.com",ADMIN_BOOTSTRAP_ACCOUNT:"admin",ADMIN_BOOTSTRAP_PASSWORD:"test8888"};
    expect(loadRebuildAdminConfig(base)).toMatchObject({account:"admin"});
    expect(()=>loadRebuildAdminConfig({...base,ADMIN_BOOTSTRAP_PASSWORD:"short"})).toThrow();
    expect(()=>loadRebuildAdminConfig({...base,ADMIN_BOOTSTRAP_PASSWORD:"REPLACE_WITH_TEST_ADMIN_PASSWORD"})).toThrow();
    const auth=new AdminAuthService({users:new InMemoryAdminUserRepository(),sessions:new InMemoryAdminSessionRepository(),audits:new InMemoryAdminAuditRepository()});
    await auth.ensureBootstrapAdmin("admin","test8888","管理员");
    expect((await auth.login("admin","test8888",{requestId:"credential-test",ip:"127.0.0.1"})).identity.account).toBe("admin");
  });
});
