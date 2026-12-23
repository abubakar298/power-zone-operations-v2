import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// Owner request, 14 December 2026: a buying price Coordination enters for a quotation item waits for Management.
test('Atif’s buying price for a new item waits for Management approval, then shows as approved',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 const id='E2E-PRICE-'+Date.now();
 await page.goto('/dashboard#workspace=masters');
 await page.getByRole('tab',{name:/Item Descriptions/}).click();
 await page.getByRole('button',{name:'Add Item ID',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Add Item ID'});
 await dialog.getByLabel('Item ID',{exact:true}).fill(id);
 await dialog.getByLabel('Unit',{exact:true}).fill('piece');
 await dialog.getByLabel('Commercial description',{exact:true}).fill('Browser price approval item');
 await dialog.getByLabel('Item group',{exact:true}).fill('Accessories');
 await dialog.getByLabel(/Buying price per unit/).fill('1500');
 await dialog.getByRole('button',{name:'Add item',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'sent to Management for approval'})).toBeVisible();
 const row=page.getByRole('row').filter({has:page.getByRole('cell',{name:id,exact:true})});
 await expect(row).toContainText('No approved price yet');
 await expect(row).not.toContainText('1,500');
 await expect(row).toContainText('awaiting Management approval');
 await expect(row.getByRole('button',{name:/^(Add|Change) buying price/})).toHaveCount(0);

 await login(page.request,'management-release@example.test');
 await page.goto('/dashboard');
 await page.getByRole('button',{name:/Item prices/}).click();
 const queue=page.getByRole('region',{name:'Item prices awaiting approval'});
 const pending=queue.getByRole('row').filter({hasText:id});
 await expect(pending).toContainText('Buying');
 await expect(pending).toContainText('1,500');
 await pending.getByRole('button',{name:`Review price for ${id}`}).click();

 await pending.getByRole('button',{name:'Approve price'}).click();
 await expect(queue.getByRole('status')).toContainText(`${id}: buying price`);

 await login(page.request,'coordinator-release@example.test');
 await page.goto('about:blank');await page.goto('/dashboard#workspace=masters');
 await page.getByRole('tab',{name:/Item Descriptions/}).click();
 await page.getByLabel('Search PT Item ID or commercial description').fill(id);
 // The Coordinator sees the selling price for quotations, not the buying price (user, 23 December 2026).
 await expect(row).toContainText('1,950 per No.');
 await expect(row).toContainText('With 18% GST: 2,301');
 await expect(row).not.toContainText('1,500');
 await expect(row.getByRole('button',{name:`Change buying price: ${id}`})).toBeVisible();
});
