import { test, expect } from '@playwright/test';
import { loginAs, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

const openLeave = page => page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-leave' }));
const year = new Date().getFullYear();

test('HR manages leave types and entitlements; employees cannot', async ({ page }) => {
    const [employee, hr] = await Promise.all(['employee', 'hr'].map(signInAs));
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const name = `PW Cuti ${Date.now()}`;

    assertDenied(await restRequest(employee, {
        method: 'POST', path: 'leave_types', body: { code: 'pw_denied', name_id: name, name_en: name },
    }), 'employee adding a type');

    await loginAs(page, 'hr');
    await openLeave(page);
    await page.locator('[data-leave-admin="add-type"]').click();
    let panel = page.getByRole('dialog', { name: 'Add leave type' });
    await panel.locator('#type-name-id').fill(name);
    await panel.locator('#type-name-en').fill(name);
    await panel.locator('#type-quota').fill('5');
    await panel.getByRole('button', { name: 'Save type' }).click();
    await expectSuccessToast(page, /Leave type saved/);

    const types = await restRequest(hr, { path: `leave_types?name_id=eq.${encodeURIComponent(name)}`, prefer: '' });
    const typeId = types.data[0].id;
    assertDenied(await restRequest(employee, {
        method: 'POST', path: 'leave_balances',
        body: { employee_id: staff.employee_id, leave_type_id: typeId, year, entitled_days: 99 },
    }), 'employee granting themselves days');

    const row = page.locator('#leave-balances-body tr').filter({ hasText: staff.name }).filter({ hasText: name });
    await row.getByRole('button', { name: 'Edit' }).click();
    panel = page.getByRole('dialog', { name: new RegExp(name) });
    await panel.locator('#bal-entitled').fill('8');
    await panel.locator('#bal-carried').fill('1.5');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expectSuccessToast(page, /Balance saved/);
    await expect(row.locator('td').nth(6)).toHaveText('9.5');

    await restRequest(hr, { method: 'DELETE', path: `leave_balances?leave_type_id=eq.${typeId}` });
    await restRequest(hr, { method: 'DELETE', path: `leave_types?id=eq.${typeId}` });
});

test('the team balance report filters and exports to Excel', async ({ page }) => {
    await loginAs(page, 'hr');
    await openLeave(page);
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const body = page.locator('#leave-balances-body tr');
    await page.getByRole('searchbox', { name: 'Search name' }).fill(staff.name);
    await expect(body.first()).toContainText(staff.name);
    await expect(body.filter({ hasNotText: staff.name })).toHaveCount(0);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Excel' }).click();
    expect((await download).suggestedFilename()).toContain(`leave-balances-${year}`);
});

test('an employee does not see the team report', async ({ page }) => {
    await loginAs(page, 'employee');
    await openLeave(page);
    await expect(page.locator('#leave-request-form')).toBeVisible();
    await expect(page.locator('#leave-balances-card')).toHaveCount(0);
    await expect(page.locator('#leave-types-card')).toHaveCount(0);
});
