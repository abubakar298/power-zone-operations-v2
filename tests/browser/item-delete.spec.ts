import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// User request, 23 December 2026: Databases -> Item Descriptions shows each item's selling price, and a duplicate or
// wrong entry can be deleted with a reason. Both must work on a phone too.
for(const [device,viewport] of [['desktop',{width:1366,height:768}],['phone',{width:390,height:844}]] as const)
 test(`Atif reads selling prices and deletes a duplicate item on a ${device}`,async({page},info)=>{
  await page.setViewportSize(viewport);
  await actors(page.request);const headers=await login(page.request,'coordinator-release@example.test');
  const id=`E2E-DELETE-${device}-${Date.now()}`;
  const created=await page.request.post('/api/masters/catalogue-items',{headers,data:{itemId:id,commercialDescription:'Duplicate entry for the browser test',itemGroup:'Accessories',unit:'piece'}});
  expect(created.ok(),await created.text()).toBe(true);
  await page.goto('/dashboard#workspace=masters');
  await page.getByRole('tab',{name:/Item Descriptions/}).click();
  await expect(page.getByRole('columnheader',{name:'Selling price (PKR)'})).toBeVisible();
  const search=page.getByLabel('Search PT Item ID or commercial description'),rowOf=(item:string)=>page.getByRole('row').filter({has:page.getByRole('cell',{name:item,exact:true})});
  await search.fill('CH-11WAY-DB');
  const box=rowOf('CH-11WAY-DB');
  await expect(box).toContainText('1,716 per No.');await expect(box).toContainText('Before tax. With 18% GST: 2,024.88');
  await expect(box).not.toContainText('1,320');
  await box.getByRole('button',{name:'Delete item CH-11WAY-DB'}).scrollIntoViewIfNeeded();
  const shown=(await box.getByText('1,716 per No.').boundingBox())!;expect(shown.x).toBeGreaterThanOrEqual(0);expect(shown.x+shown.width).toBeLessThanOrEqual(viewport.width);
  await page.screenshot({path:info.outputPath('price.png')});
  await search.fill('CH-CBL');await page.screenshot({path:info.outputPath('list.png'),fullPage:true});

  // An item the portal needs is refused in plain words, and stays.
  await search.fill('CH-BMS-HV');
  await rowOf('CH-BMS-HV').getByRole('button',{name:'Delete item CH-BMS-HV'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('Trying to delete');await dialog.getByRole('button',{name:'Delete item',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('CH-BMS-HV is still in use, so it cannot be deleted.');
  await page.screenshot({path:info.outputPath('refused.png')});
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();

  await search.fill(id);const row=rowOf(id);
  await expect(row).toContainText('Not in quotations');
  const open=row.getByRole('button',{name:`Delete item ${id}`});
  await expect(open).toBeInViewport();
  const size=(await open.boundingBox())!;expect(size.x+size.width).toBeLessThanOrEqual(viewport.width);if(device==='phone')expect(size.height).toBeGreaterThanOrEqual(44);
  await open.click();
  await expect(dialog).toContainText(id);await expect(dialog).toContainText('Duplicate entry for the browser test');
  const confirm=dialog.getByRole('button',{name:'Delete item',exact:true});
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Reason').fill('Duplicate of another item');
  await page.screenshot({path:info.outputPath('delete.png')});
  await confirm.click();
  await expect(page.getByRole('status').filter({hasText:`Item ID ${id} was deleted`})).toBeVisible();
  await expect(dialog).toHaveCount(0);await expect(row).toHaveCount(0);
  await page.reload();await page.getByRole('tab',{name:/Item Descriptions/}).click();await search.fill(id);
  await expect(page.getByText(/^0 of \d+ items/)).toBeVisible();
 });
