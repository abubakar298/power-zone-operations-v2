import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {AccountsSourceRegisters} from '../server/accounts/source-registers.js';
import {awaitingInstallationRows} from '../server/accounts/awaiting-installation.js';
import {invoiceRegister,recordInvoiceEntry} from '../server/accounts/invoice-entries.js';

const list=(snapshot:any,over:any={})=>awaitingInstallationRows({boards:[{site_id:'site',snapshot:{name:'S',ipo:'IPO-1',installation:true,projectType:'ups',stage:'delivered',...snapshot}}],registerRows:[],ipoBySite:new Map(),deliveryQueue:[],submissions:[],...over});
const terms=(invoiceTerms:string)=>({ipoBySite:new Map([['site',{input:{invoiceTerms}}]])});

test('only fully delivered sites whose installation is not complete are listed',()=>{
 assert.equal(list({}).length,1);
 for(const hidden of [{stage:'received'},{stage:'awaiting'},{stage:'awaiting',partial:true,deliveries:[{partial:true}]},{completed:true},{stage:'completed'},{qc:{signoff:{date:'2026-12-20'}}},
  {installation:false},{projectType:'delivery-only'},{cancelled:true},{transferred:true},{superseded:true},{scopePending:true}])
  assert.equal(list(hidden).length,0,JSON.stringify(hidden));
});
test('the invoice note follows the saved terms and never claims an early completion invoice',()=>{
 const note=(over:any)=>list({},over)[0].deliveryInvoice;
 for(const t of ['completion','advance-received-balance-at-completion'])assert.equal(note(terms(t)),'after-installation');
 assert.equal(note({}),'after-installation');
 assert.equal(note(terms('delivery-and-completion')),'not-open');
 assert.equal(note({...terms('delivery-and-completion'),deliveryQueue:[{key:'site'}]}),'to-submit');
 assert.equal(note({...terms('delivery-and-completion'),submissions:[{milestone:'delivery',source_key:'site'}]}),'submitted');
 assert.equal(note({...terms('delivery-and-completion'),submissions:[{milestone:'completion',source_key:'site'}]}),'not-open');
});
test('a delivered UPS site is visible to Accounts, stays out of the invoice queues and cannot be invoiced; it leaves when installed or undone',async()=>{
 const db=await testDatabase();try{
  const ids:Record<string,string>={};
  for(const role of ['Admin','Accounts']){const id=ids[role]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$3,$4)',[id,id+'@example.test',role,'isolated']);}
  const row={key:'UBL:UPS:9/250',site:'Fictional UPS',ipo:'CHP-9',customer:'UBL',kind:'UPS',program:'UPS 250',installed:false,delivered:true,invoiceReferences:[]};
  await new AccountsSourceRegisters(db.pool).import(ids.Admin,{sourceDate:'2026-10-29',manifest:[{name:'Isolated UPS',sha256:'e'.repeat(64)}],registers:[{rows:[row]}],cables:{rows:[]},internet:{rows:[]},sites:{rows:[]},evidence:{rows:[],cableStageAdjustments:[]}},0);
  const site='registered-'+row.key;await db.pool.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)',[site,ids.Admin]);
  const save=(version:number,snapshot:any)=>db.pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,$2,$3,'Test','Isolated fixture',$4,$5)",[site,version,{name:row.site,ipo:row.ipo,customer:'UBL',projectType:'ups',installation:true,...snapshot},randomUUID(),ids.Admin]);
  await save(1,{stage:'delivered',deliveryDate:'2026-12-20'});
  const register=await invoiceRegister(db.pool,ids.Accounts);
  assert.deepEqual(register.awaitingInstallation.map((r:any)=>[r.key,r.deliveryDate,r.invoiceTerms,r.deliveryInvoice]),[[site,'2026-12-20','advance-received-balance-at-completion','after-installation']]);
  assert.equal(Object.values(register.submissionQueues).flat().length,0,'not counted as an invoice to submit');
  for(const milestone of ['delivery','completion'] as const)await assert.rejects(recordInvoiceEntry(db.pool,ids.Accounts,{sourceKind:'Operations',siteKey:site,sourceVersion:1,milestone,ptReference:'27-90001',entryDate:'2026-12-21',notes:'',requestKey:randomUUID()}),/changed/);
  await save(2,{stage:'awaiting'});assert.equal((await invoiceRegister(db.pool,ids.Accounts)).awaitingInstallation.length,0,'undone delivery');
  await save(3,{stage:'delivered',completed:true});assert.equal((await invoiceRegister(db.pool,ids.Accounts)).awaitingInstallation.length,0,'installed');
 }finally{await db.close();}
});
