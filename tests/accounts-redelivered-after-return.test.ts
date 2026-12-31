import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmDelivery,completeUpsJob,saveDispatchPlan,workflowSiteSchema,type WorkflowSite} from '../server/operations-board/workflow.js';
import {recordDeliveryReturn} from '../server/operations-board/delivery-return.js';
import {undoDelivery} from '../server/operations-board/undo-delivery.js';
import {invoiceMilestones} from '../server/accounts/invoice-milestones.js';

// 31 Dec 2026: a site whose material was returned and delivered again never opened for invoicing, because
// Accounts looked for a time on the delivery itself. The portal saves that time on the site only.
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const file=(n:number)=>({id:uuid(n),name:n+'.jpg',mediaType:'image/jpeg'});
const files=new Map(Array.from({length:30},(_,n)=>[uuid(n),'image/jpeg']));
const plan={dispatchDate:'2026-12-05',assignments:{structure:'v',electrical:'v',earthing:'v',delivery:'v'}};
const blank=(changes:object={})=>workflowSiteSchema.parse({id:'site',name:'Site',ipo:'IPO',customer:'MBL',stage:'received',installation:true,projectType:'ups',operationsTeam:'south',...changes});
const planned=(site:WorkflowSite,now:string)=>saveDispatchPlan(site,plan as Parameters<typeof saveDispatchPlan>[1],now);
const deliver=(site:WorkflowSite,n:number,date:string,partial=false)=>confirmDelivery(site,{deliveryDate:date,signedDo:file(n),materialPhoto:file(n+1),partial},date+'T09:00:00.000Z');
const giveBack=(site:WorkflowSite,scope:'full'|'partial',date:string)=>recordDeliveryReturn(site,{scope,date,dateUnknown:false,warehouse:'Karachi',reference:'',reason:'Branch sealed'},date+'T12:00:00.000Z');
const install=(site:WorkflowSite,date:string)=>completeUpsJob(site,{date,checks:{mounting:true,electrical:true,testingTraining:true,signoff:true},evidence:file(20),stagePictures:{mounting:[file(21)],electrical:[file(22)],testingTraining:[file(23)]},acknowledgement:file(24),noVariableItemsUsed:true},date+'T15:00:00.000Z');
const milestones=(site:WorkflowSite,terms:Parameters<typeof invoiceMilestones>[2])=>invoiceMilestones('site',site,terms,files);

test('a fully returned site opens for invoicing once it is delivered again and installed',()=>{
 const first=deliver(planned(blank(),'2026-12-05T08:00:00.000Z'),1,'2026-12-06');
 const returned=giveBack(first,'full','2026-12-08');
 assert.equal(milestones(returned,'delivery').delivery,false,'nothing is delivered after a full return');
 const again=deliver(planned(returned,'2026-12-20T08:00:00.000Z'),3,'2026-12-30');
 assert.equal(milestones(again,'delivery').delivery,true);
 assert.equal(milestones(again,'completion').completion,false,'installation is still needed');
 const done=install(again,'2026-12-31');
 assert.equal(milestones(done,'completion').completion,true);
 assert.equal(milestones(done,'advance-received-balance-at-completion').completion,true);
 // The new signed DO must still be a real saved file.
 assert.equal(invoiceMilestones('site',done,'completion',new Map([...files].filter(([id])=>id!==uuid(3)))).completion,false);
 const undone=undoDelivery(again,{name:'Head',reason:'Wrong site'},'2026-12-30T10:00:00.000Z');
 assert.equal(milestones(undone,'delivery').delivery,false);
});

test('after a partial return only a delivery recorded later counts',()=>{
 const first=deliver(planned(blank(),'2026-12-05T08:00:00.000Z'),1,'2026-12-06');
 const returned=giveBack(first,'partial','2026-12-08');
 // A site wrongly marked delivered with only the deliveries from before the return stays closed.
 assert.equal(milestones({...returned,stage:'delivered',partial:false},'delivery').delivery,false);
 const again=deliver(planned(returned,'2026-12-20T08:00:00.000Z'),3,'2026-12-30');
 assert.equal(again.deliveries?.length,2);
 assert.equal(milestones(again,'delivery').delivery,true);
});

test('UBL Solar part delivery after a full return opens its delivery invoice; sites with no return are unchanged',()=>{
 const solar=blank({customer:'UBL',projectType:'solar'});
 const first=deliver(planned(solar,'2026-12-05T08:00:00.000Z'),1,'2026-12-06');
 assert.equal(milestones(first,'partial-delivery-and-completion').delivery,true);
 const again=deliver(planned(giveBack(first,'full','2026-12-08'),'2026-12-20T08:00:00.000Z'),3,'2026-12-30',true);
 assert.equal(milestones(again,'partial-delivery-and-completion').delivery,true);
 assert.equal(milestones(again,'partial-delivery-and-completion').partial,'2026-12-30');
});
