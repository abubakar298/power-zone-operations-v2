import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './database.js';
import {OperationsBoardRepository} from '../server/operations-board/repository.js';
import {intimationSchema} from '../server/operations-board/intimations.js';
import {boardBucket,boardCounts,matchesSiteSearch} from '../web/pages/operations-board/types.js';
import {blockedDays,blockedFor} from '../shared/operations-intimation.js';

const intimation={id:'i',intimatedOn:'2026-11-28',channel:'whatsapp' as const,reason:'site-not-ready' as const,detail:'',recordedBy:'Moaz',recordedAt:'2026-11-28T10:00:00Z'};
const status=(code:number)=>(e:unknown)=>(e as {status?:number}).status===code;

test('board counts: a blocked site moves to Intimated but Blocked; other sites and Total sites are counted as before',()=>{
 const sites=[
  {id:'a',stage:'received'},{id:'b',stage:'received',intimation},{id:'c',stage:'awaiting',intimation},{id:'d',stage:'delivered',installation:true,intimation},
  {id:'e',stage:'awaiting'},{id:'f',stage:'delivered',installation:false},{id:'g',stage:'received',cancelled:true},
  // A finished or cancelled site never shows as blocked, even with an uncleared record.
  {id:'h',stage:'delivered',installation:true,completed:true,intimation},{id:'i',stage:'awaiting',cancelled:true,intimation},
 ];
 assert.deepEqual(sites.map(boardBucket),['received','intimated','intimated','intimated','awaiting','completed','cancelled','completed','cancelled']);
 assert.deepEqual(boardCounts(sites),{total:9,received:1,intimated:3,awaiting:1,completed:2,cancelled:2});
 // Without records, every count is exactly the stage count it was before this card existed.
 const plain=sites.map(({intimation:_,...s})=>s);
 assert.deepEqual(boardCounts(plain),{total:9,received:2,awaiting:2,delivered:1,completed:2,cancelled:2});
});

test('a search changes the card counts to the matching sites only; an empty search counts every site',()=>{
 const site=(id:string,ipo:string,stage:string,extra:Record<string,unknown>={})=>({id,name:'Branch '+id,ipo,stage,...extra});
 const sites=[site('a','CHP-163','received'),site('b','CHP-163','awaiting',{intimation}),site('c','CHP-163','received',{cancelled:true}),site('d','CHP-200','received'),site('e','IPO-9','awaiting',{customerPo:'POF-163-77'}),site('f','IPO-10','delivered',{installation:false,customer:'Meezan'})];
 const counts=(search:string)=>boardCounts(sites.filter(s=>matchesSiteSearch(s,search)));
 // IPO number, customer PO, customer name and site name are all searched, ignoring case.
 assert.deepEqual(counts('163'),{total:4,received:1,intimated:1,cancelled:1,awaiting:1});
 assert.deepEqual(counts('chp-200'),{total:1,received:1});
 assert.deepEqual(counts('meezan'),{total:1,completed:1});
 assert.deepEqual(counts('branch d'),{total:1,received:1});
 assert.deepEqual(counts('no such site'),{total:0});
 assert.deepEqual(counts(''),boardCounts(sites));
});

test('blocked time is counted in whole Pakistan days from the intimation date',()=>{
 const now=new Date('2026-12-01T20:00:00Z'); // 2 December in Karachi
 assert.equal(blockedDays('2026-12-02',now),0);assert.equal(blockedFor('2026-12-02',now),'Blocked since today');
 assert.equal(blockedFor('2026-12-01',now),'Blocked for 1 day');assert.equal(blockedFor('2026-11-25',now),'Blocked for 7 days');
});

test('"Other" needs a description; the request fields are strict',()=>{
 const base={requestKey:randomUUID(),intimatedOn:'2026-11-30',channel:'phone'};
 assert.equal(intimationSchema.safeParse({...base,reason:'other'}).success,false);
 assert.equal(intimationSchema.safeParse({...base,reason:'other',detail:'Bank branch closed for renovation'}).success,true);
 assert.equal(intimationSchema.safeParse({...base,reason:'site-not-ready',extra:true}).success,false);
 assert.equal(intimationSchema.safeParse({...base,reason:'not-a-reason'}).success,false);
});

test('Operations records and clears a blocker; history keeps who did each; access follows the board roles',async()=>{
 const db=await testDatabase();try{
  const users:Record<string,string>={};
  for(const [key,role,name] of [['owner','Admin','Owner'],['head','Operations','Moaz Ahsan'],['lead','Operations','Central lead'],['south','Operations','South lead'],['qc','Operations','Central QC'],['accounts','Accounts','Salaas'],['plain','Operations','No board access']]){
   users[key]=randomUUID();await db.pool.query('INSERT INTO users(id,email,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',[users[key],key+'@example.invalid',name,role,'isolated']);
  }
  for(const [key,kind,team] of [['head','head',null],['lead','lead','central'],['south','lead','south'],['qc','qc','central']] as const)await db.pool.query('INSERT INTO operations_board_access(user_id,kind,team,granted_by) VALUES($1,$2,$3,$4)',[users[key],kind,team,users.owner]);
  const repo=new OperationsBoardRepository(db.pool),site=(id:string,extra:Record<string,unknown>={})=>({id,ipo:'IPO-'+id,name:'Site '+id,stage:'received' as const,installation:true,projectType:'ups' as const,operationsTeam:'central' as const,...extra});
  await repo.importSource(users.owner,{sourceSha256:'8'.repeat(64),rows:[site('ready'),site('waiting',{stage:'awaiting',dispatchDate:'2026-11-20'}),site('done',{stage:'delivered',completed:true,deliveryDate:'2026-10-01'}),site('gone',{cancelled:true})]});
  const before=(await repo.sites(users.head)).sites.map(s=>[s.id,s.stage,s.version]);
  const input=(extra:Record<string,unknown>={})=>intimationSchema.parse({requestKey:randomUUID(),intimatedOn:'2026-11-28',channel:'whatsapp',reason:'site-not-ready',...extra});

  // Who may record: Management, the Operations head and the site's own team lead.
  await assert.rejects(repo.recordIntimation(users.qc,'ready',input()),status(403));
  await assert.rejects(repo.recordIntimation(users.south,'ready',input()),status(404));
  await assert.rejects(repo.recordIntimation(users.accounts,'ready',input()),status(403));
  await assert.rejects(repo.recordIntimation(users.plain,'ready',input()),status(403));
  await assert.rejects(repo.recordIntimation(users.head,'ready',input({intimatedOn:'2999-01-01'})),status(422));
  await assert.rejects(repo.recordIntimation(users.head,'done',input()),status(409));
  await assert.rejects(repo.recordIntimation(users.head,'gone',input()),status(409));

  const first=input(),saved=await repo.recordIntimation(users.head,'ready',first);
  assert.equal(saved.intimation?.recordedBy,'Moaz Ahsan');
  // Pressing Save twice returns the same record instead of a second one.
  assert.equal((await repo.recordIntimation(users.head,'ready',first)).intimation?.id,saved.intimation?.id);
  await assert.rejects(repo.recordIntimation(users.head,'ready',{...first,channel:'phone'}),status(409));
  await assert.rejects(repo.recordIntimation(users.lead,'ready',input()),status(409)); // one open blocker per site
  await repo.recordIntimation(users.lead,'waiting',input({reason:'other',detail:'Client building gate locked',channel:'phone'}));

  const board=(await repo.sites(users.head)).sites;
  assert.equal(board.find(s=>s.id==='ready')?.intimation?.reason,'site-not-ready');
  assert.equal(board.find(s=>s.id==='waiting')?.intimation?.detail,'Client building gate locked');
  assert.equal(board.find(s=>s.id==='done')?.intimation,undefined);
  // The site record itself is not touched: same stage and version.
  assert.deepEqual(board.map(s=>[s.id,s.stage,s.version]),before);
  assert.equal(boardCounts(board,boardBucket).intimated,2);
  // QC sees the board card; the south lead does not see central sites at all.
  assert.ok((await repo.sites(users.qc)).sites.some(s=>s.intimation));
  assert.equal((await repo.sites(users.south)).sites.length,0);
  await assert.rejects(repo.intimations(users.south,'ready'),status(404));

  // Clearing: the QC login cannot, the team lead can; the site returns to its stage.
  await assert.rejects(repo.clearIntimation(users.qc,'ready',saved.intimation!.id,{requestKey:randomUUID(),note:''}),status(403));
  const clear={requestKey:randomUUID(),note:'Site handed over by the client'};
  await repo.clearIntimation(users.lead,'ready',saved.intimation!.id,clear);
  await repo.clearIntimation(users.lead,'ready',saved.intimation!.id,clear); // repeated press
  await assert.rejects(repo.clearIntimation(users.head,'ready',saved.intimation!.id,{requestKey:randomUUID(),note:''}),status(409));
  const after=(await repo.sites(users.head)).sites;
  assert.equal(after.find(s=>s.id==='ready')?.intimation,undefined);
  assert.equal(boardBucket(after.find(s=>s.id==='ready')!),'received');

  // A new blocker can be recorded later; the history keeps both, newest first.
  await repo.recordIntimation(users.owner,'ready',input({intimatedOn:'2026-11-30',channel:'phone',reason:'client-not-available'}));
  const {history}=await repo.intimations(users.qc,'ready');
  assert.deepEqual(history.map(h=>[h.reason,h.recordedBy,h.clearedBy,h.clearNote]),[['client-not-available','Owner',null,''],['site-not-ready','Moaz Ahsan','Central lead','Site handed over by the client']]);

  // Append-only: saved records and clearances cannot be edited or deleted.
  await assert.rejects(db.pool.query("UPDATE operations_site_intimations SET reason='other'"));
  await assert.rejects(db.pool.query('DELETE FROM operations_site_intimation_clearances'));
  const audit=(await db.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'operations.board.intimation-%'")).rows[0].n;
  assert.equal(audit,4);
 }finally{await db.close();}
});
