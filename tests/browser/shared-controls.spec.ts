import {test,expect,type Page} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
// User request, 23 December 2026: one delete button, one upload button and one search box for the whole portal.
// They open or grow on hover and focus, and must never move the controls and rows around them.
const label=(page:Page)=>page.locator('.pz-delete').first().locator('.pz-delete__text');
async function items(page:Page){
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 await page.goto('/dashboard#workspace=masters');
 await page.getByRole('tab',{name:/Item Descriptions/}).click();
 await expect(page.locator('.pz-delete').first()).toBeVisible();
}
const around=(page:Page)=>page.evaluate(()=>[...document.querySelectorAll('main tr,main td,main button:not(.pz-delete),main select,main h2')].filter(e=>(e as HTMLElement).offsetParent).slice(0,120).map(e=>{const r=e.getBoundingClientRect();return [r.x+scrollX,r.y+scrollY,r.width,r.height].map(Math.round).join(',')}));

test('delete opens on hover and on keyboard focus, and search grows, without moving anything',async({page},info)=>{
 await page.setViewportSize({width:1366,height:768});await items(page);
 const remove=page.locator('.pz-delete').first(),search=page.getByLabel('Search PT Item ID or commercial description');
 await expect(remove).toHaveAccessibleName(/^Delete item /);
 await expect(label(page)).toHaveCSS('opacity','0');
 await remove.scrollIntoViewIfNeeded();const still=await around(page);
 expect(Math.round((await remove.boundingBox())!.width)).toBe(44);
 const edit=(await page.locator('tr',{has:remove}).first().getByRole('button',{name:/^Edit/}).boundingBox())!,bin=(await remove.boundingBox())!;
 expect(Math.abs(edit.y+edit.height/2-bin.y-bin.height/2),'Edit and Delete share one line').toBeLessThanOrEqual(1);
 await page.screenshot({path:info.outputPath('delete-rest.png')});
 await remove.hover();await expect(label(page)).toHaveCSS('opacity','1');
 await expect.poll(async()=>(await remove.boundingBox())!.width).toBeGreaterThan(100);
 expect(await around(page)).toEqual(still);await page.screenshot({path:info.outputPath('delete-hover.png')});
 await page.mouse.move(0,0);await expect(label(page)).toHaveCSS('opacity','0');
 // Reached with the Tab key: the label opens for keyboard users too.
 await page.locator('.pz-delete').first().evaluate(e=>{const all=[...document.querySelectorAll<HTMLElement>('button,input,select,a[href]')].filter(x=>x.offsetParent&&!(x as HTMLButtonElement).disabled);all[all.indexOf(e as HTMLElement)-1]!.focus();});
 await page.keyboard.press('Tab');await expect(remove).toBeFocused();await expect(label(page)).toHaveCSS('opacity','1');
 expect(await around(page)).toEqual(still);

 await search.scrollIntoViewIfNeeded();const before=await around(page),rest=(await search.boundingBox())!.width;
 await search.hover();await expect.poll(async()=>(await search.boundingBox())!.width).toBeGreaterThan(rest+10);
 const hovered=(await search.boundingBox())!.width;
 await search.focus();await expect.poll(async()=>(await search.boundingBox())!.width).toBeGreaterThan(hovered+10);
 expect(await around(page)).toEqual(before);
});

test('the upload button opens the file picker by mouse and keyboard and shows the chosen file',async({page},info)=>{
 await actors(page.request);await login(page.request);
 await page.goto('/dashboard#workspace=masters');await page.getByText('Customer database import').click();
 const choose=page.getByRole('button',{name:'Choose file',exact:true}).first();
 await expect(choose).toBeVisible();await expect(choose.locator('svg')).toBeVisible();
 await choose.hover();await page.screenshot({path:info.outputPath('upload.png')});
 const mouse=page.waitForEvent('filechooser');await choose.click();await mouse;
 await choose.focus();const keyboard=page.waitForEvent('filechooser');await page.keyboard.press('Enter');
 await (await keyboard).setFiles({name:'customers.json',mimeType:'application/json',buffer:Buffer.from('{}')});
 await expect(page.getByText('customers.json',{exact:true})).toBeVisible();
});

test.describe('touch',()=>{
 test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 test('a phone always shows the delete label, at a size a finger can press',async({page},info)=>{
  await items(page);const remove=page.locator('.pz-delete').first();await remove.scrollIntoViewIfNeeded();
  await expect(label(page)).toHaveCSS('opacity','1');await expect(label(page)).toHaveText('Delete item');
  const box=(await remove.boundingBox())!,text=(await label(page).boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);expect(box.x+box.width).toBeLessThanOrEqual(390);expect(text.x+text.width).toBeLessThanOrEqual(box.x+box.width);
  await page.screenshot({path:info.outputPath('delete-phone.png')});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
 });
});
