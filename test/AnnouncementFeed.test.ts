import {expect, it, vi} from "vitest";
import {AnnouncementService} from "../src/domain/announcement/AnnouncementService.js";
import {InMemoryAnnouncementRepository} from "../src/infrastructure/repositories/InMemoryAnnouncementRepository.js";

it("并发进入首页共享一次读取，缓存内仍按平台和起止时间过滤，其他进程的修改可见",async()=>{
  const repository = new InMemoryAnnouncementRepository();
  const reads = vi.spyOn(repository,"listAll");
  let now = 100;
  const service = new AnnouncementService({repository,now:()=>now});
  await repository.save({id:"notice",title:"动态",contentHtml:"<p>消息</p>",images:[],status:"published",platforms:["wechat"],
    startsAt:101,endsAt:50000,autoPopup:true,sortOrder:0,createdAt:0,updatedAt:0,createdBy:"admin",updatedBy:"admin"});
  const list = () => service.listPublic({platform:"wechat"});
  const first = await Promise.all([list(),list(),list()]);
  expect(first.map(page=>page.total)).toEqual([0,0,0]);
  expect(reads).toHaveBeenCalledTimes(1);
  now = 101;
  expect((await list()).total).toBe(1);
  expect((await service.listPublic({platform:"android"})).total).toBe(0);
  expect(reads).toHaveBeenCalledTimes(1);
  await repository.delete("notice");
  await expect(service.getPublic("notice","wechat")).rejects.toMatchObject({statusCode:404});
  now += 5000;
  expect((await list()).total).toBe(0);
  reads.mockRejectedValueOnce(new Error("offline"));
  now += 5000;
  await expect(list()).rejects.toThrow("offline");
  expect((await list()).total).toBe(0);
});
