import { test, expect } from '@playwright/test';
import { loginAs } from './support/app.js';
import { signInAs, restRequest, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

const setApprovalRequired = async (token, value) => {
    const result = await restRequest(token, {
        method: 'POST',
        path: 'app_settings?on_conflict=key',
        body: { key: 'kpi_hr_approval_required', value },
        prefer: 'resolution=merge-duplicates',
    });
    expect(result.ok, result.text).toBeTruthy();
};

test('a manager cannot write an approved KPI target while HR approval is required', async () => {
    const admin = await signInAs('superadmin');
    const manager = await signInAs('manager');
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const kpi = await restRequest(admin, {
        method: 'POST',
        path: 'kpi_definitions',
        body: { name: `PW Guard ${Date.now()}`, category: 'General', effective_period: '2031-01', approval_status: 'approved' },
    });
    const kpiId = kpi.data?.[0]?.id;
    expect(kpiId, kpi.text).toBeTruthy();

    const version = (status, versionNo) => restRequest(manager, {
        method: 'POST',
        path: 'employee_kpi_target_versions',
        body: { employee_id: staff.employee_id, kpi_id: kpiId, effective_period: '2031-01', version_no: versionNo, target_value: 5, status },
    });

    await setApprovalRequired(admin, 'true');
    try {
        assertDenied(await version('approved', 1), 'approved target');
        assertDenied(await restRequest(manager, { method: 'PATCH', path: `kpi_definitions?id=eq.${kpiId}`, body: { target: 1 } }), 'approved definition');
        const pending = await version('pending', 2);
        expect(pending.ok, pending.text).toBeTruthy();
    } finally {
        await setApprovalRequired(admin, 'false');
        await restRequest(admin, { method: 'DELETE', path: 'employee_kpi_target_versions?effective_period=eq.2031-01' });
        await restRequest(admin, { method: 'DELETE', path: `kpi_definitions?id=eq.${kpiId}` });
    }
});

test('superadmin can delete a competency configuration', async ({ page }) => {
    const admin = await signInAs('superadmin');
    const position = `PW Delete ${Date.now()}`;
    const created = await restRequest(admin, { method: 'POST', path: 'competency_config', body: { position_name: position, competencies: [] } });
    expect(created.ok, created.text).toBeTruthy();

    await loginAs(page, 'superadmin');
    await page.evaluate(name => { window.__app.deletePositionConfig(name); }, position);
    await page.locator('.swal2-confirm').filter({ hasText: 'Delete' }).click();

    await expect.poll(async () => {
        const rows = await restRequest(admin, { path: `competency_config?select=position_name&position_name=eq.${encodeURIComponent(position)}`, prefer: '' });
        return rows.data.length;
    }).toBe(0);
});

test('headcount request and recruitment views are wired to one form each', async ({ page }) => {
    await loginAs(page, 'superadmin');
    await page.evaluate(() => window.__app.switchTab('tab-employees', { employeesView: 'employees-planning' }));
    await page.locator('[data-mp-tab="requests"]').click();

    const plan = page.locator('#mpr-plan-id');
    await expect(plan).toBeVisible();
    await expect.poll(() => plan.locator('option').count()).toBeGreaterThan(1);
    await plan.selectOption({ index: 1 });
    await expect(page.locator('#mpr-department')).not.toHaveValue('');

    await page.locator('[data-mp-tab="recruitment"]').click();
    await expect(page.locator('#employees-recruitment')).toBeVisible();
    await expect.poll(() => page.locator('#mpc-request-id option').count()).toBeGreaterThan(1);
});
