import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {NotificationsRepository} from '../server/notifications/repository.js';

// Owner request, 14 December 2026: Management is told when an item price waits for approval; the coordinator
// is told the decision. Notification text never carries the price.
test('Management is notified of item prices awaiting approval and the coordinator of the decision',async()=>{
 const db=await testDatabase();try{
 const coordinator=randomUUID(),management=randomUUID(),inventory=randomUUID();
 for(const [id,role] of [[coordinator,'Coordinator'],[management,'Management'],[inventory,'Inventory']])await db.pool.query('INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,$4,$3)',[id,id+'@example.test',role,'not-a-login-hash']);
 await db.pool.query("UPDATE notification_settings SET activated_at=now()-interval '1 day'");
 const repo=new MastersRepository(db.pool),notices=new NotificationsRepository(db.pool);
 const mine=async(user:string,kind:string)=>(await db.pool.query('SELECT * FROM notifications WHERE user_id=$1 AND kind=$2 ORDER BY created_at',[user,kind])).rows;

 await repo.createCatalogueItem(coordinator,{itemId:'TEST-NOTIFY-1',commercialDescription:'Notification fixture item',itemGroup:'Services',unit:'LS',itemType:'Service',useInQuotations:true,costPrice:'98765'});
 await notices.sync();
 const [asked]=await mine(management,'Item price approval required');
 assert.ok(asked,'Management receives the approval request');
 assert.equal(asked.actionable,true);assert.equal(asked.target.target,'dashboard');assert.equal(asked.resolved_at,null);
 assert.match(asked.reference,/TEST-NOTIFY-1 \| Notification fixture item \| Buying price sent for approval \| Requested by Coordinator/);
 assert.doesNotMatch(asked.reference,/98765|98,765/,'no price in the notification');
 assert.equal((await mine(coordinator,'Item price approval required')).length,0,'not sent back to the requester');
 assert.equal((await mine(inventory,'Item price approval required')).length,0);

 const request=(await repo.list()).priceRequests.find((r:any)=>r.key==='TEST-NOTIFY-1');
 await repo.decideItemPrice(management,request.id,{decision:'Rejected',reason:'Check the supplier quote'});
 await notices.sync();
 assert.notEqual((await mine(management,'Item price approval required'))[0].resolved_at,null,'resolved once decided');
 const [rejected]=await mine(coordinator,'Item price rejected');
 assert.equal(rejected.actionable,false);assert.equal(rejected.target.target,'masters');
 assert.match(rejected.reference,/Rejected: Check the supplier quote/);

 const again=await repo.requestItemPrice(coordinator,{key:'TEST-NOTIFY-1',version:1,price:'90000'});
 await notices.sync();
 assert.equal((await mine(management,'Item price approval required')).filter((n:any)=>n.resolved_at===null).length,1,'the corrected price notifies again');
 await repo.decideItemPrice(management,again.id,{decision:'Approved'});
 await notices.sync();
 const [approved]=await mine(coordinator,'Item price approved');
 assert.match(approved.reference,/Approved: the item can be used in quotations/);
 assert.equal((await mine(management,'Item price approval required')).filter((n:any)=>n.resolved_at===null).length,0);
 }finally{await db.close();}
});
