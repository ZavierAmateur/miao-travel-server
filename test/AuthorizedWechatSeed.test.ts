import {it,expect} from "vitest";
import {prepareAuthorizedWechatSeed} from "../src/maintenance/AuthorizedWechatSeed.js";
const source=()=>[10800,595,170,12160].map((gold,i)=>({player:{_id:String(i+1).repeat(64),id:"old-"+i,platform:"wechat",appId:"wx-same",createdAt:1,lastLoginAt:2},profile:{_id:"old-"+i,nickName:"cat"+i,avatarUrl:"https://example.test/avatar/"+i,updatedAt:3},save:{_id:"old-"+i,serverSavedAt:4,save:{modules:{user:{gold,level:[6,11,14,1][i]!,levelProgressVersion:"rhythm150-20261127"}}}}}));
it("prepares four complete formal accounts before login, with only the requested old asset and progress",()=>{
 const p=prepareAuthorizedWechatSeed(source(),1234,"wx-same");
 expect(p.totalCoins).toBe(23725);expect(p.players.map(r=>r.highestClearedLevel)).toEqual([5,10,13,0]);
 expect(p.players.map(r=>r.playerId)).toEqual(["10000002","10000003","10000004","10000005"]);
 expect(p.records.filter(r=>r.collection==="rebuild_miao_production_players")).toHaveLength(9);
 expect(p.records.filter(r=>r.collection==="rebuild_miao_production_player_profiles")).toHaveLength(4);
 expect(p.records.filter(r=>r.collection==="rebuild_miao_production_level_leaderboard")).toHaveLength(4);
 const player=p.records.find(r=>r.id==="p_10000003")!.data;
 expect(player).toMatchObject({identityHash:"2".repeat(64),assets:{coins:595,energy:10,tools:{undo:0,refresh:0,hint:0,noAd:0}},save:{highestClearedLevel:10},wallet:{version:2,revision:0,clientSeq:0,lastClientReceipt:null}});
 expect(player).not.toHaveProperty("openId");expect(player).not.toHaveProperty("legacyPlayerId");
 expect(p.records.every(r=>r.collection.includes("production"))).toBe(true);
 expect(prepareAuthorizedWechatSeed(source().reverse(),1234,"wx-same")).toEqual(p);
});
it.each(["missing-avatar","missing-nickname","wrong-app","wrong-platform","bad-gold","ambiguous-level","wrong-owner","duplicate","count"])("rejects %s before preparing any writes",fault=>{
 const s=source();
 if(fault==="missing-avatar")s[0]!.profile.avatarUrl="";
 if(fault==="missing-nickname")s[0]!.profile.nickName=" ";
 if(fault==="wrong-app")s[0]!.player.appId="another-app";
 if(fault==="wrong-platform")s[0]!.player.platform="douyin";
 if(fault==="bad-gold")s[0]!.save.save.modules.user.gold=-1;
 if(fault==="ambiguous-level")s[0]!.save.save.modules.user.level=150;
 if(fault==="wrong-owner")s[0]!.save._id="someone-else";
 if(fault==="duplicate")s[1]=s[0]!;
 if(fault==="count")s.pop();
 expect(()=>prepareAuthorizedWechatSeed(s,1234,"wx-same")).toThrow();
});
