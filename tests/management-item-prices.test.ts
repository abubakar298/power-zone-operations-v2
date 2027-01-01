import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import request from 'supertest';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {digest} from '../server/auth/crypto.js';
import {testDatabase} from './database.js';
import {MastersRepository} from '../server/masters/repository.js';
import {supportRequestAllowed} from '../server/http/support-access.js';

// Owner request, 1 January 2027: Management changes an item price itself; nobody else approves it.
test('a price saved by Management applies at once, without any approval, and the old price stays in the history',async()=>{
 const origin='http://localhost:3000',db=await testDatabase();try{
  const app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:origin,DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'management-item-prices-isolated-setup-key'}));
  const ids:Record<string,string>={};
  async function as(name:string,role:string){
   const id=ids[name]=randomUUID(),token=randomBytes(32).toString('base64url'),csrf:string=randomUUID(),cookie=`pz_session=${token}`;
   await db.pool.query("INSERT INTO users(id,email,display_name,password_hash,role) VALUES($1,$2,$3,'unused',$4)",[id,`${name}@example.test`,name,role]);
   await db.pool.query("INSERT INTO auth_sessions(token_hash,user_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[digest(token),id,csrf]);
   return {get:(path:string)=>request(app).get('/api/masters'+path).set('Cookie',cookie),post:(path:string,body:object,key=csrf)=>request(app).post('/api/masters'+path).set('Origin',origin).set('Cookie',cookie).set('X-CSRF-Token',key).send(body)};
  }
  const boss=await as('boss','Management'),plain=await as('plain','Management'),others=[await as('coordinator','Coordinator'),await as('accounts','Accounts'),await as('admin','Admin')];
  await db.pool.query("INSERT INTO restricted_cost_access(user_id,granted_reason) VALUES($1,'Explicit isolated test capability')",[ids.boss]);
  const key='32A 2P MCB',list=async(user=boss)=>(await user.get('/item-prices').expect(200)).body,item=async(k=key)=>(await list()).items.find((i:any)=>i.key===k);
  const before=await item(),change={key,version:before.version,price:'1100.5',reason:'Supplier raised the price'};

  for(const user of others){await user.get('/item-prices').expect(403);await user.get('/item-prices/history?key='+encodeURIComponent(key)).expect(403);await user.post('/item-prices',change).expect(403);}
  await boss.post('/item-prices',change,'wrong').expect(403);
  for(const bad of [{price:'0'},{price:'-5'},{price:'1e3'},{price:'1.23456'},{reason:' '},{status:'Inactive'}])await boss.post('/item-prices',{...change,...bad}).expect(400);
  await boss.post('/item-prices',{...change,price:before.price}).expect(422);
  assert.equal((await item()).version,before.version);

  // One request by Management, and every new BOQ reads the new price. No approval request is made.
  await boss.post('/item-prices',change).expect(201);
  const live=(await new MastersRepository(db.pool).list()).rates.find((r:any)=>r.key===key);
  assert.deepEqual([live.rate,live.status,live.version,live.created_by],['1100.5000','Active',before.version+1,ids.boss]);
  assert.equal((await db.pool.query('SELECT count(*)::int n FROM item_price_requests')).rows[0].n,0);
  const versions=(await boss.get('/item-prices/history?key='+encodeURIComponent(key)).expect(200)).body.versions;
  assert.deepEqual([versions[0].price,versions[0].changed_by,versions[1].price],['1100.5000','boss',before.price]);assert.match(versions[0].reason,/Supplier raised the price/);
  assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE user_id=$1 AND action LIKE 'master.item-price.set:%'",[ids.boss])).rows[0].n,1);
  // A second person with the old screen open cannot overwrite it unseen.
  await boss.post('/item-prices',{...change,price:'900'}).expect(409);

  // An unconfirmed price becomes confirmed, also when the figure stays the same.
  const open=await item('AC SPD');assert.equal(open.confirmed,false);
  await boss.post('/item-prices',{key:'AC SPD',version:open.version,price:open.price,reason:'Confirmed'}).expect(201);assert.equal((await item('AC SPD')).confirmed,true);

  // Items added for quotations need no request either, but one already sent by Coordination is decided first.
  const repo=new MastersRepository(db.pool);
  await repo.createCatalogueItem(ids.coordinator,{itemId:'TEST-PRICE',commercialDescription:'Price fixture',itemGroup:'Accessories',unit:'piece',useInQuotations:true,costPrice:'100'});
  const waiting=await item('TEST-PRICE');assert.equal(waiting.awaiting,true);
  await boss.post('/item-prices',{key:'TEST-PRICE',version:waiting.version,price:'120',reason:'New price'}).expect(409);
  const pending=(await repo.pendingItemPrices(ids.boss))[0];await repo.decideItemPrice(ids.boss,pending.id,{decision:'Rejected',reason:'Too low'});
  await boss.post('/item-prices',{key:'TEST-PRICE',version:waiting.version,price:'120',reason:'New price'}).expect(201);assert.equal((await item('TEST-PRICE')).price,'120.0000');

  // Inverter and battery costs need the restricted permission; the cabinet and unused items are not in the list.
  const inverter=await item('HYB-3P-010');assert(inverter);
  const limited=await list(plain);assert(limited.restricted>0);assert(!limited.items.some((i:any)=>/^(HYB-|BAT-|CH-BMS-|CH-PCS-)/.test(i.key)));
  await plain.get('/item-prices/history?key=HYB-3P-010').expect(403);await plain.post('/item-prices',{key:'HYB-3P-010',version:inverter.version,price:'1',reason:'No permission'}).expect(403);
  assert.equal(await item('CH-CNI-125-261'),undefined);await boss.post('/item-prices',{key:'CH-CNI-125-261',version:1,price:'1',reason:'Cabinet'}).expect(422);
  assert.equal(await item('Unused - Multiple-Inverter Changeover'),undefined);
  assert.equal(supportRequestAllowed('/api/masters/item-prices','GET'),false);assert.equal(supportRequestAllowed('/api/masters/item-prices/history?key=x','GET'),false);
 }finally{await db.close();}
});
