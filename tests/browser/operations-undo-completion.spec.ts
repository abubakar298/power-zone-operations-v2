import {test,expect,type Page} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
const photo={id:'33333333-3333-4333-8333-333333333333',name:'wrong-photo.png',mediaType:'image/png'};
const ack={id:'44444444-4444-4444-8444-444444444444',name:'wrong-acknowledgement.pdf',mediaType:'application/pdf'};
const base={id:'blue-area',name:'I8 Blue Area, Islamabad',ipo:'CHP-163 · 5/250',stage:'delivered',installation:true,projectType:'ups',operationsTeam:'central',deliveryDate:'2026-11-20',history:[],blockers:[],planningBatches:[],accounts:[]};
const completed={...base,completed:true,version:6,qcJob:{date:'2026-11-25',evidence:photo,additionalEvidence:[],acknowledgement:ack,noVariableItemsUsed:true,stagePictures:{mounting:[photo],electrical:[photo],testingTraining:[photo]}},documents:[{id:'blue-area:completion-documents',label:'Customer acknowledgement · no variable items used',location:'At site',date:'2026-11-25',evidence:[ack],history:[]}]};
const undone={...base,completed:false,version:7,documents:[]};
const reason='Sajid uploaded the wrong documents; the right ones are on the way.';
async function board(page:Page,kind:'qc'|'lead'){
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites:[completed],access:{kind,team:'central',name:kind==='qc'?'Sajid QC':'Central lead'}}}));
 await page.route('**/api/operations-board/vendors',r=>r.fulfill({json:{vendors:[]}}));
 await page.route('**/api/operations-board/resources*',r=>r.fulfill({json:{resources:[]}}));
}
test('QC undoes a completion recorded with the wrong documents; leads do not see the button',async({page})=>{
 await actors(page.request);await login(page.request);
 await board(page,'qc');
 let site:unknown=completed,body:Record<string,unknown>|undefined;
 await page.route('**/api/operations-board/sites/blue-area',r=>r.fulfill({json:site}));
 await page.route('**/api/operations-board/sites/blue-area/decisions',async r=>{body=r.request().postDataJSON();site=undone;await r.fulfill({json:undone});});
 await page.goto('/operations/sites/blue-area');
 await expect(page.getByText('Completed 25 Nov 2026')).toBeVisible();
 await page.getByRole('button',{name:'Undo completion'}).click();
 const panel=page.getByRole('group',{name:'Undo completion of I8 Blue Area, Islamabad'});
 await expect(panel).toContainText('goes back to QC pending');
 const confirm=panel.getByRole('button',{name:'Undo completion'});await expect(confirm).toBeDisabled();
 await panel.getByLabel('Reason (required)').fill(reason);
 await expect(confirm).toBeEnabled();
 await page.screenshot({path:'test-results/operations-undo-completion-confirm.png',fullPage:true});
 await confirm.click();
 await expect(page.getByRole('button',{name:'Complete UPS job'})).toBeVisible();
 expect(body).toMatchObject({action:'undo-completion',reason,version:6});
 await expect(page.getByRole('button',{name:'Undo completion'})).toHaveCount(0);
 await page.screenshot({path:'test-results/operations-undo-completion-done.png',fullPage:true});
 await page.unrouteAll({behavior:'ignoreErrors'});
 // A lead opens the same completed site: no Undo completion button.
 await board(page,'lead');
 await page.route('**/api/operations-board/sites/blue-area',r=>r.fulfill({json:completed}));
 await page.goto('/operations/sites/blue-area');
 await expect(page.getByText('Completed 25 Nov 2026')).toBeVisible();
 await expect(page.getByRole('button',{name:'Undo completion'})).toHaveCount(0);
});
