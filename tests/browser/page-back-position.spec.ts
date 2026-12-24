import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// The Back button sits above the page title (inside the page), not in the top bar,
// and pages no longer have Refresh buttons.
test('Back sits above the page content and works; no Refresh buttons',async({page})=>{
 await actors(page.request);await login(page.request);
 const sites=[{id:'site-1',name:'Back fixture site',ipo:'CHP-1',stage:'received',installation:true,projectType:'ups',operationsTeam:'central',documents:[],history:[],accounts:[],blockers:[],planningBatches:[],version:1}];
 await page.route('**/api/operations-board/sites',r=>r.fulfill({json:{sites,access:{kind:'owner',team:null,name:'Owner'}}}));
 await page.route('**/api/operations-board/vendors',r=>r.fulfill({json:{vendors:[]}}));
 await page.goto('/operations/sites');
 await page.getByRole('button',{name:/1 Assign team/}).click();
 const back=page.locator('.pz-back-button:not(.pz-dialog-back)');
 await expect(back).toHaveCount(1);
 await expect(page.locator('header .pz-back-button')).toHaveCount(0);
 await expect(page.locator('main .pz-page-back .pz-back-button')).toBeVisible();
 const [backBox,titleBox]=[await back.boundingBox(),await page.getByRole('heading',{name:'Site updates'}).boundingBox()];
 expect(backBox!.y).toBeLessThan(titleBox!.y);
 await expect(page.getByRole('button',{name:/^Refresh/})).toHaveCount(0);
 await page.screenshot({path:'test-results/page-back-position.png'});
 await back.click();await expect(page.getByRole('heading',{name:'All sites'})).toBeVisible();
});
// Back, and a window's heading with its close button, stay in place while the content scrolls below them.
test('Back and a window\'s close button stay in view while scrolling; Add Item ID sits beside its heading',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 await page.setViewportSize({width:1280,height:560});
 await page.goto('/dashboard');await page.getByRole('button',{name:'Databases',exact:true}).click();
 await page.getByRole('tab',{name:/Item Descriptions/}).click();
 const add=page.getByRole('button',{name:'Add Item ID',exact:true});
 const [addBox,heading]=[await add.boundingBox(),await page.getByRole('heading',{name:'Item Descriptions',exact:true}).boundingBox()];
 expect(addBox!.width).toBeLessThan(200);expect(addBox!.x).toBeGreaterThan(heading!.x+heading!.width);
 expect(Math.abs(addBox!.y-heading!.y)).toBeLessThan(20);
 await add.click();
 const dialog=page.getByRole('dialog',{name:'Add Item ID'});await expect(dialog.locator('.pz-dialog-back')).toBeVisible();
 await dialog.evaluate(element=>element.scrollTo(0,element.scrollHeight));
 expect(await dialog.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
 await expect(dialog.locator('.pz-dialog-back')).toBeInViewport({ratio:1});
 await expect(dialog.getByRole('button',{name:'Close record',exact:true})).toBeInViewport({ratio:1});
 await dialog.getByRole('button',{name:'Close record',exact:true}).click();await expect(dialog).toHaveCount(0);
 await page.evaluate(()=>window.scrollTo(0,500));
 expect(await page.evaluate(()=>window.scrollY)).toBeGreaterThan(300);
 const back=page.locator('main .pz-page-back .pz-back-button');await expect(back).toBeInViewport({ratio:1});
 const [backBox,bar]=[await back.boundingBox(),await page.locator('.topbar').boundingBox()];
 expect(backBox!.y).toBeGreaterThanOrEqual(bar!.y+bar!.height);
});
