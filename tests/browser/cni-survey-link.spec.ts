import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test,expect} from '@playwright/test';
import pg from 'pg';
import {actors,login} from './release-fixtures.js';

// Owner request, 31 December 2026: a C&I quotation is linked to its site's open survey request, Confirm Sale asks
// before it ends an unfinished survey, and Coordination can close a request that is not needed.
test('a sent survey request gets its C&I quotation, and another one is closed with a reason',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 const fixture=JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT??'3180'}.json`,'utf8'));
 expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');
 const db=new pg.Pool({connectionString:fixture.databaseUrl,max:1});
 try{
  const owner=(await db.query("SELECT id FROM users WHERE email='coordinator-release@example.test'")).rows[0].id;
  for(const [code,name] of [['SL01','Linked survey site'],['SL02','Closed survey site']])await db.query(`WITH s AS (INSERT INTO sites(id,customer_id,name,code,status) SELECT max(id)+1,3,$2,$1,'Active' FROM sites RETURNING id)
   INSERT INTO project_workflow_records(id,customer_id,site_id,site_name,site_code,route,stage,coordinator_id,data,request_key,created_by) SELECT $3,3,s.id,$2,$1,'survey-quote','survey_requested',$4,'{"sentToDesignAt":"2026-12-08T13:21:45Z"}',$5,$4 FROM s`,[code,name,randomUUID(),owner,randomUUID()]);
 }finally{await db.end();}

 // The form says which survey request the quotation will be linked to.
 await page.goto('/dashboard');await page.getByRole('button',{name:/^Survey Requests/}).click();
 await page.getByRole('row').filter({hasText:'Linked survey site'}).getByRole('button').first().click();
 await page.screenshot({path:'test-results/survey-link-1-request.png'});
 await page.getByRole('button',{name:'Create BOQ / Quotation',exact:true}).click();
 await page.getByLabel('BOQ type').selectOption('ci-bess');
 await expect(page.getByText(/This site has a survey request of .* This quotation will be linked to it\. Design can carry on with the survey\./)).toBeVisible();
 await page.getByLabel('Site code').scrollIntoViewIfNeeded();
 await page.screenshot({path:'test-results/survey-link-2-form.png'});
 page.once('dialog',dialog=>void dialog.accept());
 const saving=page.waitForResponse(r=>r.url().endsWith('/api/cni')&&r.request().method()==='POST');
 await page.getByRole('button',{name:/send for approval/}).click();
 const saved=await(await saving).json();
 await expect(page.getByText(/It is linked to the open survey request of this site\./).first()).toBeVisible();

 const management=await login(page.request,'management-release@example.test');
 expect((await page.request.post(`/api/cni/${saved.id}/review`,{headers:management,data:{versionId:saved.versionId,action:'Approved',remarks:'ok'}})).ok()).toBe(true);
 const again=await login(page.request,'coordinator-release@example.test');
 expect((await page.request.post('/api/coordinator/dispatch',{headers:again,data:{cniVersionId:saved.versionId,recipient:'Customer',notes:'Sent',confirmed:true}})).ok()).toBe(true);

 // Confirm Sale asks first; Cancel keeps the survey, Continue opens the form.
 await page.goto('/dashboard');
 // The portal reopens the request the quotation was made from; it now says a quotation is linked.
 await expect(page.getByText('A C&I quotation is linked to this request.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Create BOQ / Quotation',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:/^Customer Follow-up/}).click();
 const row=page.getByRole('row').filter({hasText:'Linked survey site'});
 await row.getByRole('button',{name:'Confirm Sale',exact:true}).click();
 const ask=page.getByRole('dialog',{name:'Continue without the Design survey?'});
 await expect(ask).toBeVisible();await page.screenshot({path:'test-results/survey-link-3-ask.png'});
 await ask.getByRole('button',{name:'Cancel'}).click();await expect(row).toBeVisible();
 await row.getByRole('button',{name:'Confirm Sale',exact:true}).click();
 await ask.getByRole('button',{name:'Continue to Confirm Sale'}).click();
 await expect(page.getByRole('button',{name:'Confirm Sale & Issue',exact:true})).toBeVisible();

 // Closing a request needs a reason and takes it off the list, also on a phone.
 await page.goto('/dashboard');
 await page.getByRole('button',{name:/^Survey Requests/}).click();
 const other=page.getByRole('row').filter({hasText:'Closed survey site'});
 await other.getByRole('button').first().click();
 await page.getByRole('button',{name:'Close request',exact:true}).click();
 await expect(page.getByLabel('Reason')).toBeFocused();await page.getByLabel('Reason').fill('Customer does not need the survey');
 await page.getByLabel('Reason').scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/survey-link-4-close.png'});
 await page.setViewportSize({width:375,height:812});await page.getByRole('button',{name:'Close request',exact:true}).scrollIntoViewIfNeeded();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
 await page.screenshot({path:'test-results/survey-link-5-close-phone.png'});await page.setViewportSize({width:1280,height:720});
 await page.getByRole('button',{name:'Close request',exact:true}).click();
 await expect(page.getByText('Survey request closed. The site is free for new work.')).toBeVisible();
 await expect(other).toHaveCount(0);await page.screenshot({path:'test-results/survey-link-6-closed.png'});
});
