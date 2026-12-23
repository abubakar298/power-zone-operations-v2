import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
test('dispatch document buckets show exact site evidence, scoped links and aligned compact actions',async({page})=>{
 await actors(page.request);await login(page.request);
 const rows=[{id:'new',number:'DO-LHR-100',draftId:'draft-new',warehouse:'Lahore warehouse',createdAt:'2026-11-01T08:00:00Z',parent:false,status:'awaiting',reconciliationStatus:'Usage and returns require reconciliation',sites:[{siteId:'one',name:'Partial dispatch site',customer:'UBL',ipo:'CHP-163 · 165/250',documents:[{label:'Signed DO',note:'A signed DO must be linked to this delivery.'},{label:'Variable Items Sign Off'},{label:'Acknowledgment'}]}]}, {id:'ready',number:'PDO-LHR-10',draftId:'draft-parent',warehouse:'Lahore warehouse',createdAt:'2026-10-31T08:00:00Z',parent:true,retrospective:true,status:'ready',reconciliationStatus:'Retrospective DO: gate copy waived; usage and returns require reconciliation',sites:[{siteId:'two',name:'Second site with a longer description to check primary line alignment',customer:'Meezan Bank',ipo:'CHP-222',documents:[{label:'Variable Items Sign Off',fileId:'vso',source:'qc',boardId:'two'},{label:'Acknowledgment',fileId:'ack',source:'qc',boardId:'two'}]}]}];
 rows.push({...rows[0],id:'complete',number:'DO-FULL',draftId:'draft-full',sites:[{siteId:'three',name:'Fully dispatched site',customer:'UBL',ipo:'CHP-333',documents:[{label:'Signed DO'}],dispatchComplete:true} as any]});
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'management'}}));
 await page.route('**/api/material-dispatches/intake',r=>r.fulfill({json:{warehouses:['Lahore warehouse'],sources:[{siteId:'one',siteName:'Partial dispatch site',customer:'UBL',ipo:'CHP-163',authorization:'approved-ipo-boq'},{siteId:'two',siteName:'Pool-only site',customer:'Meezan Bank',ipo:'CHP-222',authorization:'approved-ipo-boq'},{siteId:'three',siteName:'Fully dispatched site',customer:'UBL',ipo:'CHP-333',authorization:'approved-ipo-boq'}]}}));
 await page.route('**/api/procurement/store',r=>r.fulfill({json:{toReceive:[]}}));
 await page.route('**/api/inventory-reviews',r=>r.fulfill({json:{rows:[]}}));
 await page.route('**/api/material-dispatches/document-status',r=>r.fulfill({json:{rows}}));
 await page.route('**/api/material-dispatches/parent-reviewed-ledger',r=>r.fulfill({json:{groups:[]}}));
 await page.route('**/api/material-dispatches/drafts',r=>r.fulfill({json:{drafts:[]}}));
 await page.route('**/api/material-dispatches/drafts/draft-parent/reconciliation',r=>r.fulfill({json:{draft:{id:'draft-parent',version:1,snapshot:{parent:true,sites:[{siteId:'two',siteName:'Pool-only site',ipo:'CHP-222'}],lines:[]}},references:['PDO-LHR-10'],state:{version:0,status:'waiting'},history:[],reports:[],reconciliation:{ready:false,rows:[{key:'line',itemId:'CH-CBL-AC',description:'AC Cable',unit:'m',warehouseOut:'200',used:null,expectedReturn:null,verifiedWarehouseReturn:'0',remaining:null,status:'Site usage pending'}]},management:true}}));
 await page.route('**/api/material-dispatches/drafts/draft-parent/return-ledger',r=>r.fulfill({json:{draft:{id:'draft-parent',version:1,snapshot:{parent:true,warehouse:'Lahore warehouse',sites:[],lines:[]}},references:['PDO-LHR-10'],state:{version:0,status:'waiting'},history:[],reports:[],dispatch:{receipts:[]},reconciliation:{ready:false,rows:[{key:'line',itemId:'CH-CBL-AC',description:'AC Cable',unit:'m',warehouseOut:'200',used:null,expectedReturn:null,verifiedWarehouseReturn:'0',remaining:null,status:'QC usage pending'}]}}}));
 await page.goto('/inventory');
 const buckets=page.locator('.inventory-dashboard-buckets');
 await buckets.getByRole('button').filter({hasText:'Upcoming Projects'}).click();await expect(buckets.getByRole('button').filter({hasText:'Upcoming Projects'}).locator('strong')).toHaveText('2');await expect(page.getByRole('cell',{name:'Partial delivery',exact:true})).toHaveCount(2);await expect(page.getByRole('cell',{name:'Fully dispatched site UBL'})).toHaveCount(0);
 await buckets.getByRole('button').filter({hasText:'Dispatched — Awaiting QC'}).click();
 await expect(page.getByRole('cell',{name:/DO-LHR-100 Individual delivery Lahore warehouse 2026-11-01/})).toBeVisible();
 await expect(buckets.getByRole('button').filter({hasText:'Dispatched — Awaiting QC'}).locator('strong')).toHaveText('2');
 await expect(page.getByRole('button',{name:'View return ledger',exact:true})).toHaveCount(0);
 await buckets.getByRole('button').filter({hasText:'Material Returns & Reconciliation'}).click();
 await page.getByRole('button',{name:'View documents',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByText('Uploaded by QC',{exact:true})).toHaveCount(1);
 let downloads=0;page.on('download',()=>downloads++);await page.route('**/api/material-dispatches/document-status/ready/evidence/vso',r=>r.fulfill({contentType:'image/png',headers:{'Content-Disposition':'attachment; filename=original.png'},body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6i8AAAAASUVORK5CYII=','base64')}));await page.getByRole('button',{name:'Variable Items Sign Off',exact:true}).click();await expect(page.getByRole('img',{name:'Variable Items Sign Off',exact:true})).toBeVisible();await expect(page.getByRole('img',{name:'Variable Items Sign Off',exact:true})).toHaveJSProperty('naturalWidth',1);expect(downloads).toBe(0);await page.getByRole('dialog',{name:'Variable Items Sign Off',exact:true}).getByRole('button',{name:'Close record',exact:true}).click();
 await expect(page.getByText(/Only a signed return approved by the Inventory head credits stock/)).toBeVisible();await expect(page.getByText('Retrospective · gate copy waived',{exact:true})).toBeVisible();
 const actions=page.locator('.dispatch-document-list tbody .ob-actions button');const firstAction=await actions.nth(0).boundingBox(),secondAction=await actions.nth(1).boundingBox();expect(Math.abs(firstAction!.y-secondAction!.y)).toBeLessThan(2);
 const cells=page.locator('.dispatch-document-list tbody tr').first().locator('td');
 for(let i=0;i<await cells.count();i++)await expect(cells.nth(i)).toHaveCSS('vertical-align','top');
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:'../inventory-document-buckets-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:'../inventory-document-buckets-mobile.png',fullPage:true});
 const width=await page.evaluate(()=>({body:document.body.scrollWidth,screen:innerWidth}));expect(width.body).toBeLessThanOrEqual(width.screen);
 await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();await expect(page.getByRole('dialog')).not.toBeVisible();await expect(page.getByRole('button',{name:'View documents',exact:true})).toBeFocused();await page.getByRole('button',{name:'View documents',exact:true}).click();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();
 await page.getByRole('button',{name:'View return ledger',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('Material returns & reconciliation');await expect(page.getByRole('dialog')).toContainText('200');await expect(page.getByRole('button',{name:'Site use & reconciliation',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Warehouse dispatch & returns',exact:true})).toHaveCount(0);
});
test('old individual reconciliation bookmarks show only an archived notice and never load manual forms',async({page})=>{
 await actors(page.request);await login(page.request);let reads=0;
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'management'}}));
 await page.route('**/api/material-dispatches/drafts/*/site-usage',r=>{reads++;return r.fulfill({json:{}});});
 await page.goto('/inventory/materials/issued-preparation/usage');await expect(page.getByRole('heading',{name:'This reconciliation page has been archived',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Site use & reconciliation',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Warehouse dispatch & returns',exact:true})).toHaveCount(0);expect(reads).toBe(0);
});
test('one site row includes multiple partial DOs while a mixed Parent DO splits sites by their own evidence',async({page})=>{
 await actors(page.request);await login(page.request);
 const good={siteId:'a',registeredSiteId:'site-a',name:'First site',customer:'UBL',ipo:'CHP-SHARED',documents:[{label:'Variable Items Sign Off',fileId:'a-vso',source:'qc'},{label:'Acknowledgment',fileId:'a-ack',source:'qc'}]};
 const missing={...good,siteId:'b',registeredSiteId:'site-b',name:'Second site',documents:[{label:'Variable Items Sign Off'},{label:'Acknowledgment'}]};
 const base={id:'pool',number:'PDO-TEST',draftId:'draft-pool',warehouse:'Lahore warehouse',createdAt:'2026-11-01T08:00:00Z',parent:true,status:'awaiting',reconciliationStatus:'Usage and returns require reconciliation',sites:[good,missing]};
 const partial={...base,id:'partial',number:'DO-PARTIAL',draftId:'draft-partial',parent:false,createdAt:'2026-11-02T08:00:00Z',sites:[{...missing,documents:[{label:'Signed DO',fileId:'b-do',source:'qc'}]}]};
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'management'}}));await page.route('**/api/material-dispatches/intake',r=>r.fulfill({json:{warehouses:['Lahore warehouse'],sources:[]}}));await page.route('**/api/procurement/store',r=>r.fulfill({json:{toReceive:[]}}));await page.route('**/api/inventory-reviews',r=>r.fulfill({json:{rows:[]}}));await page.route('**/api/material-dispatches/document-status',r=>r.fulfill({json:{rows:[base,partial,{...base,id:'direct-a',number:'DO-DIRECT-A',draftId:'draft-direct-a',parent:false,sites:[good]}]}}));
 await page.goto('/inventory');const buckets=page.locator('.inventory-dashboard-buckets');const waiting=buckets.getByRole('button').filter({hasText:'Dispatched — Awaiting QC'}),ready=buckets.getByRole('button').filter({hasText:'Material Returns & Reconciliation'});await expect(waiting.locator('strong')).toHaveText('1');await expect(ready.locator('strong')).toHaveText('1');await waiting.click();const list=page.locator('.dispatch-document-list');await expect(list.locator('tbody tr')).toHaveCount(1);await expect(list).toContainText('Second site');await expect(list).toContainText('PDO-TEST');await expect(list).toContainText('DO-PARTIAL');
 await list.getByRole('searchbox').fill('DO-PARTIAL');await expect(list.locator('tbody tr')).toHaveCount(1);await list.getByRole('button',{name:'View documents',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog).toContainText('PDO-TEST');await expect(dialog).toContainText('DO-PARTIAL');await expect(dialog).not.toContainText('First site');await expect(dialog.getByRole('button',{name:'Signed DO',exact:true})).toBeVisible();await dialog.getByRole('button',{name:'Close',exact:true}).click();await ready.click();await expect(list.locator('tbody tr')).toHaveCount(1);await expect(list).toContainText('First site');await expect(list).not.toContainText('Second site');await list.getByRole('button',{name:'View documents',exact:true}).click();await expect(dialog.getByRole('button',{name:'Variable Items Sign Off',exact:true})).toHaveCount(1);await expect(dialog).toContainText('PDO-TEST');await expect(dialog).toContainText('DO-DIRECT-A');await expect(dialog).not.toContainText('Acknowledgment');await dialog.getByRole('button',{name:'Close',exact:true}).click();await expect(list.getByRole('button',{name:'View return ledger',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Open individual site ledger',exact:true})).toHaveCount(0);
});

test('QC saved usage after VSO upload moves only that Parent site to ready on automatic refresh without requiring acknowledgment',async({page})=>{
 await actors(page.request);await login(page.request);let uploaded=false,recorded=false;
 const base={id:'pool',number:'PDO-AUTO',draftId:'draft-auto',warehouse:'Lahore warehouse',createdAt:'2026-11-01T08:00:00Z',parent:true,status:'awaiting',reconciliationStatus:'Usage pending'};
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'management'}}));await page.route('**/api/material-dispatches/intake',r=>r.fulfill({json:{warehouses:['Lahore warehouse'],sources:[]}}));await page.route('**/api/procurement/store',r=>r.fulfill({json:{toReceive:[]}}));await page.route('**/api/inventory-reviews',r=>r.fulfill({json:{rows:[]}}));
 await page.route('**/api/material-dispatches/document-status',r=>r.fulfill({json:{rows:[{...base,sites:[{siteId:'a',usageReady:recorded,name:'Uploaded site',customer:'UBL',ipo:'CHP-163',documents:[{label:'Variable Items Sign Off',...(uploaded?{fileId:'vso-a',source:'qc'}:{})},{label:'Acknowledgment'}]},{siteId:'b',name:'Other partial site',customer:'UBL',ipo:'CHP-163',documents:[{label:'Variable Items Sign Off'}]}]}]}}));
 await page.goto('/inventory');const buckets=page.locator('.inventory-dashboard-buckets');const waiting=buckets.getByRole('button').filter({hasText:'Dispatched — Awaiting QC'}),ready=buckets.getByRole('button').filter({hasText:'Material Returns & Reconciliation'});await expect(waiting.locator('strong')).toHaveText('2');await expect(ready.locator('strong')).toHaveText('0');uploaded=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(waiting.locator('strong')).toHaveText('2');await expect(ready.locator('strong')).toHaveText('0');recorded=true;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(waiting.locator('strong')).toHaveText('1');await expect(ready.locator('strong')).toHaveText('1');await ready.click();await expect(page.locator('.dispatch-document-list')).toContainText('Uploaded site');await expect(page.locator('.dispatch-document-list')).not.toContainText('Other partial site');await expect(page.locator('.dispatch-document-list')).not.toContainText('Acknowledgment');
});

test('removed trips show on both DOs and reach Inventory returns with primary cells top aligned',async({page})=>{
 await actors(page.request);await login(page.request);
 const note='Removed by Operations · return the issued material';
 const cancelled={siteId:'cancelled',name:'Postponed site',customer:'UBL',ipo:'CHP-A',usageReady:false,removedByOperations:true,usageNote:note,documents:[]};
 const other={siteId:'other',name:'Delivered site',customer:'UBL',ipo:'CHP-B',usageReady:true,documents:[]};
 const dispatch={id:'individual',number:'DO-TRIP',draftId:'individual-draft',warehouse:'Lahore warehouse',createdAt:'2026-11-02T08:00:00Z',parent:false,status:'ready',sites:[cancelled]};
 const parent={...dispatch,id:'parent',number:'PDO-TRIP',draftId:'parent-draft',parent:true,sites:[cancelled,other]};
 await page.route('**/api/material-dispatches/access',r=>r.fulfill({json:{kind:'management'}}));
 await page.route('**/api/material-dispatches/intake',r=>r.fulfill({json:{warehouses:['Lahore warehouse'],sources:[]}}));
 await page.route('**/api/procurement/store',r=>r.fulfill({json:{toReceive:[]}}));
 await page.route('**/api/inventory-reviews',r=>r.fulfill({json:{rows:[]}}));
 await page.route('**/api/material-dispatches/document-status',r=>r.fulfill({json:{rows:[dispatch,parent]}}));
 const getLedger=(isParent:boolean)=>({
  draft:{id:isParent?parent.draftId:dispatch.draftId,version:1,snapshot:{parent:isParent,warehouse:dispatch.warehouse,sites:[{siteId:'cancelled',siteName:'Postponed site'}]}},
  references:[isParent?parent.number:dispatch.number],state:{version:0,status:'waiting'},reports:[],dispatch:{receipts:[]},
  siteRemovals:[{dispatchId:isParent?parent.id:dispatch.id,number:isParent?parent.number:dispatch.number,siteId:'cancelled',batchNumber:'TEST-BATCH'}],
  reconciliation:{ready:false,rows:[{key:'cable',itemId:'CH-CBL-TEST',description:'Cable',unit:'m',warehouseOut:'8',used:'2',removedSiteIds:['cancelled'],expectedReturn:'6',verifiedWarehouseReturn:'0',remaining:'6',status:'Unused quantity needs accounting'}]},
 });
 await page.route('**/api/material-dispatches/drafts/individual-draft/return-ledger',r=>r.fulfill({json:getLedger(false)}));
 await page.route('**/api/material-dispatches/drafts/parent-draft/return-ledger',r=>r.fulfill({json:getLedger(true)}));
 let deletion:any;
 await page.route('**/api/material-dispatches/drafts/individual-draft/returns',r=>r.fulfill({json:{canApprove:true,submissions:[],returnedDos:[{id:dispatch.id,number:dispatch.number,blocker:null}]}}));
 await page.route('**/api/material-dispatches/drafts/parent-draft/returns',r=>r.fulfill({json:{canApprove:false,submissions:[],returnedDos:[{id:parent.id,number:parent.number,blocker:'some of its material is not back in the warehouse yet'}]}}));
 await page.route('**/api/material-dispatches/issued/individual/delete-returned',r=>{deletion=r.request().postDataJSON();return r.fulfill({json:{id:dispatch.id,number:dispatch.number,deleted:true}});});
 await page.goto('/inventory');
 const buckets=page.locator('.inventory-dashboard-buckets');
 await expect(buckets.getByRole('button',{name:/Dispatched — Awaiting QC/}).locator('strong')).toHaveText('0');
 await buckets.getByRole('button',{name:/Material Returns & Reconciliation/}).click();
 const table=page.locator('.dispatch-document-list table');
 const delayed=table.getByRole('row',{name:/Postponed site/});
 const delivered=table.getByRole('row',{name:/Delivered site/});
 await expect(delayed.getByText(note,{exact:true})).toHaveCount(2);
 await expect(delivered.getByText(note,{exact:true})).toHaveCount(0);
 for(const row of [delayed,delivered]){
  const name=await row.locator('td').nth(1).locator('strong').boundingBox();
  const reference=await row.locator('td').nth(2).locator('strong').first().boundingBox();
  expect(Math.abs(name!.y-reference!.y)).toBeLessThan(2);
 }
 await delayed.getByRole('button',{name:'View return ledger'}).click();
 const ledger=page.getByRole('dialog');
 await expect(ledger.getByText(note+' · TEST-BATCH',{exact:true})).toBeVisible();
 await ledger.getByRole('button',{name:'Delete DO-TRIP'}).click();await expect(ledger.getByText('Enter the reason for deleting this DO.')).toBeVisible();expect(deletion).toBeUndefined();
 await ledger.getByLabel('Reason for deleting the DO').fill('Site delayed; material is back');
 const size=page.viewportSize();await page.setViewportSize({width:390,height:844});const remove=ledger.getByRole('button',{name:'Delete DO-TRIP'});await remove.scrollIntoViewIfNeeded();expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(44);await page.screenshot({path:test.info().outputPath('delete-do-phone.png')});await page.setViewportSize(size!);await remove.scrollIntoViewIfNeeded();await page.screenshot({path:test.info().outputPath('delete-do-desktop.png')});
 await remove.click();await expect.poll(()=>deletion?.reason).toBe('Site delayed; material is back');
 // The reason clears once the deletion is saved; switching sooner asks about unsaved changes and stays on this DO.
 await expect(ledger.getByLabel('Reason for deleting the DO')).toHaveValue('');
 await ledger.getByLabel('Issued material ledger').selectOption(parent.draftId);
 await expect(ledger.getByText(/PDO-TRIP cannot be deleted yet: some of its material/)).toBeVisible();await expect(ledger.getByRole('button',{name:'Delete PDO-TRIP'})).toHaveCount(0);
 await expect(ledger.getByRole('heading',{name:'PDO-TRIP'})).toBeVisible();
 await expect(ledger.getByText('This site: Removed from trip')).toBeVisible();
 await expect(ledger.getByRole('button',{name:'Close Parent DO'})).toBeDisabled();
});
