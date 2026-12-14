import {test,expect} from '@playwright/test';import {actors,login,password} from './release-fixtures.js';
test('IT support role can be created and opens team workspaces through audited View as and the Management portal look-only',async({page})=>{
 const headers=await actors(page.request);
 const create=await page.request.post('/api/accounts/create',{headers,data:{email:'it-support@example.test',displayName:'Umar Support Fixture',role:'IT Support',password,newPassword:password,confirmPassword:password}});expect(create.status()).toBe(201);
 await login(page.request,'it-support@example.test');await page.goto('/dashboard');
 await expect(page.getByRole('heading',{name:'IT Support',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'View as',exact:true}).click();await expect(page.getByRole('navigation',{name:'View department workspace'}).getByRole('button',{name:'Management',exact:true})).toBeVisible();
 await page.getByRole('navigation',{name:'View department workspace'}).getByRole('button',{name:'Design',exact:true}).click();
 await expect(page.getByRole('button',{name:'View as',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'IT Support',exact:true})).toHaveCount(0);
 const real=await(await page.request.get('/api/auth/session')).json();expect(real.user.role).toBe('IT Support');
 await page.getByRole('button',{name:'View as',exact:true}).click();await page.getByRole('navigation',{name:'View department workspace'}).getByRole('button',{name:'IT Support',exact:true}).click();await expect(page.getByRole('heading',{name:'IT Support',exact:true})).toBeVisible();
 await page.screenshot({path:'/tmp/pz-it-support-home.png',fullPage:false});
 // Management portal: look-only (the server refuses every save; see management-department-view.test.ts).
 await page.getByRole('button',{name:'View as',exact:true}).click();await page.getByRole('navigation',{name:'View department workspace'}).getByRole('button',{name:'Management',exact:true}).click();
 const bar=page.getByRole('region',{name:'Acting as another person'});await expect(bar).toContainText('(Management)');await expect(bar).toContainText('Look only: nothing can be saved or approved.');
 const menu=page.getByRole('navigation',{name:'Customer workspaces'});await expect(menu.getByRole('button',{name:'Control Centre',exact:true})).toBeVisible();await expect(menu.getByRole('button',{name:'Dashboard',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'View as',exact:true})).toHaveAttribute('title','Current view: Management (look only)');
 expect((await(await page.request.get('/api/auth/session')).json()).user.role).toBe('IT Support');
 await page.screenshot({path:'test-results/it-support-management-view.png',fullPage:false});
 await bar.getByRole('button',{name:'Stop viewing',exact:true}).click();await expect(page.getByRole('heading',{name:'IT Support',exact:true})).toBeVisible();await expect(bar).toHaveCount(0);
});
