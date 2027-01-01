import {test} from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {createApp} from '../server/app.js';
import {readConfig} from '../server/config.js';
import {hashPassword} from '../server/auth/crypto.js';

const origin='http://localhost:3000',password='management-team-passphrase';
test('Management adds people and changes their role or access, never an Admin account',async()=>{
 const db=await testDatabase();try{
  const app=createApp(db.pool,readConfig({NODE_ENV:'test',APP_ORIGIN:origin,DATABASE_URL:db.url,ADMIN_SETUP_TOKEN:'management-team-isolated-setup-key-1234'}));
  const hash=await hashPassword(password),add=async(name:string,role:string)=>{const id=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[id,`${name}@example.test`,name,role,hash]);return id;};
  const admin=await add('admin','Admin'),boss=await add('boss','Management'),peer=await add('peer','Management'),coordinator=await add('coordinator','Coordinator'),head=await add('head','Operations'),issuer=await add('issuer','Inventory');
  await db.pool.query("INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,'head',NULL,$2)",[head,admin]);
  await db.pool.query("INSERT INTO inventory_material_access(user_id,warehouse,capability,granted_by) VALUES($1,'Fixture Lahore','dispatcher',$2)",[issuer,admin]);
  async function signIn(name:string){const r=await request(app).post('/api/auth/login').set('Origin',origin).send({email:`${name}@example.test`,password}).expect(200);const cookie=r.headers['set-cookie'][0].split(';')[0],csrf=r.body.csrfToken;
   return {get:(path:string)=>request(app).get('/api'+path).set('Cookie',cookie),post:(path:string,body:object)=>request(app).post('/api'+path).set('Origin',origin).set('Cookie',cookie).set('X-CSRF-Token',csrf).send(body)};}
  const management=await signIn('boss'),staff=await signIn('coordinator');
  const change=(id:string,body:object)=>management.post('/accounts/users/'+id,{password,...body});
  const role=async(id:string)=>(await db.pool.query('SELECT role,active FROM users WHERE id=$1',[id])).rows[0];
  const board=async(id:string)=>(await db.pool.query('SELECT kind,team FROM operations_board_access WHERE user_id=$1',[id])).rows;
  const extra=async(id:string)=>(await db.pool.query('SELECT team FROM operations_board_qc_regions WHERE user_id=$1',[id])).rows.map(r=>r.team);

  // Other roles stay out; Management reads the list and the warehouses, but not the email invitations.
  await staff.get('/accounts').expect(403);await staff.post('/accounts/create',{}).expect(403);
  assert.equal((await management.get('/accounts').expect(200)).body.users.length,6);
  assert.deepEqual((await management.get('/accounts/access-options').expect(200)).body.warehouses,['Fixture Lahore']);
  await management.post('/accounts/invite',{email:'x@example.test',role:'Coordinator',password}).expect(403);
  await management.post(`/accounts/invitations/${randomUUID()}/revoke`,{password}).expect(403);

  // Adding a person needs Management's own password, and never makes an Admin.
  const person={displayName:'New Person',email:'new@example.test',role:'Coordinator',newPassword:password,confirmPassword:password,password};
  await management.post('/accounts/create',{...person,password:'wrong'}).expect(403);
  await management.post('/accounts/create',{...person,role:'Admin'}).expect(403);
  const created=(await management.post('/accounts/create',person).expect(201)).body.account.id;
  assert.equal((await db.pool.query("SELECT count(*)::int n FROM audit_log WHERE action='account.created.by_management' AND user_id=$1 AND target_user_id=$2",[boss,created])).rows[0].n,1);

  // Role and access of an existing person; the person is signed out.
  await change(coordinator,{role:'Operations',scopedAccess:{kind:'QC',region:'central'},qcRegion:{team:'south',enabled:true}}).expect(200);
  await staff.get('/auth/session').expect(401);
  assert.deepEqual([await role(coordinator),await board(coordinator),await extra(coordinator)],[{role:'Operations',active:true},[{kind:'qc',team:'central'}],['south']]);
  // Same region again keeps the extra region; another region or duty starts clean.
  await change(coordinator,{role:'Operations',scopedAccess:{kind:'QC',region:'central'}}).expect(200);assert.deepEqual(await extra(coordinator),['south']);
  await change(coordinator,{role:'Operations',scopedAccess:{kind:'Operations Lead',region:'south'}}).expect(200);
  assert.deepEqual([await board(coordinator),await extra(coordinator)],[[{kind:'lead',team:'south'}],[]]);
  await change(coordinator,{role:'Inventory',scopedAccess:{kind:'Storekeeper',warehouses:['Nowhere']}}).expect(422);
  assert.equal((await role(coordinator)).role,'Operations');
  await change(coordinator,{role:'Inventory',scopedAccess:{kind:'Storekeeper',warehouses:['Fixture Lahore']}}).expect(200);
  assert.deepEqual((await db.pool.query('SELECT warehouse,capability FROM inventory_material_access WHERE user_id=$1',[coordinator])).rows,[{warehouse:'Fixture Lahore',capability:'storekeeper'}]);
  await change(coordinator,{role:'Accounts',scopedAccess:{kind:'QC',region:'south'}}).expect(422);
  await change(coordinator,{role:'Accounts',password:'wrong'}).expect(403);

  // Admin accounts, Management's own account and the two duties no screen can give back.
  await change(admin,{active:false}).expect(403);await change(admin,{role:'Employee'}).expect(403);await change(peer,{role:'Admin'}).expect(403);
  await change(boss,{role:'Admin'}).expect(403);await change(boss,{active:false}).expect(409);await change(boss,{role:'Employee'}).expect(409);
  await change(head,{role:'Accounts'}).expect(409);await change(head,{role:'Operations',scopedAccess:{kind:'QC',region:'south'}}).expect(409);await change(issuer,{role:'Design'}).expect(409);
  assert.deepEqual([await role(admin),await role(boss),await role(peer),(await role(head)).role,(await role(issuer)).role,await board(head)],[{role:'Admin',active:true},{role:'Management',active:true},{role:'Management',active:true},'Operations','Inventory',[{kind:'head',team:null}]]);
  await change(created,{active:false}).expect(200);assert.equal((await role(created)).active,false);
  await change(created,{active:true}).expect(200);assert.equal((await role(created)).active,true);
 }finally{await db.close();}
});
