import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// User request, 23 Dec 2026: choose the bank on Site updates instead of searching for it.
const site=(id:string,name:string,customer:string,projectType:string)=>({id,name,customer,ipo:'CHP-'+id,installation:true,projectType,operationsTeam:'central',version:1,history:[],blockers:[],planningBatches:[],accounts:[],documents:[],deliveries:[],stage:'received'});
const sites=[site('1','Alpha branch','UBL','ups'),site('2','Bravo branch','United Bank Limited','solar'),site('3','Charlie branch','Meezan Bank Limited','ups'),site('4','Delta branch','Bank Alfalah Limited','ups')];

for(const [label,size] of [['desktop',{width:1366,height:800}],['phone',{width:360,height:740}]] as const)test(`Site updates: UBL and MBL buttons, ${label}`,async({page})=>{
 await actors(page.request);await login(page.request);
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites,access:{kind:'lead',team:'central',teams:['central'],name:'Hamza Mir'}}}));
 await page.setViewportSize(size);await page.goto('/operations/sites');
 const row=page.getByRole('group',{name:'Project type and bank'}),button=(name:string)=>row.getByRole('button',{name,exact:true});
 const names=page.locator('.ob-table tbody tr td:first-child strong');
 const shows=(...expected:string[])=>expect.poll(async()=>(await names.allTextContents()).map(n=>n.split(' ')[0]).sort()).toEqual(expected);
 await expect(row.getByRole('button')).toHaveText(['Solar','UPS','Delivery-Only','UBL','MBL','Original sites','Replacement jobs']);
 await shows('Alpha','Bravo','Charlie','Delta');
 await button('UBL').click();await expect(button('UBL')).toHaveAttribute('aria-pressed','true');await shows('Alpha','Bravo');
 await expect(page.getByRole('button',{name:/^2 Assign team/})).toBeVisible();
 await button('UPS').click();await shows('Alpha');
 await page.screenshot({path:`test-results/operations-bank-buttons-${label}.png`,animations:'disabled'});
 await button('MBL').click();await expect(button('UBL')).toHaveAttribute('aria-pressed','false');await shows('Charlie');
 // Back undoes one button at a time; choosing the pressed button again clears it.
 const back=page.locator('main .pz-page-back .pz-back-button');
 await back.click();await shows('Alpha');await back.click();await shows('Alpha','Bravo');
 await button('UBL').click();await shows('Alpha','Bravo','Charlie','Delta');
 await button('MBL').click();await shows('Charlie');
 await page.getByRole('button',{name:'Clear filters',exact:true}).click();await expect(button('MBL')).toHaveAttribute('aria-pressed','false');await shows('Alpha','Bravo','Charlie','Delta');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
