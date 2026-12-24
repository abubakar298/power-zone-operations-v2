import {test,expect,type Page} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

// Replacements register: Coordination records, the Operations head decides, Inventory sends or Coordination links the new job.
const shot=async(page:Page,name:string)=>{if(process.env.PZ_SHOTS)await page.screenshot({path:`${process.env.PZ_SHOTS}/${name}.png`,fullPage:true});};
const all={create:true,decide:true,linkJob:true,closeReturn:true};
const base={version:1,kind:null,stage:'check',site:{id:'old',name:'Walton Road Branch',ipo:'CHP-345',customer:'UBL',completedOn:'2025-03-10'},device:'12 kW inverter',quantity:1,fault:'Does not start, burnt smell',reportedOn:'2026-12-20',reportedBy:'Atif',createdAt:'2026-12-20T09:00:00Z',cause:'',serial:'',photos:[],warranty:null,job:null};
const id=(n:number)=>`00000000-0000-4000-8000-00000000000${n}`;
const rows=()=>[
 {...base,id:id(3),reference:'REP-3'},
 {...base,id:id(2),reference:'REP-2',kind:'warranty',stage:'send',version:2,site:{...base.site,id:'b',name:'Gari Pani Road Branch',ipo:'CHP-163 · 151/250'},device:'Lithium battery',cause:'Cell failure',serial:'BT-7781'},
 {...base,id:id(1),reference:'REP-1',kind:'paid',stage:'progress',version:3,site:{...base.site,id:'c',name:'Jia Bagga Plant',ipo:'CHP-301',customer:'Meezan'},device:'Smart meter',cause:'Water damage',job:{siteId:'new',name:'Jia Bagga Plant',ipo:'CHP-410',cancelled:false}},
];
async function register(page:Page,access=all){
 let list:any[]=rows();const sent:any[]=[];
 await page.route('**/api/replacements**',r=>r.fulfill({json:{access,requests:list}}));
 await page.route('**/api/replacements/**',r=>{
  const path=new URL(r.request().url()).pathname.split('/api/replacements/')[1];
  if(path==='sites')return r.fulfill({json:{sites:[{id:'old',name:'Walton Road Branch',ipo:'CHP-345',customer:'UBL',completedOn:'2025-03-10'},{id:'z',name:'Sukho Branch',ipo:'CHP-200',customer:'UBL',completedOn:'2024-01-05'}]}});
  if(path.endsWith('/jobs'))return r.fulfill({json:{jobs:[{id:'new',name:'Walton Road Branch',ipo:'CHP-411',customer:'UBL',completedOn:null}]}});
  if(path.endsWith('/files'))return r.fulfill({status:201,json:{id:id(9),name:'burnt.pdf',mediaType:'application/pdf'}});
  const item=list.find(v=>path.startsWith(v.id));
  if(path.endsWith('/steps')){const b=r.request().postDataJSON();sent.push(b);Object.assign(item,{version:item.version+1},b.action==='decide'?{kind:b.kind,cause:b.cause,serial:b.serial,stage:b.kind==='paid'?'job':'send'}:b.action==='link-job'?{stage:'progress',job:{siteId:'new',name:'Walton Road Branch',ipo:'CHP-411',cancelled:false}}:{stage:'cancelled'});}
  return r.fulfill({json:{access,request:item,history:[{version:1,action:'reported',data:{},at:item.createdAt,by:'Atif'}]}});
 });
 await page.route(/\/api\/replacements$/,r=>{if(r.request().method()!=='POST')return r.fallback();const b=r.request().postDataJSON();sent.push(b);const made={...base,id:id(4),reference:'REP-4',device:b.device,fault:b.fault,...(b.kind?{kind:b.kind,cause:b.fault,serial:b.serial,stage:b.kind==='paid'?'job':'send',version:2}:{})};list=[made,...list];return r.fulfill({status:201,json:{access,request:made,history:[{version:1,action:'reported',data:{},at:made.createdAt,by:'Atif'}]}});});
 return sent;
}
const noSidewaysPage=async(page:Page)=>expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

test('Coordination records a failed device, and a paid one is decided and linked to its new job',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');const sent=await register(page);
 await page.goto('/dashboard');await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Replacements',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Replacements',exact:true})).toHaveCount(1);await expect(page.getByRole('row')).toHaveCount(4);await expect(page.getByRole('button',{name:'Direct PO',exact:true})).toHaveCount(0);await shot(page,'1-list');
 await page.getByRole('button',{name:'To send 1'}).click();await expect(page.getByRole('row')).toHaveCount(2);await page.getByRole('button',{name:'All 3'}).click();
 await page.getByRole('button',{name:'New replacement',exact:true}).click();
 await page.getByLabel('Original site',{exact:true}).fill('walton');await page.getByRole('option').click();
 await page.getByLabel('Failed device',{exact:true}).fill('12 kW inverter');await page.getByLabel('Fault',{exact:true}).fill('Does not start');
 await page.getByRole('button',{name:'Save replacement',exact:true}).click();await expect(page.getByText('REP-4 saved')).toBeVisible();
 expect(sent[0]).toMatchObject({siteId:'old',device:'12 kW inverter',quantity:1,photoIds:[]});
 await page.getByRole('button',{name:'Paid',exact:true}).click();await page.getByLabel('Cause of the fault',{exact:true}).fill('Burnt by a voltage surge');
 await page.locator('input[type=file]').first().setInputFiles({name:'burnt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7')});await expect(page.getByText('burnt.pdf').first()).toBeVisible();await shot(page,'3-decide');
 await page.getByRole('button',{name:'Save decision',exact:true}).click();await expect(page.getByRole('heading',{name:'New job',exact:true})).toBeVisible();
 expect(sent[1]).toMatchObject({action:'decide',kind:'paid',photoIds:[id(9)]});
 await page.getByLabel('New job',{exact:true}).fill('411');await page.getByRole('option').click();await shot(page,'4-link');await page.getByRole('button',{name:'Link new job',exact:true}).click();
 await expect(page.getByText('CHP-411')).toBeVisible();expect(sent[2]).toMatchObject({action:'link-job',siteId:'new'});await shot(page,'5-linked');
 await page.locator('main .pz-back-button').click();await expect(page.getByRole('row')).toHaveCount(5);
});

test('Coordination chooses Warranty while recording, without a second step',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');const sent=await register(page);
 await page.goto('/dashboard#workspace=replacements');await page.getByRole('button',{name:'New replacement',exact:true}).click();
 await page.getByLabel('Original site',{exact:true}).fill('walton');await page.getByRole('option').click();
 await page.getByLabel('Failed device',{exact:true}).fill('12 kW inverter');await page.getByLabel('Fault',{exact:true}).fill('Does not start');
 await page.getByRole('button',{name:'Warranty (free)',exact:true}).click();
 await page.getByRole('button',{name:'Save replacement',exact:true}).click();await expect(page.getByText('Attach a photo of the failed device.')).toBeVisible();expect(sent).toHaveLength(0);
 await page.locator('input[type=file]').first().setInputFiles({name:'burnt.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7')});await expect(page.getByText('burnt.pdf').first()).toBeVisible();
 await expect(page.getByText('Attach a photo of the failed device.')).toHaveCount(0);await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(400);await shot(page,'2-new');
 await page.getByRole('button',{name:'Save replacement',exact:true}).click();await expect(page.getByText('Waiting for Inventory to send the device.')).toBeVisible();expect(sent[0]).toMatchObject({kind:'warranty',photoIds:[id(9)]});
});

test('a login without the right sees no decision or new button; the list fits a phone',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');await register(page,{create:false,decide:false,linkJob:false,closeReturn:false});
 await page.setViewportSize({width:360,height:740});await page.goto('/dashboard#workspace=replacements');
 await expect(page.getByRole('button',{name:'Open REP-3',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'New replacement'})).toHaveCount(0);await noSidewaysPage(page);await shot(page,'6-phone');
 await page.getByRole('button',{name:'Open REP-3',exact:true}).click();await expect(page.getByText('Waiting for the decision.')).toBeVisible();await noSidewaysPage(page);
});

test('Operations sees the label on a replacement job and the replacements of the finished site',async({page})=>{
 await actors(page.request);await login(page.request);await register(page);
 const site=(sid:string,name:string,ipo:string,extra:object)=>({id:sid,name,customer:'UBL',ipo,installation:true,projectType:'ups',operationsTeam:'central',dispatchDate:'2026-12-01',version:2,history:[],blockers:[],planning:{},documents:[],deliveries:[],stage:'awaiting',...extra});
 const sites=[site('new','Walton Road Branch','CHP-411',{replacementOf:'Replacement of CHP-345 · Walton Road Branch'}),site('old','Walton Road Branch','CHP-345',{stage:'completed',completed:true,qcJob:{date:'2025-03-10'}})];
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites,access:{kind:'head',team:null,name:'Moaz Ahsan'}}}));
 for(const s of sites){await page.route('**/api/operations-board/sites/'+s.id,r=>r.fulfill({json:s}));await page.route(`**/api/operations-board/sites/${s.id}/delivery-dispatches`,r=>r.fulfill({json:{dispatches:[],ownDocument:true}}));}
 await page.goto('/operations/sites');await expect(page.getByText('Replacement of CHP-345')).toHaveCount(1);await shot(page,'7-sites');
 await page.getByRole('button',{name:'Original sites',exact:true}).click();await expect(page.getByText('Replacement of CHP-345')).toHaveCount(0);await page.getByRole('button',{name:'Open site',exact:true}).first().click();
 await expect(page.getByRole('heading',{name:'Replacements',exact:true})).toBeVisible();await shot(page,'8-old-site');
 await page.getByRole('button',{name:'Open REP-3',exact:true}).click();await expect(page).toHaveURL(/\/operations\/replacements/);await expect(page.getByRole('heading',{name:/REP-3/})).toBeVisible();
});

test('Inventory prepares a warranty replacement and the case carries its request',async({page})=>{
 await actors(page.request);await login(page.request,'inventory-release@example.test');await register(page,{create:false,decide:false,linkJob:false,closeReturn:true});
 const warehouse='Lahore warehouse',line='11111111-1111-4111-8111-111111111111',original={id:'22222222-2222-4222-8222-222222222222',number:'CPZ-DO-26-0132',warehouse,sites:[{siteId:'s',siteName:'Gari Pani Road Branch',ipo:'CHP-163'}],lines:[{line_key:line,item_id:'CH-BAT-1',unit:'No.',description:'Lithium battery',quantity:'2',siteIds:['s']}]};let body:any;
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'dispatcher',warehouses:[warehouse]}}));
 const stock={authority:{source_sha256:'c'.repeat(64),version:1,state:'active'},positions:[]};
 await page.route('**/api/inventory-replacements/**',r=>{const path=new URL(r.request().url()).pathname;if(path.endsWith('/access'))return r.fulfill({json:{enabled:true,kind:'dispatcher',issueWarehouses:[warehouse],readWarehouses:[warehouse]}});if(path.endsWith('/intake'))return r.fulfill({json:{originals:[original],stock}});if(path.endsWith('/stock'))return r.fulfill({json:stock});if(r.request().method()==='GET')return r.fulfill({json:{cases:[]}});body=r.request().postDataJSON();return r.fulfill({status:422,json:{error:'Captured'}});});
 await page.goto('/inventory/replacements');await expect(page.getByRole('heading',{name:'Warranty replacements to send'})).toBeVisible();await shot(page,'9-inventory');
 await page.getByRole('button',{name:'Prepare REP-2',exact:true}).click();await expect(page.getByLabel('Warranty replacement',{exact:true})).toHaveValue(id(2));
 await page.getByLabel('Original DO',{exact:true}).fill('0132');await page.locator('.original-do-results').getByRole('option').first().click();
 await page.getByLabel('Final item from original DO',{exact:true}).fill('CH-BAT-1');await page.locator('.original-do-results').getByRole('option').first().click();await expect(page.getByLabel('Quantity',{exact:true})).toHaveValue('1');await shot(page,'10-inventory-new');
 await page.getByRole('button',{name:/Open case/}).click();
 await expect.poll(()=>(body?.cases?.[0]??body)?.replacementRequestId).toBe(id(2));expect((body.cases?.[0]??body).quantity).toBe('1');
});
