import {afterEach,expect,it} from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {MemoryPlayers} from '../src/db/players.js';
import {buildLoginApp} from '../src/loginApp.js';
import type {FastifyInstance} from 'fastify';
const apps:FastifyInstance[]=[];afterEach(async()=>{await Promise.all(apps.splice(0).map(app=>app.close()));});
it('login writes a typed player document separately from the same-playerId identity mapping',async()=>{
 const players=new MemoryPlayers();const app=await buildLoginApp({players,jwtSecret:'document-kind-test-only-abcdefghijklmnopqrstuvwxyz',providers:{wechat:{platform:'wechat',appId:'kind-test',resolve:()=>Promise.resolve({openId:'owner'})}}});apps.push(app);
 const result=await app.inject({method:'POST',url:'/v1/auth/login',payload:{platform:'wechat',code:'fresh'}});expect(result.statusCode).toBe(200);const {playerId}=result.json<{playerId:string}>();expect(await players.getById('p_'+playerId)).toMatchObject({kind:'player',playerId});
});
for(const file of ['scripts/check-assets-read.ts','scripts/check-energy-start.ts','scripts/check-assets-latency.ts','scripts/check-login-identity.ts'])it(file+' playerId field lookup cannot select an identity mapping even when it appears first',()=>{
 const source=fs.readFileSync(file,'utf8'),tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);const filters:ts.ObjectLiteralExpression[]=[];
 function visit(node:ts.Node){if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='where'){const arg=node.arguments[0];if(arg&&ts.isObjectLiteralExpression(arg)&&arg.properties.some(p=>p.name?.getText(tree)==='playerId'))filters.push(arg);}ts.forEachChild(node,visit);}visit(tree);expect(filters).toHaveLength(1);
 const playerId='90000001';const rows=[{_id:'i_fixture',kind:'identity',playerId,platform:'wechat'},{_id:'p_'+playerId,kind:'player',playerId,platform:'wechat'}];
 const query=vm.runInNewContext('('+filters[0]!.getText(tree)+')',{playerId}) as Record<string,unknown>;const selected=rows.filter(row=>Object.entries(query).every(([k,v])=>row[k as keyof typeof row]===v));expect(selected.map(row=>row._id)).toEqual(['p_90000001']);
});
