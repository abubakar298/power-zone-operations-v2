import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';
test('Parent selection retains selected sites across pages and searches all requests',async({page})=>{
 await actors(page.request);await login(page.request);
 const sources=Array.from({length:23},(_,i)=>({siteId:'page-site-'+i,siteName:'Pagination site '+String(i).padStart(2,'0'),customer:'UBL',ipo:'IPO-'+i,sourceKind:'ipo',basisId:'basis-'+i,authorization:'approved-ipo-boq',dispatchDate:'2026-11-01'}));
 await page.route('**/api/material-dispatches/**',r=>{const path=new URL(r.request().url()).pathname;if(path.endsWith('/access'))return r.fulfill({json:{kind:'management'}});if(path.endsWith('/intake'))return r.fulfill({json:{sources,registeredPending:[],catalogue:[],warehouses:['Lahore warehouse'],operationsBatches:[]}});if(path.endsWith('/site-plans'))return r.fulfill({json:{plans:[]}});return r.fulfill({json:{drafts:[]}});});
 await page.goto('/inventory/materials');const table=page.locator('.ob-table').last(),pager=page.getByRole('navigation',{name:'sites pages'});await expect(table.locator('tbody tr')).toHaveCount(10);
 await page.goto('/inventory');await page.getByRole('button',{name:'Create Parent DO',exact:true}).click();await page.getByRole('checkbox',{name:'Select Pagination site 00',exact:true}).check();await pager.getByRole('button',{name:'Next',exact:true}).click();await page.getByRole('checkbox',{name:'Select Pagination site 10',exact:true}).check();await pager.getByRole('button',{name:'Next',exact:true}).click();await expect(table.locator('tbody tr')).toHaveCount(3);await expect(page.getByRole('button',{name:'Continue to Parent DO (2)',exact:true})).toBeEnabled();await pager.getByRole('button',{name:'Previous',exact:true}).click();await expect(page.getByRole('checkbox',{name:'Select Pagination site 10',exact:true})).toBeChecked();
 await page.getByRole('searchbox',{name:'Search IPO or site',exact:true}).fill('Pagination site 22');await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table).toContainText('Pagination site 22');await expect(pager).toHaveCount(0);await page.getByRole('searchbox',{name:'Search IPO or site',exact:true}).fill('');await expect(pager).toContainText('Page 1 of 3');await expect(page.getByRole('checkbox',{name:'Select Pagination site 00',exact:true})).toBeChecked();
});
test('Projects browse ten at a time and search resets to the first page',async({page})=>{
 await actors(page.request);await login(page.request);
 const documents=Array.from({length:23},(_,i)=>({id:'project-doc-'+i,project_key:'project-'+i,customer:'UBL',site:'Paging project '+String(i).padStart(2,'0'),type:'BOQ',resource:'boq',family:'solar',number:'BOQ-'+i,created_at:'2026-10-'+String(i+1).padStart(2,'0')+'T10:00:00Z'}));
 await page.route('**/api/coordinator?scope=mine',r=>r.fulfill({json:{tasks:[]}}));await page.route('**/api/coordinator/projects',r=>r.fulfill({json:{documents}}));await page.route('**/api/boqs/drafts',r=>r.fulfill({json:{drafts:[]}}));
 await page.goto('/dashboard#workspace=projects&viewAs=Coordinator');const table=page.locator('.coordinator-library table'),pager=page.getByRole('navigation',{name:'projects pages'});await expect(table.locator('tbody tr')).toHaveCount(10);await expect(table.locator('tbody tr').first()).toContainText('Paging project 22');await pager.getByRole('button',{name:'Next'}).click();await expect(table.locator('tbody tr').first()).toContainText('Paging project 12');await expect(table.locator('tbody tr').first().locator('td').first()).toHaveText('11');await pager.getByRole('button',{name:'Next'}).click();await expect(table.locator('tbody tr')).toHaveCount(3);await page.getByRole('searchbox',{name:'Search projects and documents'}).fill('Paging project 00');await expect(table.locator('tbody tr')).toHaveCount(1);await page.getByRole('searchbox',{name:'Search projects and documents'}).fill('');await expect(pager).toContainText('Page 1 of 3');
});
test('Physical document search pages ten rows and resets after filters change',async({page})=>{
 await actors(page.request);await login(page.request);
 const sites=Array.from({length:23},(_,i)=>({id:'physical-'+i,name:'Document site '+String(i).padStart(2,'0'),ipo:'IPO-'+i,documents:[{id:'doc-'+i,label:'Delivery DO',location:'At site',date:'2026-11-'+String(i+1).padStart(2,'0'),evidence:[]}]}));
 await page.route('**/api/accounts-workspace/physical-documents',r=>r.fulfill({json:{sites}}));
 await page.goto('/dashboard#workspace=finance&viewAs=Accounts&accountsTab=Physical+Documents');
 const table=page.locator('.physical-documents-table'),rows=table.locator('tbody > tr:not(.pz-pagination-row)'),pager=table.getByRole('navigation');
 await expect(rows).toHaveCount(10);await expect(pager).toContainText('Page 1 of 3');
 await pager.getByRole('button',{name:'Next',exact:true}).click();await expect(rows).toHaveCount(10);await expect(pager).toContainText('Page 2 of 3');
 await pager.getByRole('button',{name:'Next',exact:true}).click();await expect(rows).toHaveCount(3);await expect(pager.getByRole('button',{name:'Next',exact:true})).toBeDisabled();
 await pager.getByRole('button',{name:'Previous',exact:true}).click();await expect(rows).toHaveCount(10);
 await page.getByRole('searchbox',{name:'Search IPO, site or TCS number'}).fill('Document site 00');await expect(rows).toHaveCount(1);await expect(pager).toHaveCount(0);
 await page.getByRole('searchbox',{name:'Search IPO, site or TCS number'}).fill('');await expect(pager).toContainText('Page 1 of 3');
 await page.screenshot({path:'test-results/physical-documents-ten-per-page.png',fullPage:true});
});
