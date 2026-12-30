import { test, expect } from '@playwright/test';
import { loginAs, openSidebarLink, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest } from './support/supabase-api.js';

test('a replaced template version can be compared and restored', async ({ page }) => {
    const [employee, hr] = await Promise.all(['employee', 'hr'].map(signInAs));
    const name = `PW History ${Date.now()}`;

    try {
        await loginAs(page, 'hr');
        await openSidebarLink(page, 'Documents', 'HR Documents');
        await page.locator('#doc-type-select').selectOption('offer_letter');
        await page.locator('#doc-manual-name').fill('History Candidate');
        await page.locator('#doc-manual-position').fill('Analyst');
        await page.locator('#doc-manual-department').fill('Finance');
        await page.locator('#doc-template-duplicate-btn').click();
        await page.locator('#doc-template-name-input').fill(name);
        await page.locator('#doc-surface-edit-btn').click();
        const editor = page.locator('#doc-template-canvas-editor');
        await editor.fill('First clause.\n\nThe salary is paid monthly.');
        await page.locator('#doc-template-save-btn').click();
        await expectSuccessToast(page, /saved successfully/);

        await page.locator('#doc-surface-edit-btn').click();
        await editor.fill('First clause.\n\nThe salary is paid weekly.');
        await page.locator('#doc-template-save-btn').click();
        await expectSuccessToast(page, /saved successfully/);

        await page.locator('#doc-template-history-btn').click();
        const panel = page.getByRole('dialog', { name: `History of ${name}` });
        await expect(panel.locator('.diff-removed')).toContainText('paid monthly');
        await expect(panel.locator('.diff-added')).toContainText('paid weekly');
        await panel.getByRole('button', { name: 'Restore this version' }).click();
        await expectSuccessToast(page, /Earlier version restored/);
        await page.locator('#doc-surface-edit-btn').click();
        await expect(editor).toContainText("paid monthly");

        const mine = await restRequest(hr, { path: `hr_document_templates?select=id&template_name=eq.${encodeURIComponent(name)}`, prefer: '' });
        const rows = id => `hr_document_template_history?template_id=eq.${id}`;
        expect((await restRequest(hr, { path: rows(mine.data[0].id), prefer: '' })).data).toHaveLength(2);
        expect((await restRequest(employee, { path: rows(mine.data[0].id), prefer: '' })).data).toHaveLength(0);
    } finally {
        await restRequest(hr, { method: 'DELETE', path: `hr_document_templates?template_name=eq.${encodeURIComponent(name)}` });
    }
});
