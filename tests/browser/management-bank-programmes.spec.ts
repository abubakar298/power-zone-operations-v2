import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

test('Management opens the four bank programmes from one menu item and switches them with buttons; links that leave the portal say so',async({page})=>{
 await actors(page.request);
 await login(page.request,'management-release@example.test');await page.goto('/dashboard');
 const menu=page.getByRole('navigation',{name:'Customer workspaces'});
 // Links that load another section of the site say where they go.
 await expect(menu.getByRole('button',{name:'Operations sites Opens Operations',exact:true})).toBeVisible();
 await expect(menu.getByRole('button',{name:'Inventory reconciliations Opens Inventory',exact:true})).toBeVisible();
 await expect(menu.getByRole('button',{name:'Inventory material issuance Opens Inventory',exact:true})).toBeVisible();
 // The four programmes are no longer separate menu items.
 for(const name of ['UBL Solar','UBL UPS','MBL UPS','BAFL Solar'])await expect(menu.getByRole('button',{name,exact:true})).toHaveCount(0);
 await menu.getByRole('button',{name:'Bank programmes',exact:true}).click();
 await expect(menu.getByRole('button',{name:'Bank programmes',exact:true})).toHaveAttribute('aria-current','page');
 const tabs=page.getByRole('navigation',{name:'Bank programmes'});
 await expect(tabs.getByRole('button')).toHaveText(['UBL Solar','UBL UPS','MBL UPS','BAFL Solar']);
 await expect(page.getByRole('heading',{name:'UBL Solar',exact:true})).toBeVisible();
 await expect(tabs.getByRole('button',{name:'UBL Solar',exact:true})).toHaveAttribute('aria-current','page');
 // Switching is in-page (no reload) and each switch is a Back step.
 await page.evaluate(()=>{(window as any).pzNoReload=true;});
 await tabs.getByRole('button',{name:'BAFL Solar',exact:true}).click();
 await expect(page.getByRole('heading',{name:'BAFL Solar',exact:true})).toBeVisible();
 await expect(tabs.getByRole('button',{name:'BAFL Solar',exact:true})).toHaveAttribute('aria-current','page');
 await expect(menu.getByRole('button',{name:'Bank programmes',exact:true})).toHaveAttribute('aria-current','page');
 await page.screenshot({path:'test-results/management-bank-programmes.png',fullPage:false});
 await page.goBack();
 await expect(page.getByRole('heading',{name:'UBL Solar',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>(window as any).pzNoReload)).toBe(true);
});
