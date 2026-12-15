import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {commandSchema} from '../server/operations-board/schema.js';

/** A site's first DO and a later DO from the same preparation (a variation/remaining-material DO) are both
 * offered as the delivery's "Dispatched DO", as Material Usage already lists them. The later DO may still
 * be waiting for its signed warehouse gate copy: QC records delivery against it all the same. */
test('the delivery DO list offers every DO issued for the site, including a later variation DO',async()=>{
 const db=await testDatabase();try{
  const owner=randomUUID(),qc=randomUUID();
  for(const [id,role] of [[owner,'Admin'],[qc,'Operations']])await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,id+'@example.test',role,role,'isolated']);
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'qc','central',$2)",[qc,owner]);
  const repo=new OperationsBoardRepository(db.pool);
  await repo.importSource(owner,{sourceSha256:'b'.repeat(64),rows:['site'].map(id=>({id,ipo:'CHP-1 · '+id,name:'Test site',stage:'awaiting' as const,installation:true,projectType:'ups' as const,operationsTeam:'central' as const,dispatchDate:'2026-12-05'}))});
  const source='f'.repeat(64),checksum='c'.repeat(64),warehouse='Lahore warehouse',draftId=randomUUID();
  const snapshot={kind:'variable',warehouse,sites:[{siteId:randomUUID(),registeredSiteId:'site',siteName:'Test site',ipo:'CHP-1'}],lines:[]};
  await db.pool.query("INSERT INTO inventory_warehouse_sources(source_sha256,catalogue_sha256,metadata,content_fingerprint,created_by) VALUES($1,$2,'{}',$2,$3) ON CONFLICT DO NOTHING",[source,checksum,owner]);
  await db.pool.query('INSERT INTO inventory_material_drafts(id,created_by) VALUES($1,$2)',[draftId,owner]);
  await db.pool.query('INSERT INTO inventory_material_draft_versions(draft_id,version,snapshot,request_key,request_fingerprint,created_by) VALUES($1,1,$2,$3,$4,$5)',[draftId,snapshot,randomUUID(),checksum,owner]);
  const issue=async(number:string,at:string)=>{const id=randomUUID();await db.pool.query('INSERT INTO inventory_material_dispatches(id,number,draft_id,draft_version,source_sha256,warehouse,snapshot,request_key,request_fingerprint,created_by,created_at) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10)',[id,number,draftId,source,warehouse,snapshot,randomUUID(),checksum,owner,at]);return id;};
  const first=await issue('TEST-DO-FIRST','2026-12-01T00:00:00Z'),variation=await issue('TEST-DO-VARIATION','2026-12-10T00:00:00Z');
  // The variation DO's signed gate copy is not uploaded yet.
  await db.pool.query("INSERT INTO inventory_signed_dispatch_pending(document_kind,document_id,warehouse,source_sha256,authority_version,movements,created_by) VALUES('dispatch',$1,$2,$3,1,'[]',$4)",[variation,warehouse,source,owner]);

  const listed=await repo.deliveryDispatches(qc,'site');
  assert.deepEqual(listed.dispatches.map(d=>d.number).sort(),['TEST-DO-FIRST','TEST-DO-VARIATION']);
  assert.equal(listed.ownDocument,true);

  const files=async()=>({signedDoId:(await repo.upload(qc,'site',{filename:'do.jpeg',mediaType:'image/jpeg',base64:Buffer.from([255,216,255,0]).toString('base64')})).id,
   materialPhotoId:(await repo.upload(qc,'site',{filename:'photo.png',mediaType:'image/png',base64:Buffer.from([137,80,78,71,13,10,26,10,1]).toString('base64')})).id});
  const deliver=async(dispatchId:string|undefined,partial:boolean)=>repo.command(qc,'site',commandSchema.parse({action:'delivery',version:(await repo.site(owner,'site')).version,requestKey:randomUUID(),deliveryDate:'2026-12-11',...(dispatchId?{dispatchId}:{}),partial,...await files()}));
  await assert.rejects(deliver(undefined,true),/Select the dispatched DO/,'A DO must still be chosen.');
  await assert.rejects(deliver(randomUUID(),true),/actually dispatched DO for this exact site/,'A DO of another site is still refused.');
  await deliver(first,true);
  await assert.rejects(deliver(first,false),/already linked to a delivery/,'The first DO keeps its one-delivery rule.');
  const saved=await deliver(variation,false);
  assert.deepEqual(saved.deliveries?.map((d:{dispatchId?:string})=>d.dispatchId),[first,variation]);
  assert.equal(saved.stage,'delivered');
 }finally{await db.close();}
});
