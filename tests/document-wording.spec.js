import { test, expect } from '@playwright/test';
import { loginAs, openSidebarLink, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, assertDenied } from './support/supabase-api.js';

test('HR picks and saves legal wording; employees cannot', async ({ page }) => {
    const [employee, hr] = await Promise.all(['employee', 'hr'].map(signInAs));
    const wording = `PW sanction wording ${Date.now()}`;
    assertDenied(await restRequest(employee, {
        method: 'POST', path: 'hr_document_reference_options',
        body: { group_key: 'termination_sanction', option_key: 'pw', option_label: 'pw', option_value: 'pw' },
    }), 'employee adding wording');

    try {
        await loginAs(page, 'hr');
        await openSidebarLink(page, 'Documents', 'HR Documents');
        await page.locator('#doc-type-select').selectOption('termination_letter');

        await page.locator('[data-doc-reference="legal_basis"]').selectOption('UU Ketenagakerjaan');
        await expect(page.locator('[data-doc-field="legal_basis"]')).toHaveValue('UU Ketenagakerjaan');

        const field = page.locator('[data-doc-field="sanction_text"]');
        await field.fill(wording);
        await page.locator('[data-doc-reference-save="sanction_text"]').click();
        await expectSuccessToast(page, /Wording saved/);
        await field.fill('First clause.');
        await page.locator('[data-doc-reference="sanction_text"]').selectOption(wording);
        await expect(field).toHaveValue(`First clause.\n${wording}`);
    } finally {
        await restRequest(hr, { method: 'DELETE', path: 'hr_document_reference_options?group_key=eq.termination_sanction' });
    }
});
