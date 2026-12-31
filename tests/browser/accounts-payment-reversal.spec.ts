import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {actors,login} from './release-fixtures.js';
import {AccountsSourceRegisters} from '../../server/accounts/source-registers.js';

test('Accounts asks to reverse a payment and the balance returns once Management approves',async({page})=>{
 await actors(page.request);await login(page.request,'accounts-release@example.test');
 const fixture=JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT??'3180'}.json`,'utf8'));
 expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');expect(new URL(fixture.databaseUrl).hostname).toBe('127.0.0.1');
 const pool=new pg.Pool({connectionString:fixture.databaseUrl,max:1});
 try{
  const admin=(await pool.query("SELECT id FROM users WHERE email='admin@example.test'")).rows[0].id;
  const version=(await pool.query('SELECT coalesce(max(version),0)::int v FROM accounts_source_registers')).rows[0].v;
  const solar=(n:number,site:string,amount:string)=>({key:'UBL:SOLAR:'+n,kind:'Solar / BESS',program:'Solar 70',customer:'UBL',ipo:'CHP-'+n,site,delivered:true,installed:false,invoiceReferences:['27-9000'+n],advance:{invoiceAmount:amount,outstandingAmount:amount,submitted:true,received:false,submissionEvidence:'2026-10-21'},completion:{invoiceAmount:null,outstandingAmount:null,submitted:false,received:false}});
  await new AccountsSourceRegisters(pool).import(admin,{sourceDate:'2026-10-30',manifest:[{name:'Isolated reversal',sha256:'d'.repeat(64)}],registers:[{rows:[solar(1,'Sample Road Branch','107221'),solar(2,'Sample Market Branch','152650')]}],sites:{rows:[]},cables:{rows:[]},internet:{rows:[]},evidence:{rows:[],cableStageAdjustments:[]}},version);
 }finally{await pool.end();}
 const payments='/dashboard#workspace=finance&accountsTab=Payments+to+Record',row=page.getByRole('table').first().getByRole('row').filter({hasText:'27-90001'}).filter({hasText:'50% Advance Invoice'});
 const allInvoices=()=>page.getByRole('button',{name:/All invoices.*One row per invoice/}).click();
 await page.goto(payments);
 await expect(row.getByRole('button',{name:'Reverse payment'})).toHaveCount(0);
 await row.getByRole('button',{name:'Record payment',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Amount received · PKR').fill('107221');await dialog.getByLabel('Transaction ID').fill('CHQ-1');await dialog.getByLabel('Payment date').fill('2026-10-30');
 await dialog.getByRole('button',{name:'Save payment record'}).click();await expect(page.getByRole('status').filter({hasText:'Payment recorded.'})).toBeVisible();
 await allInvoices();await expect(row).toContainText('Payment received');
 await row.getByRole('button',{name:'Reverse payment',exact:true}).click();
 const send=dialog.getByRole('button',{name:'Send to Management'});await expect(send).toBeDisabled();
 await dialog.getByLabel('Why must this payment be reversed?').fill('Recorded by mistake');
 await page.screenshot({path:'test-results/reversal-1-accounts-dialog.png'});
 await send.click();await expect(dialog).toHaveCount(0);
 await expect(row).toContainText('Reversal waiting for Management');await expect(row).toContainText('Payment received');
 await expect(row.getByRole('button',{name:'Reverse payment',exact:true})).toBeDisabled();await expect(page.getByText(/Reversal sent to Management\.\s*Done at/).first()).toBeVisible();
 await row.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/reversal-2-accounts-waiting.png'});

 await login(page.request,'management-release@example.test');await page.goto('about:blank');await page.goto('/dashboard#workspace=dashboard');
 const card=page.locator('button.stage-card').filter({hasText:'Payment reversals'});await expect(card.locator('strong')).toHaveText('1');await card.click();
 const queue=page.getByRole('region',{name:'Payment reversals awaiting approval'});
 await expect(queue).toContainText('Recorded by mistake');await expect(queue).toContainText('CHQ-1');
 await queue.getByRole('button',{name:'Review reversal for 27-90001'}).click();await expect(queue.getByRole('button',{name:'Return',exact:true})).toBeDisabled();
 await queue.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/reversal-3-management.png'});
 // On a phone the decision buttons stay reachable.
 const desktop=page.viewportSize()!;await page.setViewportSize({width:390,height:844});await queue.getByRole('button',{name:'Approve reversal'}).scrollIntoViewIfNeeded();
 await expect(queue.getByRole('button',{name:'Approve reversal'})).toBeInViewport();await page.screenshot({path:'test-results/reversal-3-management-phone.png'});await page.setViewportSize(desktop);
 await queue.getByRole('button',{name:'Approve reversal'}).click();
 await expect(queue).toContainText('27-90001: payment reversed.');await expect(card.locator('strong')).toHaveText('0');

 await login(page.request,'accounts-release@example.test');await page.goto('about:blank');await page.goto(payments);
 await expect(row).toContainText('107,221');await expect(row.getByRole('button',{name:'Record payment',exact:true})).toBeEnabled();await expect(row.getByRole('button',{name:'Reverse payment'})).toHaveCount(0);
 await page.screenshot({path:'test-results/reversal-4-accounts-after.png'});
 await page.getByText(/^Recorded payments · /).click();const history=page.getByRole('row').filter({hasText:'CHQ-1'});await expect(history).toContainText('Reversed · approved by');
 await history.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/reversal-5-history.png'});
});
