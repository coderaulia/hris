import { test, expect } from '@playwright/test';
import { loginAs } from './support/app.js';
import { signInAs, restRequest, uploadFile, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

test('sick leave needs an attachment in the form and in the database', async ({ page }) => {
    const [employee, hr] = await Promise.all(['employee', 'hr'].map(signInAs));
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const types = await restRequest(employee, { path: 'leave_types?select=id,code', prefer: '' });
    const typeId = code => types.data.find(type => type.code === code).id;
    const request = (code, path) => restRequest(employee, {
        method: 'POST', path: 'leave_requests',
        body: {
            employee_id: staff.employee_id, leave_type_id: typeId(code), start_date: '2031-03-03', end_date: '2031-03-03',
            days_count: 1, status: 'pending', attachment_storage_path: path,
        },
    });

    try {
        assertDenied(await request('sakit', null), 'sick leave without a file');
        assertDenied(await request('cuti_spesial', 'someone-else/file.pdf'), "a file in another person's folder");
        assertDenied(await request('sakit', `${staff.employee_id}/pw/never-uploaded.pdf`), 'a path with no file');
        const note = `${staff.employee_id}/pw/note-${Date.now()}.pdf`;
        const upload = await uploadFile(employee, 'leave-attachments', note, '%PDF-1.4');
        expect(upload.ok, upload.text).toBeTruthy();
        const withFile = await request('sakit', note);
        expect(withFile.ok, withFile.text).toBeTruthy();
        const unpaid = await request('izin', null);
        expect(unpaid.ok, unpaid.text).toBeTruthy();

        await loginAs(page, 'employee');
        await page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-leave' }));
        await page.locator('#leave-type-select').selectOption({ label: 'Sakit' });
        await expect(page.locator('#leave-attachment-need')).toHaveText('(required)');
        await page.locator('#leave-start-date').fill('2031-03-04');
        await page.locator('#leave-end-date').fill('2031-03-04');
        await page.getByRole('button', { name: 'Submit Request' }).click();
        await expect(page.locator('#leave-request-form')).toContainText('This leave type needs a document');
        await expect(page.locator('#leave-request-form')).not.toContainText('∞');
    } finally {
        await restRequest(hr, { method: 'DELETE', path: 'leave_requests?start_date=eq.2031-03-03' });
    }
});
