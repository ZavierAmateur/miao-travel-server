import type {CloudBaseCollectionReference} from '../infrastructure/persistence/CloudBaseDatabase.js';
import {isMissingDocument} from '../infrastructure/persistence/CloudBaseErrors.js';
export interface ProfileDoc {nickName:string;avatarUrl:string;updatedAt:number;}
export interface ProfilesStore {get(playerId:string):Promise<ProfileDoc|undefined>;put(playerId:string,profile:ProfileDoc):Promise<void>;}
/** Rebuild profile collection contains only profile fields, never gameplay state. */
export class CloudBaseProfiles implements ProfilesStore {
 constructor(private readonly collection:CloudBaseCollectionReference){}
 async get(playerId:string):Promise<ProfileDoc|undefined>{
  try {const r=await this.collection.doc(playerId).get();const p=r.data[0] as ProfileDoc|undefined;if(!p)return undefined;
   if(typeof p.nickName!=='string'||typeof p.avatarUrl!=='string'||!Number.isSafeInteger(p.updatedAt)||p.updatedAt<0)throw new Error('PROFILE_INVALID');
   return {nickName:p.nickName,avatarUrl:p.avatarUrl,updatedAt:p.updatedAt};
  }catch(e){if(isMissingDocument(e))return undefined;throw e;}
 }
 async put(playerId:string,profile:ProfileDoc):Promise<void>{await this.collection.doc(playerId).set(profile);}
}
export class MemoryProfiles implements ProfilesStore {
 private readonly rows=new Map<string,ProfileDoc>();
 get(id:string):Promise<ProfileDoc|undefined>{const p=this.rows.get(id);return Promise.resolve(p?{...p}:undefined);}
 put(id:string,p:ProfileDoc):Promise<void>{this.rows.set(id,{...p});return Promise.resolve();}
}
