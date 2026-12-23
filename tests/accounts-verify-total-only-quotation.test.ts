import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {surveySchema} from '../server/boq/schema.js';
import {BoqRepository} from '../server/boq/repository.js';
import {CommercialRepository} from '../server/commercial/repository.js';
import {pricingSchema,quotationSchema} from '../server/commercial/schema.js';
import {OrdersRepository} from '../server/orders/repository.js';
import {orderSchema} from '../server/orders/schema.js';
import {AccountsRepository} from '../server/accounts/repository.js';

// A Tax Included quotation with the discount built into its prices saves a "Total" row and no "Net Total".
// Accounts could not verify its IPO although both amounts were the same (CHP-374, 23 December 2026).
test('Accounts can verify an IPO whether its quotation saved "Net Total" or only "Total", and never a different amount',async()=>{
 const db=await testDatabase();
 try{
  const employee=randomUUID(),manager=randomUUID(),accountant=randomUUID();
  for(const [id,role] of [[employee,'Coordinator'],[manager,'Management'],[accountant,'Accounts']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',[id,`${id}@example.test`,'Fixture','not-a-login-hash',role]);
  const boqs=new BoqRepository(db.pool),commercial=new CommercialRepository(db.pool),orders=new OrdersRepository(db.pool),accounts=new AccountsRepository(db.pool);
  const issue=async(code:string,includeDiscountInSellingPrice:boolean)=>{
   const survey=surveySchema.parse({family:'direct-product',customerId:3,siteName:'Verify '+code,siteCode:code,location:'',panelQty:0,panelWattage:'0',structure:'L1',dcMetres:'0',earth25:'0',earth6:'0',earth10:'0',inverter:'Products',batteryKwh:0,brands:{},smartMeter:false,genset:false,preparedBy:'Fixture',directProducts:[{kind:'bess',key:'6-10',qty:'2'},{kind:'item',key:'Extra Smart Meter',qty:'3'}]});
   const draft=await boqs.draft(employee,undefined,0,survey),boq=await boqs.save(employee,draft.id,draft.version,(await boqs.preview(survey)).fingerprint);
   const pricing=pricingSchema.parse({boqRevisionId:boq.id,discountMode:'Custom',discountPercent:'0',presentation:'Full Breakup',taxMode:'Tax Included',groupBessPackages:true,preparedBy:'Fixture'});
   const priced=await commercial.pricingSave(employee,pricing,(await commercial.pricingPreview(employee,pricing)).fingerprint,randomUUID());
   const input=quotationSchema.parse({pricingId:priced.id,quotedDate:'2026-10-09',validity:'7 days',proposedBy:'Fixture',discount:'5000',includeDiscountInSellingPrice});
   const quotation=await commercial.quotationSave(employee,input,(await commercial.quotationPreview(employee,input)).fingerprint,randomUUID());
   await db.pool.query("INSERT INTO coordination_events(id,quotation_id,kind,notes,created_by) VALUES($1,$2,'Submitted','Isolated fixture',$3)",[randomUUID(),quotation.id,employee]);
   const approved=await commercial.managementFinalQuotation(manager,quotation.id,'5000','Fixture approval');
   const order=orderSchema.parse({quotationId:approved.id,evidenceType:'Verbal sale confirmation',evidenceNotes:'Isolated fixture',orderDate:'2026-10-09',invoiceCompany:'Fixture',salesPerson:'Fixture',customerAccepted:true});
   const submitted=await orders.submit(employee,order,(await orders.preview(employee,order)).fingerprint,randomUUID());
   const ipo=await orders.approve(manager,submitted.id,randomUUID());await orders.sendToAccounts(employee,ipo.id);
   return ipo.id as string;
  };
  const labels=(comparison:any)=>comparison.quotation.snapshot.footer.map((row:any)=>row.label);
  const verify=(repository:AccountsRepository,id:string)=>repository.review(accountant,{id,version:0,decision:'Verified',notes:'Amounts checked',requestKey:randomUUID()});

  const separate=await issue('VERIFY-NET',false),shown=await accounts.comparison(accountant,separate);
  assert.ok(labels(shown).includes('Net Total'));assert.equal(shown.reconciles,true);

  const embedded=await issue('VERIFY-TOTAL',true),comparison=await accounts.comparison(accountant,embedded);
  assert.deepEqual(labels(comparison),['Total']);

  // The same IPO against a quotation whose Total is one rupee higher, or missing, must stay blocked.
  const withFooter=(footer:(rows:any[])=>any[])=>new AccountsRepository(new Proxy(db.pool,{get(pool,key){
   if(key!=='query'){const value=Reflect.get(pool,key);return typeof value==='function'?value.bind(pool):value;}
   return async(...args:any[])=>{
    const result=await (pool.query as any)(...args);
    if(String(args[0]).startsWith('SELECT q.id,q.number,q.snapshot'))for(const row of result.rows)row.snapshot={...row.snapshot,footer:footer(row.snapshot.footer)};
    return result;
   };
  }}));
  for(const changed of [withFooter(rows=>rows.map(row=>({...row,amount:String(Number(row.amount)+1)}))),withFooter(()=>[])]){
   assert.equal((await changed.comparison(accountant,embedded)).reconciles,false);
   await assert.rejects(verify(changed,embedded),/do not reconcile/);
  }

  assert.equal(comparison.reconciles,true);
  assert.equal((await verify(accounts,embedded)).decision,'Verified');
 }finally{await db.close();}
});
