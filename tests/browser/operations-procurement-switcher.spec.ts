import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { actors, login } from './release-fixtures.js';

test('Moaz switches between Operations and Procurement and can raise requests', async ({ page }) => {
  await actors(page.request);
  const fixture = JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT ?? '3180'}.json`, 'utf8'));
  expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');
  expect(new URL(fixture.databaseUrl).hostname).toBe('127.0.0.1');
  const pool = new pg.Pool({ connectionString: fixture.databaseUrl });
  const email = 'moaz@powerzone.com.pk';
  try {
    await pool.query("INSERT INTO users(id,email,display_name,role,password_hash) SELECT gen_random_uuid(),$1,'Moaz Ahsan','Operations',password_hash FROM users WHERE email='admin@example.test'", [email]);
    await pool.query("INSERT INTO operations_board_access(user_id,kind,granted_by) SELECT m.id,'head',a.id FROM users m CROSS JOIN users a WHERE m.email=$1 AND a.email='admin@example.test'", [email]);
    await pool.query(await readFile('migrations/304_moaz_procurement_access.sql', 'utf8'));
    const headers = await login(page.request, email);
    const access = await (await page.request.get('/api/procurement/me')).json();
    expect(access).toMatchObject({ buyer: true, approver: false, operationsBoard: true });

    await page.goto('/operations/sites');
    const select = async (area: string) => {
      await page.getByRole('button', { name: 'View as', exact: true }).click();
      const menu = page.getByRole('navigation', { name: 'View department workspace' });
      await expect(menu.getByRole('button')).toHaveText(['Procurement', 'Operations']);
      await menu.getByRole('button', { name: area, exact: true }).click();
    };
    await select('Procurement');
    await expect(page.getByRole('heading', { name: 'Stock overview' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create request', exact: true })).toBeVisible();
    const created = await page.request.post('/api/procurement/requests', { headers, data: { title: 'Moaz purchase request' } });
    expect(created.status(), await created.text()).toBe(200);
    await select('Operations');
    await expect(page.getByRole('heading', { name: 'Site updates' })).toBeVisible();
  } finally {
    await pool.end();
  }
});

test('After the handover Hamza Mir switches between both workspaces and Management opens them through Hamza', async ({ page }) => {
  await actors(page.request);
  const fixture = JSON.parse(await readFile(`.local/e2e-fixture-${process.env.PZ_E2E_PORT ?? '3180'}.json`, 'utf8'));
  expect(fixture.marker).toBe('power-zone-disposable-browser-fixture-v1');
  expect(new URL(fixture.databaseUrl).hostname).toBe('127.0.0.1');
  const pool = new pg.Pool({ connectionString: fixture.databaseUrl, max: 1 });
  const moaz = 'moaz@powerzone.com.pk', hamza = 'hamza-handover@example.test';
  try {
    await pool.query("INSERT INTO users(id,email,display_name,role,password_hash) SELECT gen_random_uuid(),v.email,v.name,'Operations',a.password_hash FROM users a CROSS JOIN (VALUES($1,'Moaz Ahsan'),($2,'Hamza Mir')) v(email,name) WHERE a.email='admin@example.test' ON CONFLICT DO NOTHING", [moaz, hamza]);
    await pool.query("INSERT INTO operations_board_access(user_id,kind,granted_by) SELECT m.id,'head',a.id FROM users m CROSS JOIN users a WHERE m.email=$1 AND a.email='admin@example.test' ON CONFLICT DO NOTHING", [moaz]);
    await pool.query("INSERT INTO procurement_access(user_id,capability,granted_reason) SELECT id,'buyer','browser fixture' FROM users WHERE email=$1 ON CONFLICT DO NOTHING", [hamza]);
    await pool.query('BEGIN;' + (await readFile('migrations/338_operations_head_handover.sql', 'utf8')) + 'COMMIT;');
    const select = async (area: string) => {
      await page.getByRole('button', { name: 'View as', exact: true }).click();
      await page.getByRole('navigation', { name: 'View department workspace' }).getByRole('button', { name: area, exact: true }).click();
    };
    const operations = page.getByRole('heading', { name: 'Site updates', exact: true }), procurement = page.getByRole('heading', { name: 'Stock overview', exact: true });

    await login(page.request, hamza);
    await page.goto('/dashboard');
    await expect(procurement).toBeVisible();
    await select('Operations');
    await expect(operations).toBeVisible();
    await page.reload();
    await expect(operations).toBeVisible();
    await expect(page.getByRole('button', { name: 'Batch planning' }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/hamza-operations.png' });
    await select('Procurement');
    await expect(procurement).toBeVisible();
    await page.screenshot({ path: 'test-results/hamza-procurement.png' });

    await login(page.request, moaz);
    expect((await page.request.get('/api/operations-board/sites')).status()).toBe(403);
    expect((await page.request.get('/api/procurement/requests')).status()).toBe(403);

    await login(page.request, 'management-release@example.test');
    await page.goto('/dashboard');
    await select('Operations');
    await expect(operations).toBeVisible();
    await expect(page.getByRole('region', { name: 'Acting as another person' })).toContainText('Hamza Mir (Operations)');
    // Only Management's own switch is shown, not Hamza's as well.
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('button', { name: 'View as', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Batch planning' }).first().click();
    await expect(page.getByRole('heading', { name: 'Batch planning', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Batch planning', exact: true })).toBeVisible();
    await select('Procurement');
    await expect(procurement).toBeVisible();
  } finally {
    await pool.end();
  }
});
