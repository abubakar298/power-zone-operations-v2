import {test,expect,type Page} from '@playwright/test';
import {actors,login,seedQuote} from './release-fixtures.js';

// Users' report, 22 Dec 2026: staff could not finish some work on Android phones. These checks do the work
// with a finger on a small Android phone: menu, list buttons, item change, file upload, and no sideways page.
test.use({viewport:{width:360,height:740},hasTouch:true,isMobile:true});

const toggle=(page:Page)=>page.getByRole('button',{name:'Toggle navigation',exact:true}).filter({visible:true});
/** The page is scrolled down, as it is after reading a list; the opened menu must still be on the screen. */
async function menuOpensInView(page:Page,item:string){
 await toggle(page).waitFor();
 await page.evaluate(()=>{document.body.style.minHeight='3000px';scrollTo(0,900);});
 await toggle(page).tap();
 const link=page.locator('aside').getByRole('button',{name:item}).first();
 await expect(link).toBeInViewport({ratio:1});
 await page.evaluate(()=>{document.body.style.minHeight='';});
}
async function noSidewaysPage(page:Page,screen:string){
 const extra=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
 expect(extra,`${screen} is wider than the screen`).toBeLessThanOrEqual(1);
}
const site=(i:number)=>({id:'phone-'+i,name:'Gari Pani Road Commercial Centre, Abbottabad',customer:'UBL',ipo:`CHP-163 · ${i}/250`,installation:true,projectType:'ups',operationsTeam:'central',dispatchDate:'2026-12-01',version:2,history:[],blockers:[],planningBatches:[],accounts:[],documents:[],deliveries:[],stage:'awaiting'});
async function board(page:Page){
 const sites=[1,2,3].map(site);
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites,access:{kind:'head',team:null,name:'Moaz Ahsan'}}}));
 await page.route('**/api/operations-board/sites/phone-1',r=>r.fulfill({json:sites[0]}));
 await page.route('**/api/operations-board/sites/phone-1/delivery-dispatches',r=>r.fulfill({json:{dispatches:[],ownDocument:true}}));
}

test('the menu opens on the screen after scrolling, in every department',async({page})=>{
 await actors(page.request);
 for(const [email,path,item] of [['coordinator-release@example.test','/dashboard','Workspace'],['accounts-release@example.test','/dashboard','IPOs Received'],['management-release@example.test','/dashboard','Control Centre'],['design-release@example.test','/dashboard','Workspace'],['admin@example.test','/operations/sites','Site updates'],['admin@example.test','/inventory/stock','Stock Position']]){
  await login(page.request,email);await page.goto('about:blank');await page.goto(path);
  await menuOpensInView(page,item);
  await noSidewaysPage(page,`${email} ${path}`);
 }
});

test('phone held sideways: every Operations menu item can be reached',async({page})=>{
 await actors(page.request);await login(page.request);await board(page);
 await page.setViewportSize({width:740,height:360});await page.goto('/operations/sites');
 await toggle(page).tap();
 const last=page.getByRole('navigation',{name:'Operations workspace'}).getByRole('button').last();
 await last.scrollIntoViewIfNeeded();await expect(last).toBeInViewport({ratio:1});await last.tap();
 await expect(last).toBeHidden();
});

test('list buttons are in view without swiping, on phone and tablet',async({page})=>{
 const headers=await actors(page.request);void headers;
 await seedQuote(page.request,await login(page.request,'coordinator-release@example.test'),'PHONE-1');
 for(const size of [{width:360,height:740},{width:768,height:1024}]){
  await page.setViewportSize(size);
  await login(page.request,'coordinator-release@example.test');await page.goto('about:blank');await page.goto('/dashboard');
  await page.locator('.stage-card').filter({hasText:'Design Review'}).tap();
  const review=page.getByRole('button',{name:'Review',exact:true}).first();await review.waitFor();
  const box=(await review.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width);
  await noSidewaysPage(page,'Design Review');
  await login(page.request);await board(page);await page.goto('/operations/sites');
  const open=page.getByRole('button',{name:'Open site',exact:true}).first();await open.waitFor();
  const edge=(await open.boundingBox())!;expect(edge.x+edge.width).toBeLessThanOrEqual(size.width);
  await noSidewaysPage(page,'Site updates');
  await open.tap();await expect(page.getByRole('heading',{name:/Gari Pani Road/})).toBeVisible();
  await page.unrouteAll({behavior:'ignoreErrors'});
 }
});

test('a delivery photo that Android gives without a file type is uploaded with the right type',async({page})=>{
 await actors(page.request);await login(page.request);await board(page);
 let sent:{filename:string;mediaType:string}|undefined;
 await page.route('**/api/operations-board/sites/phone-1/files',r=>{if(r.request().method()==='GET')return r.fulfill({json:{files:[]}});sent=r.request().postDataJSON();return r.fulfill({json:{id:'f1',name:sent!.filename,mediaType:sent!.mediaType}});});
 await page.goto('/operations/sites/phone-1');await page.getByRole('button',{name:'Record delivery',exact:true}).tap();
 await page.locator('input[type=file]').first().evaluate((input:HTMLInputElement)=>{
  const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([0xff,0xd8,0xff,0xe0,1,2,3,4])],'IMG_20261222.heic',{type:''}));
  input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
 });
 await expect.poll(()=>sent).toMatchObject({filename:'IMG_20261222.heic',mediaType:'image/heic'});
 await expect(page.getByText('IMG_20261222.heic').first()).toBeVisible();
});

test('Inventory changes a DO item with a tap on its button',async({page})=>{
 await actors(page.request);await login(page.request);
 const id='11111111-1111-4111-8111-111111111112',draftId='22222222-2222-4222-8222-222222222223',siteId='33333333-3333-4333-8333-333333333334';
 const source={sourceKind:'store-boq',basisId:draftId,basisVersion:1,siteId,siteName:'Phone test site',ipo:'SIM-PHONE',customer:'Fixture customer',installation:true,items:[]};
 const row=(n:number,itemId:string,description:string)=>({key:'66666666-6666-4666-8666-66666666666'+n,itemId,description,unit:'Nos',out:'1',sites:[siteId],fixedGroup:'bess'});
 const catalogue=[['CH-BAT-HV-05 KW','HV battery'],['CH-BMS-HV','HV BMS'],['CH-DB Box 14x20','DB Box 14x20']].map(([itemId,description])=>({itemId,description,units:['Nos']}));
 await page.route('**/api/material-dispatches/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/material-dispatches','');
  if(path==='/access')return route.fulfill({json:{kind:'management'}});
  if(path==='/intake')return route.fulfill({json:{sources:[source],catalogue,warehouses:['Lahore warehouse']}});
  if(path==='/site-plans/'+id)return route.fulfill({json:{id,version:1,variableSupply:'single-site',fixed:{id:draftId,version:1,snapshot:{kind:'fixed',parent:false,warehouse:'Lahore warehouse',sites:[source],lines:[row(1,'CH-BAT-HV-05 KW','HV battery')],transport:{issuedTo:'Team',vehicle:'Van',driver:'Driver',driverIdentity:''}}},variable:{snapshot:{lines:[]}}}});
  if(path==='/stock')return route.fulfill({json:{positions:[]}});
  if(path==='/transport-choices')return route.fulfill({json:{choices:[]}});
  if(path==='/site-plans/'+id+'/issued')return route.fulfill({json:{dispatches:[]}});
  if(path.endsWith('/movements'))return route.fulfill({json:{dispatches:[],receipts:[],lines:[]}});
  return route.fulfill({json:{versions:[],files:[]}});
 });
 await page.goto('/inventory/materials/'+id);
 const fixed=page.getByRole('region',{name:'Fixed material issuance',exact:true});
 await fixed.getByRole('button',{name:'Change item CH-BAT-HV-05 KW',exact:true}).tap();
 const search=page.getByRole('searchbox',{name:'Search inventory item ID or name',exact:true});await expect(search).toBeInViewport();
 await search.fill('BMS');await page.getByRole('option',{name:/CH-BMS-HV/}).tap();
 await expect(fixed.locator('strong.issue-boq-item-id',{hasText:'CH-BMS-HV'})).toBeVisible();
 await noSidewaysPage(page,'Material issuance');
});

test('a form with a wide table does not make the whole page slide sideways',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 await page.goto('/dashboard');await page.getByRole('button',{name:'Direct PO',exact:true}).first().tap();
 await page.getByLabel('Customer',{exact:true}).selectOption('5');
 await page.getByRole('button',{name:'Enter a batch',exact:true}).tap();
 await page.getByRole('button',{name:'Add site',exact:true}).tap();
 await expect(page.getByLabel('Site 2 name',{exact:true})).toBeAttached();
 await noSidewaysPage(page,'Direct PO batch');
 await page.getByRole('button',{name:'Prepare batch for review',exact:true}).tap({trial:true});
});
