import {test,expect,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {jsPDF} from 'jspdf';
import {xlsxBook} from '../../server/procurement/xlsx.js';
import {actors,login,survey} from './release-fixtures.js';

// Owner request, 31 December 2026: the Coordinator edits the customer's quotation like a spreadsheet, or attaches a PDF
// made on the PC, for every BOQ type. Management always approves it.
const editor=(page:Page)=>page.getByRole('region',{name:"Customer's quotation",exact:true});
const shot=(page:Page,name:string)=>page.screenshot({path:`test-results/quotation-document-${name}.png`,fullPage:true});
async function openPreview(page:Page,code:string){
 await actors(page.request);const headers=await login(page.request,'coordinator-release@example.test');
 const post=async(path:string,data:any)=>{const r=await page.request.post('/api'+path,{headers,data});expect(r.ok(),await r.text()).toBe(true);return r.json();};
 const inputs=await survey(page.request,code),draft=await post('/boqs/drafts',{version:0,inputs}),bp=await post('/boqs/preview',inputs),boq=await post('/boqs/prepare',{draftId:draft.id,version:draft.version,fingerprint:bp.fingerprint});
 await page.goto('/dashboard#workspace=pricing');await page.getByLabel('BOQ revision',{exact:true}).selectOption(boq.id);
 await page.getByRole('button',{name:'Preview Quotation',exact:true}).click();
 await expect(page.locator('.quotation-pdf-pages canvas').first()).toBeVisible();
 return inputs;
}
/** Live Management accounts may see BESS costs; the disposable fixture's account gets the same permission. */
async function grantCostAccess(){
 const fixture=JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT??'3180'}.json`,'utf8')),db=new URL(fixture.databaseUrl);
 if(fixture.marker!=='power-zone-disposable-browser-fixture-v1'||db.hostname!=='127.0.0.1')throw Error('Owned disposable browser database required.');
 const pool=new pg.Pool({connectionString:fixture.databaseUrl,max:1});
 try{await pool.query("INSERT INTO restricted_cost_access(user_id,granted_reason) SELECT id,'Isolated browser review fixture' FROM users WHERE email='management-release@example.test' ON CONFLICT DO NOTHING");}finally{await pool.end();}
}
async function send(page:Page){
 const saved=page.waitForResponse(r=>r.url().endsWith('/api/commercial/quotations')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Send to Management',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:'Save and send',exact:true}).click();
 const response=await saved;expect(response.ok(),await response.text()).toBe(true);return response.json();
}

test('an edited list clubs and separates rows, changes the total and goes to Management',async({page})=>{
 page.on('dialog',d=>void d.accept());
 await openPreview(page,'EDIT-1');const box=editor(page);
 await shot(page,'1-choice');
 await box.getByRole('button',{name:'Edit quotation',exact:true}).click();
 await expect(box.getByLabel('Row 1 description',{exact:true})).toBeVisible();
 const rows=await box.getByRole('row').count()-1;expect(rows).toBeGreaterThan(3);
 await box.getByLabel('Row 1 description',{exact:true}).fill('Solar panels as agreed with the customer');
 await box.getByLabel('Select row 2',{exact:true}).check();await box.getByLabel('Select row 3',{exact:true}).check();
 const price=await box.getByLabel('Row 3 price',{exact:true}).inputValue().catch(()=>'');
 await box.getByRole('button',{name:'One price',exact:true}).click();
 await expect(box.getByText('With row 2',{exact:true}).first()).toBeVisible();
 if(price){
  await box.getByLabel('Select row 2',{exact:true}).check();await box.getByRole('button',{name:'Separate prices',exact:true}).click();
  await expect(box.getByLabel('Row 3 price',{exact:true})).toHaveValue(price);
  await box.getByLabel('Select row 2',{exact:true}).check();await box.getByLabel('Select row 3',{exact:true}).check();await box.getByRole('button',{name:'One price',exact:true}).click();
 }
 await box.getByLabel('Final total (PKR)',{exact:true}).fill('3000000');await box.getByLabel('Final total (PKR)',{exact:true}).press('Enter');
 await expect(box.getByLabel('Final total (PKR)',{exact:true})).toHaveValue('3,000,000');
 await shot(page,'2-edit');
 const before=await page.locator('.quotation-pdf-pages canvas').first().evaluate((c:any)=>c.toDataURL());
 await box.getByRole('button',{name:'Use this quotation',exact:true}).click();
 await expect(box.getByText('In use. The preview shows this quotation.')).toBeVisible();
 // The preview is redrawn with the edited list and total.
 await expect.poll(()=>page.locator('.quotation-pdf-pages canvas').first().evaluate((c:any)=>c.toDataURL()).catch(()=>before),{timeout:20000}).not.toBe(before);
 await expect(page.getByRole('button',{name:'Approve Quotation',exact:true})).toHaveCount(0);
 await shot(page,'3-used');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await box.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/quotation-document-4-phone.png'});await page.setViewportSize({width:1280,height:900});
 const quote=await send(page);
 expect(quote.snapshot.customerDocument.total).toBe('3000000.00');expect(quote.snapshot.customerDocument.rows).toHaveLength(rows);
});

test('an attached PDF is the quotation and Management sees it beside the portal price',async({page})=>{
 page.on('dialog',d=>void d.accept());
 const inputs=await openPreview(page,'ATTACH-1');const box=editor(page);
 const file=new jsPDF();file.text('My own quotation. Net Total PKR 2,950,000',20,30);
 await box.getByRole('button',{name:'Attach my file',exact:true}).click();
 await box.locator('input[type=file]').setInputFiles({name:'My quotation.pdf',mimeType:'application/pdf',buffer:Buffer.from(file.output('arraybuffer'))});
 await expect(box.getByText('My quotation.pdf').first()).toBeVisible();
 await box.getByLabel(/^Total payable in the file/).fill('2950000');
 await box.getByRole('button',{name:'Use this quotation',exact:true}).click();
 await expect(box.getByText('The typed total was found in the PDF.')).toBeVisible();
 await shot(page,'5-attach');
 const quote=await send(page);
 expect(quote.snapshot.customerDocument).toMatchObject({kind:'attached',total:'2950000.00',filename:'My quotation.pdf'});
 // The page itself submits it; signing in as somebody else earlier would end that request.
 await expect.poll(async()=>{const r=await page.request.get(`/api/commercial/quotations/${quote.id}`);return r.ok()?(await r.json()).workflow_status:'';},{timeout:20000}).toBe('Submitted');await page.waitForLoadState('networkidle');
 await page.goto('about:blank');await grantCostAccess();
 await login(page.request,'management-release@example.test');await page.goto('/dashboard');
 await page.getByRole('button',{name:/^Quotations /}).click();
 await page.getByRole('row').filter({hasText:inputs.siteName}).getByRole('button',{name:'Review quotation',exact:true}).click();
 const check=page.getByRole('region',{name:"Customer's quotation check",exact:true});
 await expect(check).toContainText('2,950,000');await expect(check).toContainText('My quotation.pdf');
 // The cost and profit panel loads after the check; the whole review must stay open.
 await expect(page.getByRole('region',{name:'Management quotation costing',exact:true})).toContainText('Final payablePKR 2,950,000');
 await expect(check).toBeVisible();await expect(page.getByText('This workspace could not be opened')).toHaveCount(0);
 await shot(page,'6-management');
});

test('a C&I quotation is edited in the same way',async({page})=>{
 page.on('dialog',d=>void d.accept());
 await actors(page.request);const headers=await login(page.request,'coordinator-release@example.test');
 const saved=await page.request.post('/api/cni',{headers,data:{customerId:3,siteName:'Edited cabinet',siteCode:'ED01',quantity:1,presentation:'Inclusive',discount:'100000'}});expect(saved.ok(),await saved.text()).toBe(true);
 await page.goto('/dashboard');await page.getByRole('button',{name:/^Management Review/}).click();
 await page.getByRole('row').filter({hasText:'Edited cabinet'}).getByRole('button',{name:'Review',exact:true}).click();
 await page.getByRole('button',{name:'Revise Quotation',exact:true}).click();
 const box=editor(page);await box.getByRole('button',{name:'Edit quotation',exact:true}).click();
 await box.locator('input[type=file]').setInputFiles({name:'list.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(xlsxBook([{name:'Quotation',rows:[['Sr','Description','UOM','Qty','Amount'],[1,'BESS cabinet','No.',1,16300000],[2,'Installation','Job',1,200000],[null,'Total',null,null,16500000]]}]))});
 await expect(box.getByLabel('Row 2 description',{exact:true})).toHaveValue('Installation');await expect(box.getByLabel('Row 1 price',{exact:true})).toHaveValue('16,300,000');
 await box.getByLabel('Row 1 description',{exact:true}).fill('BESS cabinet with installation');
 await box.getByLabel('Final total (PKR)',{exact:true}).fill('16200000');await box.getByLabel('Final total (PKR)',{exact:true}).press('Enter');
 await expect(page.getByRole('button',{name:'Save & send for approval',exact:true})).toBeDisabled();
 await box.getByRole('button',{name:'Use this quotation',exact:true}).click();
 await expect(page.getByRole('button',{name:'Save & send for approval',exact:true})).toBeEnabled();
 await box.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/quotation-document-7-cni.png'});
 const revision=page.waitForResponse(r=>/\/api\/cni/.test(r.url())&&r.request().method()==='POST',{timeout:40000});
 await page.getByRole('button',{name:'Save & send for approval',exact:true}).click();
 const response=await revision;expect(response.ok(),await response.text()).toBe(true);
 await expect(page.getByRole('region',{name:"Customer's quotation check",exact:true})).toContainText('16,200,000');
 await shot(page,'8-cni-saved');
});
