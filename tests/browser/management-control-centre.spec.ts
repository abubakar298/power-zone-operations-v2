import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

test('Management Control Centre shows decisions, money, pipeline and programmes, and its cards open the Dashboard queue',async({page})=>{
 await actors(page.request);
 // The disposable database has no reviewed Accounts register, so Receivables and Project Tracking answer
 // with fixed sample data here (their own specs cover the real calculations).
 await page.route('**/api/accounts-workspace/billing',route=>route.fulfill({json:{asOf:'2026-11-02',customers:[{customer:'United Bank Limited',count:3,submittedPending:'150000.00',awaitingSubmission:'50000.00',invoiced:'400000.00',minimum:false}],rows:[{submission:'Submitted',band:'15+',pending:'100000.00'},{submission:'Submitted',band:'0-7',pending:'50000.00'}]}}));
 const metric=(sites:number)=>({sites,siteKeys:[],amount:null,knownSites:sites,missingSites:0,receivedSites:0,receivedAmount:null});
 await page.route('**/api/accounts-workspace/programmes',route=>route.fulfill({json:{sourceDate:'2026-11-02',sourceVersion:1,readOnly:true,issues:[],programmes:[{key:'ubl-ups',label:'UBL UPS 250',capacity:250,orders:{target:250,issued:120,cancelled:2,transferred:0,valid:118,completed:60,pending:58,remaining:130},rows:[],cancelled:[],transferred:[],summary:{active:metric(118),installed:metric(60),pendingDelivery:metric(21),partialDelivery:metric(0),installationPending:metric(37),invoicePending:metric(15),paymentPending:metric(30),advanceReceived:metric(0)}}]}}));
 await page.route('**/api/accounts-workspace/work-queues',route=>route.fulfill({json:{invoicesToSubmit:4,paymentsToRecord:7}}));
 await login(page.request,'management-release@example.test');await page.goto('/dashboard');
 const menu=page.getByRole('navigation',{name:'Customer workspaces'});
 await menu.getByRole('button',{name:'Control Centre',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Control Centre',exact:true}).first()).toBeVisible();
 for(const title of ['Needs your decision','Departments · open work','Stuck the longest','Money · customer receivables','Sales pipeline','Bank programmes · after the sale'])await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
 const decisions=page.getByRole('region',{name:'Needs your decision'});
 // Every count loads from its own queue (no dash left once loaded).
 for(const card of ['Quotations','IPO revisions','Item prices','Technical reviews','Jobs awaiting closure'])await expect(decisions.getByRole('button',{name:new RegExp('^'+card+' \\d+ ')})).toBeVisible({timeout:30000});
 // Each department card loads its own count from that department's own list.
 const departments=page.getByRole('region',{name:'Departments · open work'});
 for(const name of ['Project Coordination','Design','Operations','Inventory'])await expect(departments.getByRole('article',{name}).locator('header strong')).toHaveText(/^\d+$/,{timeout:30000});
 const accounts=departments.getByRole('article',{name:'Accounts'});
 await expect(accounts.locator('header strong')).toHaveText('11',{timeout:30000});await expect(accounts).toContainText('Invoices to Submit');await expect(accounts).toContainText('Payments to Record');
 await expect(departments.getByRole('alert')).toHaveCount(0);
 // Stuck the longest: built from the same Coordination, Design and Operations lists.
 const stuck=page.getByRole('region',{name:'Stuck the longest'});
 await expect(stuck.getByRole('table')).toBeVisible({timeout:30000});await expect(stuck.getByRole('columnheader')).toHaveText(['SR#','Site','Department','Waiting at','Last change','Days without change']);await expect(stuck.getByRole('alert')).toHaveCount(0);
 const money=page.getByRole('region',{name:'Money · customer receivables'});
 await expect(money.getByText('Submitted · payment pending').first()).toBeVisible({timeout:30000});
 await expect(money).toContainText('only partly loaded');await expect(money).toContainText('Pending · Over 15 days');await expect(money.getByRole('table')).toContainText('United Bank Limited');
 const pipeline=page.getByRole('region',{name:'Sales pipeline'});
 await expect(pipeline.getByText('With the customer',{exact:true})).toBeVisible({timeout:30000});
 const programmes=page.getByRole('region',{name:'Bank programmes · after the sale'}).getByRole('table');await expect(programmes).toContainText('UBL UPS 250');await expect(programmes.getByRole('row',{name:/UBL UPS 250/})).toContainText('120');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:'test-results/control-centre-mobile.png',fullPage:true});
 await page.setViewportSize({width:1280,height:900});
 await page.screenshot({path:'test-results/control-centre-desktop.png',fullPage:true});
 // A decision card opens that queue on the existing Dashboard.
 await decisions.getByRole('button',{name:/^Jobs awaiting closure /}).click();
 await expect(page.getByRole('heading',{name:'Jobs awaiting closure',exact:true})).toBeVisible();
 await menu.getByRole('button',{name:'Control Centre',exact:true}).click();
 await decisions.getByRole('button',{name:/^Quotations /}).click();
 await expect(page.getByRole('button',{name:/^Awaiting your approval \(/})).toBeVisible();
 // The old Dashboard is still in the menu.
 await expect(menu.getByRole('button',{name:'Dashboard',exact:true})).toBeVisible();
});
