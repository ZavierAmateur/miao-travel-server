/** Explicit offline administration. Never used by auth/login or scheduled tasks. */
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import cloudbase from '@cloudbase/js-sdk';
import {loadLoginConfig} from '../dist/auth/LoginConfig.js';
import {prepareAuthorizedWechatSeed} from '../dist/maintenance/AuthorizedWechatSeed.js';
const [sourceFile,planFile,flag]=process.argv.slice(2);
if(!sourceFile||!planFile||flag&&flag!=='--apply')throw Error('Usage: node tools/seed-authorized-wechat.mjs private-source.json private-plan.json [--apply]');
const config=loadLoginConfig();
if(config.environment!=='production'||config.driver!=='cloudbase-http')throw Error('SEED_REQUIRES_PRODUCTION_TARGET');
const raw=readFileSync(sourceFile,'utf8'),source=JSON.parse(raw),sourceHash=createHash('sha256').update(raw).digest('hex');
if(source.environment!==config.cloudEnv||source.results?.length!==4)throw Error('SEED_SOURCE_TARGET_MISMATCH');
const canonical=v=>JSON.stringify(sort(v));function sort(v){return Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;}
const planned=existsSync(planFile)?JSON.parse(readFileSync(planFile,'utf8')):{sourceHash,cloudEnv:config.cloudEnv,instance:config.instance,database:config.database,createdAt:Date.now()};
if(planned.sourceHash!==sourceHash||planned.cloudEnv!==config.cloudEnv||planned.instance!==config.instance||planned.database!==config.database)throw Error('SEED_PLAN_MISMATCH');
const plan=prepareAuthorizedWechatSeed(source.results,planned.createdAt,config.wxAppId);
if(plan.targets.collection!==config.collection||plan.targets.profilesCollection!==config.profilesCollection||plan.targets.leaderboardCollection!==config.leaderboardCollection)throw Error('SEED_COLLECTION_MISMATCH');
const allowed=new Set([config.collection,config.profilesCollection,config.leaderboardCollection]);
if(plan.records.some(r=>!allowed.has(r.collection)||!r.collection.includes('production')))throw Error('SEED_WRITE_SCOPE_INVALID');
const sdk=cloudbase.default??cloudbase,db=sdk.init({env:config.cloudEnv,region:config.region,accessKey:config.apiKey,timeout:10000}).database({instance:config.instance,database:config.database});
const check=r=>{if(r.code)throw Object.assign(Error('Database request failed'),{code:r.code});return r;};
async function get(collection,id){try{const r=check(await db.collection(collection).doc(id).get());if(!Array.isArray(r.data))throw Error('Invalid database response');return r.data[0];}catch(e){if(e.code==='DOCUMENT_NOT_FOUND')return undefined;throw e;}}
try{
 // Read-only old source verification, not a runtime link between environments.
 for(const x of source.results)for(const [name,id,expected] of [['players',x.player._id,x.player],['cloud_saves',x.player.id,x.save],['player_profiles',x.player.id,x.profile]]){
  if(canonical(await get(name,id))!==canonical(expected))throw Error('SEED_OLD_SOURCE_CHANGED');
 }
 const checks=[];
 for(const r of plan.records){const current=await get(r.collection,r.id);if(current&&canonical(current)!==canonical(r.data))throw Error('SEED_EXISTING_FORMAL_CONFLICT');checks.push({record:r,present:!!current});}
 // An unrelated pre-existing formal account means this is not the agreed empty launch target.
 for(const name of allowed){const actual=check(await db.collection(name).count()).total,known=checks.filter(x=>x.present&&x.record.collection===name).length;if(actual!==known)throw Error('SEED_UNEXPECTED_FORMAL_DATA');}
 if(!existsSync(planFile))writeFileSync(planFile,JSON.stringify({...planned,records:plan.records},null,2),{mode:0o600,flag:'wx'});
 let inserted=0;
 if(flag==='--apply'){
  for(const c of checks){if(c.present)continue;const r=c.record;check(await db.collection(r.collection).add(r.data));inserted++;}
  for(const r of plan.records)if(canonical(await get(r.collection,r.id))!==canonical(r.data))throw Error('SEED_READBACK_MISMATCH');
 }
 const result={applied:flag==='--apply',players:plan.players,totalCoins:plan.totalCoins,preparedBeforeAnyLogin:true,sourceHash,inserted,alreadyPresent:checks.filter(x=>x.present).length,records:plan.records.length,formalOnlyWrites:true};
 writeFileSync(planFile+'.result.json',JSON.stringify(result,null,2),{mode:0o600});console.log(JSON.stringify(result));process.exit(0);
}catch(e){console.log(JSON.stringify({failed:true,code:e.code??null,message:/^[A-Z_]+$/.test(e.message)?e.message:'Offline preparation failed; private plan retained'}));process.exit(1);}
