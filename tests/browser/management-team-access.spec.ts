import {test,expect} from '@playwright/test';
import {actors,login,password} from './release-fixtures.js';

test('Management adds a user and changes a role from Team access',async({page})=>{
 await actors(page.request);
 await login(page.request,'management-release@example.test');await page.goto('/dashboard');
 await page.getByRole('navigation',{name:'Customer workspaces'}).getByRole('button',{name:'Team access',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Team access',exact:true})).toBeVisible();
 const row=(name:string)=>page.getByRole('row').filter({hasText:name});
 await expect(row('admin@example.test')).toContainText('Managed by Admin');
 await expect(row('management-release@example.test')).toContainText('Your account');
 await expect(row('admin@example.test').getByRole('button')).toHaveCount(0);
 await page.screenshot({path:'test-results/team-list.png'});
 await page.getByRole('button',{name:'Add user',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Full name').fill('Team Fixture');await dialog.getByLabel('Email').fill('team-fixture@example.test');
 await expect(dialog.getByLabel('Role').getByRole('option',{name:'Admin',exact:true})).toHaveCount(0);
 await dialog.getByLabel('Role').selectOption('QC');await dialog.getByLabel('Region').selectOption('south');
 await dialog.getByLabel('Password for this user').fill(password);await dialog.getByLabel('Repeat password').fill(password);await dialog.getByLabel('Your own password').fill(password);
 await page.screenshot({path:'test-results/team-add.png'});
 await dialog.getByRole('button',{name:'Add user',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Team Fixture can now sign in as QC.'})).toBeVisible();
 await expect(row('team-fixture@example.test')).toContainText('South');
 // Change the role: nothing to save until something differs.
 await page.getByRole('button',{name:'Change role of Team Fixture'}).click();
 await expect(dialog.getByRole('button',{name:'Save role'})).toBeDisabled();
 await dialog.getByLabel('Region').selectOption('both');await dialog.getByLabel('Your own password').fill(password);
 await page.screenshot({path:'test-results/team-change.png'});
 await dialog.getByRole('button',{name:'Save role'}).click();
 await expect(row('team-fixture@example.test')).toContainText('South + Central');
 await page.getByRole('button',{name:'Change role of Team Fixture'}).click();
 await dialog.getByLabel('Role').selectOption('Coordinator');await dialog.getByLabel('Your own password').fill(password);await dialog.getByRole('button',{name:'Save role'}).click();
 await expect(row('team-fixture@example.test')).toContainText('Coordinator');
 await page.getByRole('button',{name:'Disable Team Fixture'}).click();
 await dialog.getByLabel('Your own password').fill(password);await dialog.getByRole('button',{name:'Disable',exact:true}).click();
 await expect(row('team-fixture@example.test')).toContainText('Disabled');
 // A reload keeps the page; a phone still reaches the buttons.
 await page.setViewportSize({width:390,height:844});await page.reload();
 await expect(page.getByRole('heading',{name:'Team access',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Enable Team Fixture'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.screenshot({path:'test-results/team-phone.png'});
});
