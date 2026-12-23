import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

// Owner request, 22 December 2026: a C&I price below PKR 15,500,000 per cabinet can be sent, and only Management approves it.
test('a C&I price below the minimum is sent with a warning and approved by Management only',async({page})=>{
 await actors(page.request);const coordinator=await login(page.request,'coordinator-release@example.test');
 const saved=await page.request.post('/api/cni',{headers:coordinator,data:{customerId:3,siteName:'Below minimum cabinet',siteCode:'BM01',quantity:2,presentation:'Inclusive',discount:'1000000'}});
 expect(saved.ok(),await saved.text()).toBe(true);
 await page.goto('/dashboard');await page.getByRole('button',{name:/^Management Review/}).click();
 const row=page.getByRole('row').filter({hasText:'Below minimum cabinet'});
 await expect(row).toContainText('Discount PKR 1,000,000 (3.03%)');await expect(row).not.toContainText('Below minimum price');
 await expect(row.getByRole('button',{name:'Record Approval',exact:true})).toBeVisible();
 await row.getByRole('button',{name:'Review',exact:true}).click();
 await page.getByRole('button',{name:'Revise Quotation',exact:true}).click();
 await page.getByLabel(/Proposed special discount amount/).fill('3000000');
 await expect(page.getByText('This price: PKR 15,000,000 per cabinet.')).toBeVisible();
 await page.getByText('This price: PKR 15,000,000 per cabinet.').scrollIntoViewIfNeeded();
 await page.screenshot({path:'test-results/cni-below-minimum-form.png'});
 let asked='';page.once('dialog',dialog=>{asked=dialog.message();void dialog.accept();});
 await page.getByRole('button',{name:'Save & send for approval',exact:true}).click();
 await expect(page.getByText(/only Management can approve it\./).first()).toBeVisible();
 expect(asked).toContain('Below the minimum price');
 await expect(page.getByRole('button',{name:'Record Approval',exact:true})).toHaveCount(0);
 await page.goto('/dashboard');await page.getByRole('button',{name:/^Management Review/}).click();
 await expect(row).toContainText('Below minimum price');await expect(row).toContainText('Discount PKR 3,000,000 (9.09%)');
 await expect(row.getByRole('button',{name:'Record Approval',exact:true})).toHaveCount(0);
 await row.scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/cni-below-minimum-coordinator.png'});
 await page.setViewportSize({width:375,height:812});await row.scrollIntoViewIfNeeded();
 await page.screenshot({path:'test-results/cni-below-minimum-mobile.png'});
 await page.setViewportSize({width:1280,height:720});

 await login(page.request,'management-release@example.test');await page.goto('/dashboard');
 await page.getByRole('button',{name:/^Quotations /}).click();
 await expect(row).toContainText('Below minimum price');await row.scrollIntoViewIfNeeded();
 await page.screenshot({path:'test-results/cni-below-minimum-management.png'});
 await row.getByRole('button',{name:'Approve',exact:true}).click();
 const confirm=page.getByRole('dialog',{name:'Approve quotation',exact:true});
 await expect(confirm).toContainText('BELOW MINIMUM PRICE');await confirm.getByRole('button',{name:'Approve',exact:true}).click();
 await expect(page.getByText(/approved — Ready to Send\./)).toBeVisible();
});
