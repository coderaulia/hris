import { test, expect } from '@playwright/test';
import { loginAs, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

const openAttendance = page => page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-attendance' }));

async function punch(token, employeeId) {
    const result = await restRequest(token, {
        method: 'POST',
        path: 'attendance_records',
        body: { employee_id: employeeId, event_type: 'clock_in', event_time: new Date(Date.now() - 26 * 3600e3).toISOString() },
    });
    expect(result.ok, result.text).toBeTruthy();
    return result.data[0].id;
}

const correct = (token, id) => restRequest(token, {
    method: 'POST',
    path: 'rpc/correct_attendance',
    body: { p_record_id: id, p_event_type: 'clock_out', p_event_time: new Date().toISOString(), p_reason: 'Trying it' },
});

test('HR corrects a punch with a reason; employees and managers cannot', async ({ page }) => {
    const [employee, manager, hr] = await Promise.all(['employee', 'manager', 'hr'].map(signInAs));
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const hrPerson = await fetchEmployeeByEmail('hr@demo.local');
    const id = await punch(employee, staff.employee_id);
    const ownId = await punch(hr, hrPerson.employee_id);

    assertDenied(await correct(employee, id), 'employee correction');
    assertDenied(await correct(manager, id), 'manager correction');
    assertDenied(await correct(hr, ownId), 'HR correcting their own punch');
    assertDenied(await restRequest(hr, { method: 'PATCH', path: `attendance_records?id=eq.${id}`, body: { note: 'x' } }), 'direct update');

    await loginAs(page, 'hr');
    await openAttendance(page);
    await page.locator(`.att-fix-btn[data-id="${id}"]`).click();
    const panel = page.getByRole('dialog', { name: /Correct a punch/ });
    await panel.getByRole('button', { name: 'Save correction' }).click();
    await expect(panel).toContainText('Say why the punch is being changed.');
    await panel.locator('#att-fix-type').selectOption('clock_out');
    await panel.locator('#att-fix-reason').fill('Left at the end of the day');
    await panel.getByRole('button', { name: 'Save correction' }).click();
    await expectSuccessToast(page, /Punch corrected/);

    const history = await restRequest(hr, { path: `attendance_corrections?record_id=eq.${id}`, prefer: '' });
    expect(history.data).toHaveLength(1);
    expect(history.data[0]).toMatchObject({ reason: 'Left at the end of the day', old_event_type: 'clock_in', new_event_type: 'clock_out' });
});

test.describe('office locations', () => {
    test.use({ geolocation: { latitude: -6.2, longitude: 106.816666 }, permissions: ['geolocation'] });

    test('HR adds and deactivates a location; employees cannot', async ({ page }) => {
        const name = `PW Site ${Date.now()}`;
        const employee = await signInAs('employee');
        assertDenied(await restRequest(employee, {
            method: 'POST', path: 'attendance_work_sites', body: { name, latitude: 0, longitude: 0 },
        }), 'employee adding a site');

        await loginAs(page, 'hr');
        await openAttendance(page);
        await page.locator('[data-site="add"]').click();
        const panel = page.getByRole('dialog', { name: 'Add office location' });
        await panel.locator('#site-name').fill(name);
        await panel.getByRole('button', { name: 'Use my current location' }).click();
        await expect(panel.locator('#site-lat')).toHaveValue('-6.200000');
        await panel.getByRole('button', { name: 'Save location' }).click();
        await expectSuccessToast(page, /Location saved/);

        const row = page.locator('#att-sites-body tr').filter({ hasText: name });
        await row.getByRole('button', { name: 'Deactivate' }).click();
        await expect(row).toContainText('Off');
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(row).toContainText('Active');

        const hr = await signInAs('hr');
        await restRequest(hr, { method: 'DELETE', path: `attendance_work_sites?name=eq.${encodeURIComponent(name)}` });
    });
});
