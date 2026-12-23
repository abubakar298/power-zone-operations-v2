import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { actors, login } from './release-fixtures.js';

test('Operations and Procurement show the POC and a phone can call it', async ({ page }, info) => {
  await actors(page.request);
  const fixture = JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT ?? '3180'}.json`, 'utf8'));
  expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');
  expect(new URL(fixture.databaseUrl).hostname).toBe('127.0.0.1');
  const pool = new pg.Pool({ connectionString: fixture.databaseUrl, max: 1 });
  const head = `poc-head-${randomUUID()}@example.test`, siteId = 'e2e-poc-site-' + randomUUID();
  try {
    await pool.query("INSERT INTO users(id,email,display_name,role,password_hash) SELECT gen_random_uuid(),$1,'POC Head','Operations',password_hash FROM users WHERE email='admin@example.test'", [head]);
    await pool.query("INSERT INTO operations_board_access(user_id,kind,granted_by) SELECT m.id,'head',a.id FROM users m CROSS JOIN users a WHERE m.email=$1 AND a.email='admin@example.test'", [head]);
    await pool.query("INSERT INTO procurement_access(user_id,capability,granted_reason) SELECT id,'buyer','E2E' FROM users WHERE email=$1", [head]);
    const admin = (await pool.query("SELECT id FROM users WHERE email='admin@example.test'")).rows[0].id;
    await pool.query('INSERT INTO operations_board_sites(id,created_by) VALUES($1,$2)', [siteId, admin]);
    await pool.query("INSERT INTO operations_board_versions(site_id,version,snapshot,action,reason,request_key,created_by) VALUES($1,1,$2,'Source imported','E2E POC',$3,$4)", [siteId, { id: siteId, name: 'POC site', ipo: 'IPO-POC-1', stage: 'received', documents: [] }, randomUUID(), admin]);
    await login(page.request, head);
    const route = '/operations/sites/' + encodeURIComponent(siteId);
    const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Site contact', exact: true }) });

    // A dropped connection can be tried again without leaving the page.
    await page.route('**/api/operations-board/sites/*/contact', r => r.abort(), { times: 1 });
    await page.goto(route);
    await panel.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(panel.getByText('Not recorded', { exact: true })).toHaveCount(2);

    // The real route: an old site without a linked order says so instead of hiding the rows.
    await page.goto(route);
    await expect(panel).toContainText('POC Name');
    await expect(panel.getByText('Not recorded', { exact: true })).toHaveCount(2);

    await page.route('**/api/operations-board/sites/*/contact', r => r.fulfill({ json: { pocName: 'Muhammad Usman Tariq', pocPhone: '0300-1234567 / 0311 7654321' } }));
    const line = { ipoId: randomUUID(), ipoNumber: 'IPO-POC-1', customer: 'United Bank Limited', site: 'POC site', pocName: 'Muhammad Usman Tariq', pocPhone: '0300-1234567', warehouse: null, itemId: 'CH-TEST-1', itemKey: 'CH-TEST-1', unit: 'No.', quantity: '2', sharedDispatchPending: false, expectedUseDate: null };
    await page.route('**/api/procurement/warehouse-stock', r => r.fulfill({ json: { warehouses: ['Lahore warehouse'], rows: [], reservations: [line, { ...line, ipoId: randomUUID(), ipoNumber: 'IPO-POC-2', pocName: '', pocPhone: '' }], unlinkedReservations: [], unlinkedIncoming: [], canCreateRequest: true } }));
    for (const [name, width, height] of [['desktop', 1366, 800], ['phone', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(route);
      await expect(panel).toContainText('Muhammad Usman Tariq');
      await expect(panel.getByRole('link')).toHaveCount(2);
      await expect(panel.getByRole('link').first()).toHaveAttribute('href', 'tel:03001234567');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`site-${name}.png`) });

      await page.goto('/dashboard#workspace=warehouse-stock');
      await page.getByText('Warehouse unassigned · 2 reservation lines').click();
      const table = page.getByRole('table').filter({ hasText: 'POC Name' });
      await expect(table.getByRole('row').nth(1).getByRole('link', { name: '0300-1234567' })).toHaveAttribute('href', 'tel:03001234567');
      await expect(table.getByRole('row').nth(2).getByText('Not recorded', { exact: true })).toHaveCount(2);
      await table.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`procurement-${name}.png`) });
    }
  } finally {
    await pool.end();
  }
});
