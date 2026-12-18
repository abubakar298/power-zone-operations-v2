import {test,expect,type Page} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// User request, 18 Dec 2026: Margala's signed DO was recorded on I8 Blue Area, which has no DO of its own.
const signed={id:'55555555-5555-4555-8555-555555555555',name:'IMG-20260725-WA0074.jpg',mediaType:'image/jpeg'};
const photo={id:'66666666-6666-4666-8666-666666666666',name:'IMG-20260725-WA0077.jpg',mediaType:'image/jpeg'};
const base={id:'blue-area',name:'I8 Blue Area, Islamabad',ipo:'CHP-163 · 5/250',installation:true,projectType:'ups',operationsTeam:'central',dispatchDate:'2026-07-20',history:[],blockers:[],planningBatches:[],accounts:[]};
const delivered={...base,stage:'delivered',version:5,deliveryDate:'2026-07-25',signedDo:signed,materialPhoto:photo,partial:false,deliveries:[{deliveryDate:'2026-07-25',signedDo:signed,materialPhoto:photo,partial:false,documentId:'blue-area:delivery-document:1'}],documents:[{id:'blue-area:delivery-document:1',label:'Delivery DO',location:'At site',date:'2026-07-25',evidence:[signed],history:[]}]};
const undone={...base,stage:'awaiting',version:6,deliveries:[],documents:[]};
const reason='Margala documents were uploaded on this site by mistake.';
async function board(page:Page,kind:'head'|'qc'){
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites:[delivered],access:{kind,team:kind==='head'?null:'central',name:kind==='head'?'Moaz Ahsan':'Sajid QC'}}}));
 await page.route('**/api/operations-board/vendors',r=>r.fulfill({json:{vendors:[]}}));
 await page.route('**/api/operations-board/resources*',r=>r.fulfill({json:{resources:[]}}));
 await page.route('**/api/operations-board/sites/blue-area/delivery-dispatches',r=>r.fulfill({json:{dispatches:[],ownDocument:false}}));
}
test('Moaz undoes a delivery recorded on the wrong site; editing it explains the DO rule; QC does not see the button',async({page})=>{
 await actors(page.request);await login(page.request);
 await board(page,'head');
 let site:unknown=delivered,body:Record<string,unknown>|undefined;
 await page.route('**/api/operations-board/sites/blue-area',r=>r.fulfill({json:site}));
 await page.route('**/api/operations-board/sites/blue-area/decisions',async r=>{body=r.request().postDataJSON();site=undone;await r.fulfill({json:undone});});
 await page.goto('/operations/sites/blue-area');
 // Edit latest delivery: a site with no DO of its own cannot have its delivery files replaced.
 await page.getByRole('button',{name:'Edit latest delivery'}).click();
 await expect(page.getByRole('alert').filter({hasText:'This site has no DO from Inventory, so its delivery documents cannot be replaced'})).toBeVisible();
 await page.getByRole('button',{name:'Close'}).click();
 await page.getByRole('button',{name:'Undo delivery'}).click();
 const panel=page.getByRole('group',{name:'Undo delivery of I8 Blue Area, Islamabad'});
 await expect(panel).toContainText('goes back to awaiting delivery');
 const confirm=panel.getByRole('button',{name:'Undo delivery'});await expect(confirm).toBeDisabled();
 await panel.getByLabel('Reason (required)').fill(reason);
 await expect(confirm).toBeEnabled();
 await page.screenshot({path:'test-results/operations-undo-delivery-confirm.png',fullPage:true});
 await confirm.click();
 await expect(page.getByRole('button',{name:'Undo delivery'})).toHaveCount(0);
 expect(body).toMatchObject({action:'undo-delivery',reason,version:5});
 await page.screenshot({path:'test-results/operations-undo-delivery-done.png',fullPage:true});
 await page.unrouteAll({behavior:'ignoreErrors'});
 // QC opens the same delivered site: no Undo delivery button.
 await board(page,'qc');
 await page.route('**/api/operations-board/sites/blue-area',r=>r.fulfill({json:delivered}));
 await page.goto('/operations/sites/blue-area');
 await expect(page.getByRole('button',{name:'Edit latest delivery'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Undo delivery'})).toHaveCount(0);
});
