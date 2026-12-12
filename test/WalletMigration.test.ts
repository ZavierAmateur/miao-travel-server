import {WalletService,parseIntent} from '../src/domain/gold/WalletService.js';
import {it,expect} from 'vitest';
import cloudbase from '@cloudbase/js-sdk';
import type {CloudBaseCollectionReference,CloudBaseDatabase} from '../src/infrastructure/persistence/CloudBaseDatabase.js';
import * as store from '../src/db/players.js';
import * as migration from '../src/domain/gold/CoinBalance.js';

it('merges old counters once, dry runs without writing, and removes only obsolete nested keys',async()=>{
 const players=new store.MemoryPlayers(),id='p_10000002';
 await players.create({_id:id,kind:'player',platform:'wechat',playerId:'10000002',appId:'wx',openId:'test',createdAt:1,lastLoginAt:2,
  assets:{coins:170,adminCoinsDelta:-50,coinsTarget:180,energy:3,energyMax:10,energyRecoverAt:42},rewards:{sevenSign:{progress:1,lastDate:'2026-12-10',firstSevenGot:false,coins:100}},save:{highestClearedLevel:17}});
 const original=await players.getById(id);
 expect(await migration.migratePlayerWallet(players,id,true)).toMatchObject({status:'planned',coins:220});
 expect(await players.getById(id)).toEqual(original);
 expect(await migration.migratePlayerWallet(players,id,false)).toMatchObject({status:'migrated',coins:220});
 const row=await players.getById(id);
 expect(row?.assets).toEqual({coins:220,energy:3,energyMax:10,energyRecoverAt:42});
 expect(row?.rewards?.sevenSign).toEqual({progress:1,lastDate:'2026-12-10',firstSevenGot:false});
 expect(row?.wallet).toMatchObject({legacyImport:{handledTarget:180}});
 expect(row?.save).toEqual({highestClearedLevel:17});
 expect(await migration.migratePlayerWallet(players,id,false)).toMatchObject({status:'already-v2'});
 expect(await players.getById(id)).toEqual(row);
});


it('quarantines invalid balances, invalid energy, unknown wallet versions and incomplete sign-in history',()=>{
 const base:store.PlayerDoc={_id:'p_10000002',kind:'player',platform:'wechat',playerId:'10000002',appId:'wx',openId:'test',createdAt:1,lastLoginAt:1};
 const assets={coins:100,energy:9,energyMax:10,energyRecoverAt:99};
 for(const bad of [
   {assets:{...assets,adminCoinsDelta:-101}},{assets:{...assets,coinsTarget:99}},{assets:{...assets,coins:100000000}},
   {assets:{...assets,energy:12}},{assets,wallet:{version:3}},{assets,rewards:{sevenSign:{progress:'oops',coins:5}}},
 ])expect(()=>migration.planWalletMigration({...base,...bad})).toThrow();
});

it('encodes an atomic SDK update with nested removals and whole-object replacement',async()=>{
 // Intercept the SDK transport before update. The real query/patch serializers still run.
 const db=cloudbase.init({env:'wallet-offline-fixture',region:'ap-shanghai',accessKey:'offline-fixture'}).database() as CloudBaseDatabase;
 const row:store.PlayerDoc={_id:'p_10000002',kind:'player',platform:'wechat',playerId:'10000002',appId:'wx',openId:'fixture',createdAt:1,lastLoginAt:1,
   assets:{coins:20,energy:10,energyMax:10,energyRecoverAt:0,coinsTarget:25,adminCoinsDelta:-2},
   rewards:{sevenSign:{progress:1,lastDate:'2026-12-10',firstSevenGot:false,coins:10}}};
 let encoded: {query:string;data:string}|undefined;
 const collection={doc:()=>({get:()=>Promise.resolve({data:[row]})}),where(filter:object){
   const query=db.collection('wallet_offline').where(filter);
   Object.assign(query,{_request:{send:(_action:string,params:{query:string;data:string})=>{
     encoded=params;return Promise.resolve({data:{updated:1}});
   }}});
   return query;
 }} as unknown as CloudBaseCollectionReference;
 const players=new store.CloudBasePlayers(collection,db.command.exists!(false),db.command);
 expect(await migration.migratePlayerWallet(players,row._id,false)).toMatchObject({status:'migrated',coins:28});
 expect(JSON.parse(encoded!.data)).toMatchObject({$unset:{'assets.coinsTarget':'','assets.adminCoinsDelta':'','rewards.sevenSign.coins':''},
   $set:{'assets.coins':{$numberInt:'28'},wallet:{version:{$numberInt:'2'},lastClientReceipt:null}}});
 expect(JSON.parse(encoded!.query)).toMatchObject({kind:'player',platform:'wechat',wallet:{$exists:false},assets:{$eq:{coins:{$numberInt:'20'}}}});
});

it('preserves ambiguous legacy claims after combined ordinary and sign-in earnings reached the cap',async()=>{
 const players=new store.MemoryPlayers(),id='p_10000002';
 await players.create({_id:id,kind:'player',platform:'wechat',playerId:'10000002',appId:'wx',openId:'fixture',createdAt:1,lastLoginAt:1,
   assets:{coins:99999899,adminCoinsDelta:-200,energy:10,energyMax:10,energyRecoverAt:0},
   rewards:{sevenSign:{progress:1,lastDate:'2026-12-10',firstSevenGot:false,coins:100}}});
 expect(await migration.migratePlayerWallet(players,id,false)).toMatchObject({coins:99999799});
 const migrated=await players.getById(id);
 expect(migrated?.wallet).toMatchObject({legacyImport:{handledTarget:99999899,capUncertain:true}});
 const request=parseIntent({kind:'legacy',seq:1,opId:'coin-1-legacy-v1',legacy:{base:99999849,unsynced:150}});
 await expect(new WalletService(players).apply(id,'wechat',request)).rejects.toThrow('WALLET_LEGACY_REVIEW_REQUIRED');
 expect(await players.getById(id)).toEqual(migrated);
});
