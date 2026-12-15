import {validAssets} from "../src/domain/energy/EnergyService.js";
import {it,expect,vi} from "vitest";
import {MemoryPlayers} from "../src/db/players.js";
import {buildLoginApp} from "../src/loginApp.js";

it("offers the exact v2 asset read only for initialized players without extra storage work",async()=>{
  const players=new MemoryPlayers();
  let now=Date.now();
  if(new Date(now+8*3600000).getUTCHours()===23) now-=3600000;
  const app=await buildLoginApp({players,now:()=>now,jwtSecret:"test-local-only-login-snapshot-fixture",
    providers:{wechat:{platform:"wechat",appId:"test",resolve:()=>Promise.resolve({openId:"mock-player"})}}});
  const login=async(optIn=true)=>{
    const r=await app.inject({method:"POST",url:"/v1/auth/login",payload:{platform:"wechat",code:"code"},
      headers:optIn?{"x-miao-wallet-version":"2"}:{}});
    expect(r.statusCode).toBe(200);
    return r.json<{token:string;playerId:string;assets?:unknown}>();
  };
  const assets=async(token:string)=>(await app.inject({method:"GET",url:"/v1/assets",
    headers:{authorization:"Bearer "+token,"x-miao-wallet-version":"2"}})).json<{sevenSign:unknown;energy:number}>();
  try {
    const first=await login();
    expect(first.assets).toBeUndefined();
    const full=await assets(first.token);
    expect(full.sevenSign).toBeDefined();
    const reads=vi.spyOn(players,"getById");
    const legacy=await login(false);
    expect(legacy.assets).toBeUndefined();
    const count=reads.mock.calls.length;
    reads.mockClear();
    now+=60000;
    const second=await login();
    expect(second.token).not.toBe(first.token);
    expect(reads.mock.calls).toHaveLength(count);
    expect(await assets(first.token)).toEqual(full);
    expect(second.assets).toEqual(full);
    const key="p_"+first.playerId;
    const row=await players.getById(key);
    if (!validAssets(row?.assets)) throw Error("invalid initial assets");
    await players.updateEnergyIfUnchanged(key,row.assets,{...row.assets,energy:8,energyRecoverAt:now-1});
    const writes=vi.spyOn(players,"updateEnergyIfUnchanged");
    expect((await login()).assets).toBeUndefined();
    expect(writes).not.toHaveBeenCalled();
    expect((await assets(second.token)).energy).toBe(9);
    const current=await players.getById(key);
    delete current!.wallet;
    reads.mockResolvedValueOnce(current);
    expect((await login()).assets).toBeUndefined();
  } finally {await app.close();}
});
