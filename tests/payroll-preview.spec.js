import { test, expect } from '@playwright/test';
import { loginAs, openSidebarLink, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, fetchEmployeeByEmail } from './support/supabase-api.js';

const csv = rows => ({
    name: 'payroll.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['employee_id,payroll_period,basic_salary,pph21', ...rows].join('\n')),
});

test('payroll CSV is previewed, errors block it, and overwrites are shown', async ({ page }) => {
    const hr = await signInAs('hr');
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const stored = async () => (await restRequest(hr, {
        path: `hr_payroll_records?payroll_period=eq.2031-05&employee_id=eq.${staff.employee_id}`, prefer: '',
    })).data;

    await loginAs(page, 'hr');
    await openSidebarLink(page, 'Documents', 'HR Documents');
    await page.locator('#doc-type-select').selectOption('payslip');
    const input = page.locator('#doc-payroll-import-input');
    const panel = page.getByRole('dialog', { name: 'Check payroll import' });

    try {
        await input.setInputFiles(csv([`${staff.employee_id},2031-05,1000000,50000`, 'NOBODY,2031-05,1000000,0']));
        await expect(panel).toContainText('1 new, 0 overwriting, 1 with errors.');
        await expect(panel).toContainText('No employee has the ID NOBODY.');
        await expect(panel.getByRole('button', { name: /Import/ })).toHaveCount(0);
        await panel.getByRole('button', { name: 'Close', exact: true }).last().click();
        expect(await stored()).toHaveLength(0);

        await input.setInputFiles(csv([`${staff.employee_id},2031-05,1000000,50000`]));
        await panel.getByRole('button', { name: 'Import 1 row(s)' }).click();
        await expectSuccessToast(page, /1 payroll row\(s\) imported/);

        await input.setInputFiles(csv([`${staff.employee_id},2031-05,2000000,50000`]));
        await expect(panel).toContainText('0 new, 1 overwriting, 0 with errors.');
        await expect(panel).toContainText('950.000');
        expect(Number((await stored())[0].basic_salary)).toBe(1000000);
    } finally {
        await restRequest(hr, { method: 'DELETE', path: 'hr_payroll_records?payroll_period=eq.2031-05' });
    }
});
