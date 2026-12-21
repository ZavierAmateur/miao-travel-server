import {isDeepStrictEqual} from "node:util";
import {resetProgress,validSave} from '../domain/progress/ProgressService.js';
import {createHash} from 'node:crypto';
import type {LoginPlatform} from '../auth/IdentityProvider.js';
import type {PlayerDoc, PlayerProgress, PlayersStore} from '../db/players.js';
import type {AdminAuditRepository} from '../domain/admin/AdminRepositories.js';
import {recover, validAssets} from '../domain/energy/EnergyService.js';
import {MAX_COINS, record, requireWallet, safeCount} from '../domain/gold/WalletModel.js';
import {WalletService} from '../domain/gold/WalletService.js';
import {canonicalAdminPlayer} from './RebuildAdminPlayers.js';
import {RebuildAdminAssets, RebuildAssetAdjustmentError} from './RebuildAdminAssets.js';

const assetFields = ['coins','energy','undo','refresh','hint','noAd'] as const;
const fields = [...assetFields,'currentLevel'] as const;
type Field = typeof fields[number];
type Values = Partial<Record<Field,number>>;
interface Edit {
  opId:string;
  changes:Values;
  expected:{adminRevision:number;walletRevision:number;values:Values};
}
interface Actor {adminUserId:string;requestId:string;ip:string}
interface Receipt extends Actor {input:Edit;before:Values;after:Values;createdAt:number}
const limit = 32;
const error = (status:400|404|409, code:string, message:string) => new RebuildAssetAdjustmentError(status,code,message);
const stale = () => error(409,'ADMIN_PLAYER_DATA_CONFLICT','用户数据已变化，请刷新后重新编辑');
const conflict = () => error(409,'ADMIN_PLAYER_OPERATION_CONFLICT','该操作编号已用于其他编辑');
const auditId = (id:string, opId:string) => createHash('sha256').update('player.data.edit:'+id+':'+opId).digest('hex').slice(0,32);
const sameKeys = (value:Record<string,unknown>, keys:readonly string[]) => Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));
const maximum = (field:Field) => field==='coins'?MAX_COINS:field==='energy'?10:field==='currentLevel'?150:9999;
export function parsePlayerDataEdit(raw:unknown):Edit {
  const invalid = () => {throw error(400,'ADMIN_REQUEST_INVALID','用户数据参数无效');};
  if(!record(raw) || !sameKeys(raw,['opId','changes','expected']))return invalid();
  const {opId,changes,expected}=raw;
  if(typeof opId!=='string' || !/^[0-9a-zA-Z-]{8,64}$/.test(opId) || !record(changes) || !record(expected)
    || !sameKeys(expected,['adminRevision','walletRevision','values']) || !safeCount(expected.adminRevision) || !safeCount(expected.walletRevision)
    || !record(expected.values) || !sameKeys(expected.values,Object.keys(changes)) || !Object.keys(changes).length)return invalid();
  const normalized:Values={}, original:Values={};
  if(Object.keys(changes).some(k=>!fields.includes(k as Field)))return invalid();
  for(const field of fields){
    if(!Object.hasOwn(changes,field))continue;
    const next=changes[field], before=expected.values[field];
    if(!safeCount(next) || next>maximum(field) || !safeCount(before) || before>maximum(field)
      || field==='currentLevel' && (next<1 || before<1) || (next===before && !(field==='currentLevel' && next===1)))return invalid();
    normalized[field]=next;original[field]=before;
  }
  return {opId,changes:normalized,expected:{adminRevision:expected.adminRevision,walletRevision:expected.walletRevision,values:original}};
}

/** Target values are committed with one player CAS; ordinary campaign sync remains monotone. */
export class RebuildAdminPlayerData {
  private readonly planner:RebuildAdminAssets;
  private readonly wallet:WalletService;
  constructor(private readonly players:PlayersStore,private readonly audits:AdminAuditRepository,private readonly now:()=>number){
    this.planner=new RebuildAdminAssets(players,audits,now);this.wallet=new WalletService(players,now);
  }
  private async player(id:string,platform:LoginPlatform|undefined){
    const row=canonicalAdminPlayer(await this.players.getById('p_'+id));
    if(!row || row.playerId!==id || platform && row.platform!==platform)throw error(404,'PLAYER_NOT_FOUND','玩家不存在');
    return row;
  }
  async edit(id:string,platform:LoginPlatform|undefined,input:Edit,actor:Actor){
    for(let attempt=0;attempt<5;attempt++){
      const row=await this.player(id,platform),rawHistory=row.adminDataOps??[];
      if(!Array.isArray(rawHistory) || rawHistory.length>limit)throw Error('ADMIN_DATA_OPERATIONS_INVALID');
      const history=rawHistory as Receipt[];
      const prior=history.find(r=>r.input.opId===input.opId);
      if(prior)return this.replay(row,prior,input,actor);
      if(await this.audits.has(auditId(id,input.opId))){
        // Another identical request may have committed after our first player read.
        const current=await this.player(id,platform);
        const committed=(current.adminDataOps as Receipt[]|undefined)?.find(r=>r.input.opId===input.opId);
        if(!committed)throw conflict();
        return this.replay(current,committed,input,actor);
      }
      const createdAt=this.now(),before:Record<string,unknown>={kind:row.kind,playerId:row.playerId,platform:row.platform,adminDataOps:row.adminDataOps};
      const patch:Record<string,unknown>={},original:Values={};
      const keys=assetFields.filter(k=>input.changes[k]!==undefined);
      let coinDelta=0;
      if(keys.length){
        requireWallet(row);
        if(!validAssets(row.assets))throw Error('ADMIN_PLAYER_ASSETS_INVALID');
        if((row.assets.adminRevision??0)!==input.expected.adminRevision)throw stale();
        const projected=recover(row.assets,createdAt);
        const plans=keys.map(asset=>{
          const value=asset==='coins'?row.assets.coins:asset==='energy'?projected.energy:row.assets.tools?.[asset]??0;
          if(value!==input.expected.values[asset] || asset==='coins' && row.wallet.revision!==input.expected.walletRevision)throw stale();
          original[asset]=value;
          return {asset,plan:this.planner.prepare(row,row.assets,{asset,delta:input.changes[asset]!-value,opId:input.opId,
            reason:'编辑用户数据',expectedRevision:input.expected.adminRevision},createdAt)};
        });
        for(const {plan} of plans){Object.assign(before,plan.before);Object.assign(patch,plan.patch);}
        // Each plan reads the same original row. Preserve the requested energy and every tool target.
        const energyPlan=plans.find(p=>p.asset==='energy');
        if(energyPlan){
          patch['assets.energy']=input.changes.energy;
          patch['assets.energyRecoverAt']=energyPlan.plan.patch['assets.energyRecoverAt']??row.assets.energyRecoverAt;
        }
        for(const key of ['undo','refresh','hint','noAd'] as const){
          if(input.changes[key]===undefined)continue;
          if(record(patch['assets.tools']))patch['assets.tools'][key]=input.changes[key];
          else patch['assets.tools.'+key]=input.changes[key];
        }
        coinDelta=input.changes.coins===undefined?0:input.changes.coins-row.assets.coins;
      }
      if(input.changes.currentLevel!==undefined){
        const save=row.save as PlayerProgress|undefined;
        if(save!==undefined && !validSave(save))throw Error('ADMIN_SAVE_INVALID');
        const current=Math.min((save?.highestClearedLevel??0)+1,150);
        const target=input.changes.currentLevel;
        if(input.expected.values.currentLevel!==current && (target!==current || target===1))throw stale();
        original.currentLevel=current;
        if(target<current || target===1){
          const reset=resetProgress(save,target-1,createdAt);
          if(save===undefined){before.save=undefined;patch.save=reset;}
          else{
            before['save.highestClearedLevel']=save.highestClearedLevel;
            before['save.saveUpdatedAt']=save.saveUpdatedAt;
            patch['save.highestClearedLevel']=reset.highestClearedLevel;
            patch['save.saveUpdatedAt']=reset.saveUpdatedAt;
            patch['save.progressRevision']=reset.progressRevision;
          }
        }else if(target>current){
          const next={highestClearedLevel:input.changes.currentLevel-1,saveUpdatedAt:Math.max(createdAt,save?.saveUpdatedAt??0)};
          if(save===undefined){before.save=undefined;patch.save=next;}
          else{before['save.highestClearedLevel']=save.highestClearedLevel;before['save.saveUpdatedAt']=save.saveUpdatedAt;
            patch['save.highestClearedLevel']=next.highestClearedLevel;patch['save.saveUpdatedAt']=next.saveUpdatedAt;}
        }
      }
      const receipt:Receipt={input,...actor,before:original,after:input.changes,createdAt};
      const oldest=history.length===limit?history[0] as Receipt:undefined;
      if(oldest && !await this.audits.has(auditId(id,oldest.input.opId)))await this.audit(id,oldest);
      patch.adminDataOps=[...history,receipt].slice(-limit);
      const applied=input.changes.coins!==undefined?await this.wallet.change(row,{delta:coinDelta,before,patch})
        :await this.players.updateRewardFieldsIfUnchanged(row._id,before,patch);
      if(applied){
        await this.audit(id,receipt);return {row:await this.player(id,row.platform),alreadyApplied:false};
      }
    }
    throw stale();
  }
  private async replay(row:PlayerDoc,receipt:Receipt,input:Edit,actor:Actor){
    if(receipt.adminUserId!==actor.adminUserId || !isDeepStrictEqual(receipt.input,input))throw conflict();
    await this.audit(row.playerId,receipt);return {row,alreadyApplied:true};
  }
  private audit(id:string,r:Receipt){
    const metadata:Record<string,string|number|boolean>={opId:r.input.opId};
    for(const key of fields)if(r.after[key]!==undefined){metadata['before.'+key]=r.before[key]!;metadata['after.'+key]=r.after[key]!;}
    return this.audits.append({id:auditId(id,r.input.opId),adminUserId:r.adminUserId,action:'player.data.edit',requestId:r.requestId,ip:r.ip,
      createdAt:r.createdAt,targetPlayerId:id,reason:'编辑用户数据',metadata});
  }
}
