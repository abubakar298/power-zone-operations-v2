import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {actors,login} from './release-fixtures.js';

test('Coordination corrects a site branch code in Databases, with a reason, and nothing else about the site changes',async({page})=>{
 await actors(page.request);await login(page.request,'coordinator-release@example.test');
 const fixture=JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT??'3180'}.json`,'utf8'));
 expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');expect(new URL(fixture.databaseUrl).hostname).toBe('127.0.0.1');
 const pool=new pg.Pool({connectionString:fixture.databaseUrl,max:1});
 try{
  const name=`Branch code test ${Date.now()}`,id=Number((await pool.query("INSERT INTO sites(id,customer_id,name,code,location,status) SELECT max(id)+1,5,$1,'0099','Lahore','Active' FROM sites RETURNING id",[name])).rows[0].id);
  await page.goto('/dashboard#workspace=masters');await page.getByRole('tab',{name:/^Sites/}).click();
  await page.getByLabel('Search sites',{exact:true}).fill(name);
  const row=page.getByRole('row').filter({hasText:name});await expect(row).toContainText('0099');
  await row.getByRole('button',{name:/^Edit Branch Code/}).click();
  const window=page.getByRole('dialog',{name:'Update Branch Code'});await expect(window.getByLabel('New branch code',{exact:true})).toHaveValue('0099');
  // Without a reason nothing is saved.
  await window.getByLabel('New branch code',{exact:true}).fill('0042');await window.getByRole('button',{name:'Save Branch Code',exact:true}).click();
  await expect(window.getByRole('alert')).toContainText('reason');
  page.on('dialog',d=>void d.accept());
  await window.getByLabel('Reason for change',{exact:true}).fill('Bank corrected the branch code');await window.getByRole('button',{name:'Save Branch Code',exact:true}).click();
  await expect(window).toHaveCount(0);await expect(row).toContainText('0042');
  expect((await pool.query('SELECT name,code,location,status,customer_id FROM sites WHERE id=$1',[id])).rows[0]).toEqual({name,code:'0042',location:'Lahore',status:'Active',customer_id:5});
  expect((await pool.query("SELECT action FROM audit_log WHERE action LIKE 'master.site-code.changed:%'")).rows.some(r=>r.action.includes('"before":"0099"')&&r.action.includes('"after":"0042"')&&r.action.includes('Bank corrected the branch code'))).toBe(true);
  // Only the branch code is offered here, never the site's other details or a new site.
  await expect(row.getByRole('button')).toHaveCount(1);
 }finally{await pool.end();}
});
