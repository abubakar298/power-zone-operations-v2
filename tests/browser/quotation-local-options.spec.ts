import {test,expect,type Page} from '@playwright/test';
import {actors,login,survey} from './release-fixtures.js';
import {openBoqSection,openWorkspaceSection} from './navigation.js';

// Owner request, 1 January 2027: a cable brand typed by hand, and an Item ID drop-down on the "Edit quotation" rows.
const shot=(page:Page,name:string)=>page.screenshot({path:`test-results/local-options-${name}.png`});
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
async function newBoq(page:Page){
 page.on('dialog',d=>void d.accept());await actors(page.request);await login(page.request,'coordinator-release@example.test');
 await page.goto('/dashboard');await openWorkspaceSection(page,'Survey & BOQ');await page.getByRole('button',{name:'New BOQ',exact:true}).click();
}
test('Local / Other cable brand is typed by the Coordinator, alone or beside a listed brand',async({page})=>{
 await newBoq(page);await openBoqSection(page,3);
 const group=page.locator('[data-brand-group=cable]'),box=group.getByRole('combobox',{name:'Cable brands',exact:true}),name=page.getByLabel('Local / Other brand name',{exact:true});
 await box.click();await group.getByRole('option',{name:'Local / Other',exact:true}).scrollIntoViewIfNeeded();await shot(page,'1-cable-list');
 const listed=await group.getByRole('option').first().innerText();
 await group.getByRole('option',{name:'Local / Other',exact:true}).click();
 await expect(name).toBeFocused();await name.fill('Lahore Local Cables');await shot(page,'2-cable-typed');
 await expect(page.locator('input[name=cableBrandOther]')).toHaveValue('Lahore Local Cables');
 // A name that is in the list becomes that brand.
 await name.fill(listed.toLowerCase());await name.press('Tab');await expect(name).toHaveCount(0);await expect(group.getByRole('button',{name:'Remove '+listed,exact:true})).toBeVisible();
 await box.click();await group.getByRole('option',{name:'Local / Other',exact:true}).click();await name.fill('Lahore Local Cables');await expect(group.locator('input[name=brand-cable]')).toHaveCount(1);
 await page.setViewportSize({width:390,height:844});expect(await fits(page)).toBe(true);await name.scrollIntoViewIfNeeded();await shot(page,'3-cable-phone');
 await group.getByRole('button',{name:'Remove Local / Other brand',exact:true}).click();await expect(name).toHaveCount(0);
 // No other brand offers it.
 await page.getByRole('combobox',{name:'Switchgear brands',exact:true}).click();await expect(page.getByRole('option',{name:'Local / Other',exact:true})).toHaveCount(0);
});
test('a cable in a Direct Product Sale takes a typed brand',async({page})=>{
 await newBoq(page);await page.getByLabel('BOQ type',{exact:true}).selectOption('direct-product');await openBoqSection(page,2);
 const product=page.getByLabel('Product 1',{exact:true}),brand=page.getByLabel('Product 1 brand',{exact:true});
 await product.selectOption('Extra Smart Meter');await expect(brand.locator('option[value=other]')).toHaveCount(0);
 await page.getByLabel('Product 1 heading',{exact:true}).selectOption('');await product.selectOption('16mm² 4C AC Cable');await brand.selectOption('other');
 await page.getByLabel('Product 1 Local / Other brand name',{exact:true}).fill('Lahore Local Cables');
 await expect(page.locator('input[name=directProducts]')).toHaveValue(/"brandName":"Lahore Local Cables"/);await shot(page,'4-direct-cable');
});
test('a typed cable brand is saved with the draft and the quotation rows take an Item ID from the drop-down',async({page})=>{
 page.on('dialog',d=>void d.accept());
 await actors(page.request);const headers=await login(page.request,'coordinator-release@example.test');
 const post=async(path:string,data:any)=>{const r=await page.request.post('/api'+path,{headers,data});expect(r.ok(),await r.text()).toBe(true);return r.json();};
 const base=await survey(page.request,'LOCAL-1'),inputs={...base,brands:{...base.brands,cable:0},cableBrandOther:'Lahore Local Cables'};
 const draft=await post('/boqs/drafts',{version:0,inputs});
 const bp=await post('/boqs/preview',inputs);expect(JSON.stringify(bp)).toContain('Lahore Local Cables');const boq=await post('/boqs/prepare',{draftId:draft.id,version:draft.version,fingerprint:bp.fingerprint});
 await page.goto('/dashboard#workspace=pricing');await page.getByLabel('BOQ revision',{exact:true}).selectOption(boq.id);
 await page.getByRole('button',{name:'Preview Quotation',exact:true}).click();await expect(page.locator('.quotation-pdf-pages canvas').first()).toBeVisible();
 const editor=page.getByRole('region',{name:"Customer's quotation",exact:true});
 await editor.getByRole('button',{name:'Edit quotation',exact:true}).click();
 const id=editor.getByLabel('Row 1 Item ID',{exact:true}),text=editor.getByLabel('Row 1 description',{exact:true});
 await expect(id).toHaveValue('');await expect(text).not.toHaveValue('');const price=await editor.getByLabel('Row 1 price',{exact:true}).inputValue();
 const options=page.getByRole('listbox',{name:'Item IDs',exact:true}).getByRole('option');
 await id.click();await expect(options).toHaveCount(50);await id.scrollIntoViewIfNeeded();await shot(page,'5-item-list');
 await id.fill('cable');const first=await options.nth(1).locator('strong').innerText();await id.press('ArrowDown');await id.press('Enter');
 await expect(id).toHaveValue(first);await expect(options).toHaveCount(0);await expect(text).toHaveValue(/cable/i);await expect(editor.getByLabel('Row 1 price',{exact:true})).toHaveValue(price);
 // The whole list opens again on a chosen row, and leaving it changes nothing.
 await id.blur();await id.click();await expect(options).toHaveCount(50);await id.press('Escape');await expect(id).toHaveValue(first);
 // A new row starts empty.
 await editor.getByRole('button',{name:'Add row',exact:true}).click();const last=await editor.getByRole('row').count()-1;
 const newId=editor.getByLabel(`Row ${last} Item ID`,{exact:true});await expect(newId).toHaveValue('');await expect(editor.getByLabel(`Row ${last} description`,{exact:true})).toHaveValue('');
 await newId.click();await options.first().click();await expect(editor.getByLabel(`Row ${last} description`,{exact:true})).not.toHaveValue('');
 await editor.getByLabel(`Row ${last} price`,{exact:true}).fill('5000');await shot(page,'6-item-chosen');
 await editor.getByRole('button',{name:'Use this quotation',exact:true}).click();await expect(editor.getByText('In use. The preview shows this quotation.')).toBeVisible();
 await page.setViewportSize({width:390,height:844});expect(await fits(page)).toBe(true);await id.scrollIntoViewIfNeeded();await id.click();await expect(options.first()).toBeInViewport();await shot(page,'7-item-phone');
});
