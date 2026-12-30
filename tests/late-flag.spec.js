import { test, expect } from '@playwright/test';
import { loginAs, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

const openView = (page, recordsView) => page.evaluate(view => window.__app.switchTab('tab-records', { recordsView: view }), recordsView);

test('late punches are flagged from the default shift, which HR can change', async ({ page }) => {
    const [employee, manager, hr] = await Promise.all(['employee', 'manager', 'hr'].map(signInAs));
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    // A Wednesday with no seeded punches, assignments or holidays: 09:00 in Jakarta.
    const created = await restRequest(employee, {
        method: 'POST', path: 'attendance_records',
        body: { employee_id: staff.employee_id, event_type: 'clock_in', event_time: '2026-06-10T02:00:00Z', latitude: -6.2, longitude: 106.8 },
    });
    expect(created.ok, created.text).toBeTruthy();
    const id = created.data[0].id;
    const name = `PW default ${Date.now()}`;
    const shift = { name, start_time: '10:00', end_time: '18:00', is_default: true };
    const row = () => page.locator('#att-log-body tr').filter({ has: page.locator(`.att-fix-btn[data-id="${id}"]`) });

    try {
        assertDenied(await restRequest(employee, { method: 'POST', path: 'work_shifts', body: shift }), 'employee default shift');
        assertDenied(await restRequest(manager, { method: 'POST', path: 'work_shifts', body: shift }), 'manager default shift');

        await loginAs(page, 'hr');
        await openView(page, 'records-attendance');
        // Built-in default: 08:00 with 15 minutes grace.
        await expect(row()).toContainText('Late 60 min');
        await expect(row().getByRole('link')).toHaveAttribute('href', /google\.com\/maps.*-6\.2%2C106\.8/);

        await openView(page, 'records-overtime');
        await page.locator('#records-overtime').getByRole('button', { name: /Shifts/ }).first().click();
        await page.locator('#shift-name').fill(name);
        await page.locator('#shift-start').fill('10:00');
        await page.locator('#shift-end').fill('18:00');
        await page.locator('#shift-default').check();
        await page.getByRole('button', { name: 'Add shift' }).click();
        await expectSuccessToast(page, /Shift saved/);

        await openView(page, 'records-attendance');
        await expect(row()).toContainText('10 Jun 2026');
        await expect(row()).not.toContainText('Late');
    } finally {
        await restRequest(hr, { method: 'DELETE', path: `work_shifts?name=eq.${encodeURIComponent(name)}` });
    }
});
