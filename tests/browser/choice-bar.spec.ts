import {test,expect,type Locator} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// User request, 23 Dec 2026: groups of short choices share one sliding control (web/ui/ChoiceBar.tsx).
const site=(id:string,name:string,customer:string,projectType:string)=>({id,name,customer,ipo:'CHP-'+id,installation:true,projectType,operationsTeam:'central',version:1,history:[],blockers:[],planningBatches:[],accounts:[],documents:[],deliveries:[],stage:'received'});
const sites=[site('1','Alpha branch','UBL','ups'),site('2','Bravo branch','UBL','solar')];
/** The slider covers exactly the chosen button. */
const covers=(bar:Locator,name:string|RegExp,role:'button'|'tab'='button')=>expect.poll(async()=>{
 const a=await bar.locator('.pz-choice-slider').boundingBox(),b=await bar.getByRole(role,{name}).boundingBox();
 return Math.max(Math.abs(a!.x-b!.x),Math.abs(a!.y-b!.y),Math.abs(a!.width-b!.width),Math.abs(a!.height-b!.height));
}).toBeLessThan(1);

for(const [label,size] of [['desktop',{width:1366,height:800}],['tablet',{width:820,height:1180}],['phone',{width:360,height:740}]] as const)test(`Choices slide, clear and fit, ${label}`,async({page})=>{
 await actors(page.request);await login(page.request);
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites,access:{kind:'lead',team:'central',teams:['central'],name:'Hamza Mir'}}}));
 await page.setViewportSize(size);await page.goto('/operations/sites');
 const type=page.getByRole('group',{name:'Project type',exact:true}),bank=page.getByRole('group',{name:'Bank',exact:true}),slider=type.locator('.pz-choice-slider');
 const choice=(name:string)=>type.getByRole('button',{name,exact:true});
 await expect(slider).toHaveCSS('opacity','0');
 const places=()=>page.locator('.pz-choice-option,.ob-bucket').evaluateAll(items=>items.map(e=>{const r=(e as HTMLElement);return [r.offsetLeft,r.offsetTop,r.offsetWidth,r.offsetHeight].join();}));
 await choice('Solar').click();await covers(type,'Solar');const before=await places();await expect(choice('Solar')).toHaveCSS('color','rgb(255, 255, 255)');
 await choice('Delivery-Only').focus();await page.keyboard.press('Enter');await covers(type,'Delivery-Only');
 await expect(choice('Delivery-Only')).toHaveAttribute('aria-pressed','true');await expect(choice('Solar')).toHaveAttribute('aria-pressed','false');
 await bank.getByRole('button',{name:'MBL'}).click();await covers(bank,'MBL');await covers(type,'Delivery-Only');
 expect(await places()).toEqual(before);
 for(const box of await type.getByRole('button').all())expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 // Pressing the chosen one again switches it off, and Back brings it on again.
 await choice('Delivery-Only').click();await expect(slider).toHaveCSS('opacity','0');await expect(choice('Delivery-Only')).toHaveAttribute('aria-pressed','false');
 await page.goBack();await expect(choice('Delivery-Only')).toHaveAttribute('aria-pressed','true');await covers(type,'Delivery-Only');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

 // Long rows wrap; the slider follows the chosen tab to its line and when the window changes size.
 await page.goto('/dashboard#workspace=masters');const tabs=page.getByRole('tablist',{name:'Master data sections'});await tabs.waitFor();
 const last=tabs.getByRole('tab').last(),name=(await last.textContent())!.replace(/[\d…].*$/,'').trim();
 await last.click();await expect(last).toHaveAttribute('aria-selected','true');await covers(tabs,new RegExp('^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),'tab');
 await page.setViewportSize({width:size.width===360?700:360,height:740});await covers(tabs,new RegExp('^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),'tab');
});
