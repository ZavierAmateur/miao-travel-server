import {describe,it,expect} from "vitest";
import {loadLoginConfig} from "../src/auth/LoginConfig.js";
const valid={JWT_SECRET:"test-only-at-least-thirty-two-characters-secret",CLOUDBASE_ENV_ID:"same-cloud",CLOUDBASE_REGION:"ap-shanghai",CLOUDBASE_API_KEY:"server-only",CLOUDBASE_DATABASE_INSTANCE:"(default)",CLOUDBASE_DATABASE_NAME:"(default)"};
describe("fixed independent rebuild collection targets",()=>{
 it("keeps all current test collections and selects every formal collection together",()=>{
  const test=loadLoginConfig({...valid,APP_ENV:"test"}),formal=loadLoginConfig({...valid,APP_ENV:"production"});
  expect(test.collection).toBe("rebuild_miao_players");
  expect(test.profilesCollection).toBe("rebuild_miao_player_profiles");
  expect(test.announcementsCollection).toBe("rebuild_miao_announcements");
  expect(formal.announcementsCollection).toBe("rebuild_miao_production_announcements");
  expect(test.leaderboardCollection).toBe("rebuild_miao_level_leaderboard");
  expect(formal.collection).toBe("rebuild_miao_production_players");
  expect(formal.profilesCollection).toBe("rebuild_miao_production_player_profiles");
  expect(formal.leaderboardCollection).toBe("rebuild_miao_production_level_leaderboard");
  expect(formal.environment).toBe("production");
 });
 it.each([undefined,"","dev","prod"])("rejects missing or ambiguous cloud environment %s",APP_ENV=>{
  expect(()=>loadLoginConfig({...valid,...(APP_ENV!==undefined?{APP_ENV}:{})})).toThrow("APP_ENV");
 });
 it("does not accept arbitrary collection overrides from environment variables",()=>{
  const config=loadLoginConfig({...valid,APP_ENV:"production",PLAYERS_COLLECTION:"rebuild_miao_players"});
  expect(config.collection).toBe("rebuild_miao_production_players");
 });
});


it("formal and test reject each other's login even if the configured base secret and player number coincide",async()=>{
 const {buildLoginApp}=await import("../src/loginApp.js"),{MemoryPlayers}=await import("../src/db/players.js");
 const apps=[];
 try{
  for(const environment of ["test","production"] as const)apps.push(await buildLoginApp({environment,jwtSecret:valid.JWT_SECRET,players:new MemoryPlayers(),providers:{wechat:{platform:"wechat",appId:"same-app",resolve:()=>Promise.resolve({openId:"same-open"})}}}));
  const tokens=[];
  for(const app of apps){const login=await app.inject({method:"POST",url:"/v1/auth/login",payload:{platform:"wechat",code:"fresh"}});expect(login.statusCode).toBe(200);tokens.push(login.json<{token:string}>().token);}
  for(const [i,app] of apps.entries()){
   expect((await app.inject({url:"/v1/assets",headers:{"x-miao-wallet-version":"2",authorization:"Bearer "+tokens[i]}})).statusCode).toBe(200);
   expect((await app.inject({url:"/v1/assets",headers:{"x-miao-wallet-version":"2",authorization:"Bearer "+tokens[1-i]}})).statusCode).toBe(401);
  }
 }finally{await Promise.all(apps.map(a=>a.close()));}
});
