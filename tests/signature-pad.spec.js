import { test, expect } from '@playwright/test';
import { loginAs, expectSuccessToast } from './support/app.js';
import { signInAs, restRequest, assertDenied, fetchEmployeeByEmail } from './support/supabase-api.js';

const openInbox = page => page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-signatures' }));

test('a signer draws or types a signature; nobody else can sign for them', async ({ page }) => {
    const [hr, other] = await Promise.all(['hr', 'manager'].map(signInAs));
    const staff = await fetchEmployeeByEmail('raka.frontend@demo.local');
    const name = `PW-sign-${Date.now()}.pdf`;
    const ids = [];
    const archive = await restRequest(hr, {
        method: 'POST', path: 'hr_document_archive',
        body: { employee_id: staff.employee_id, document_type: 'offer_letter', filename: name },
    });
    expect(archive.ok, archive.text).toBeTruthy();
    const archiveId = archive.data[0].id;
    for (const suffix of ['drawn', 'typed']) {
        const created = await restRequest(hr, {
            method: 'POST', path: 'document_signature_requests',
            body: { archive_id: archiveId, signer_employee_id: staff.employee_id, signer_role: 'employee', document_type: 'offer_letter', document_filename: `${suffix}-${name}`, status: 'pending' },
        });
        expect(created.ok, created.text).toBeTruthy();
        ids.push(created.data[0].id);
    }
    const row = async id => (await restRequest(hr, { path: `document_signature_requests?id=eq.${id}`, prefer: '' })).data[0];

    try {
        const attempt = await restRequest(other, {
            method: 'PATCH', path: `document_signature_requests?id=eq.${ids[0]}`, body: { status: 'signed', signature_type: 'drawn' },
        });
        expect(attempt.data).toEqual([]);
        assertDenied(await restRequest(hr, {
            method: 'PATCH', path: `document_signature_requests?id=eq.${ids[0]}`, body: { signature_type: 'forged' },
        }), 'unknown signature type');

        await loginAs(page, 'employee');
        await openInbox(page);
        const card = file => page.locator('#records-signatures .card.border').filter({ hasText: file });
        const panel = page.getByRole('dialog', { name: 'Sign document' });

        await card(`drawn-${name}`).getByRole('button', { name: 'Sign' }).click();
        await panel.getByRole('button', { name: 'Sign document' }).click();
        await expect(panel).toContainText('Draw your signature in the box first.');
        const box = await panel.locator('#sig-draw').boundingBox();
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 160, box.y + 20, { steps: 8 });
        await page.mouse.up();
        await panel.getByRole('button', { name: 'Sign document' }).click();
        await expectSuccessToast(page, /Signature submitted/);

        await card(`typed-${name}`).getByRole('button', { name: 'Sign' }).click();
        await panel.locator('label[for="sig-method-typed"]').click();
        await expect(panel.locator('#sig-name')).not.toHaveValue('');
        await panel.getByRole('button', { name: 'Sign document' }).click();
        await expect(card(`typed-${name}`)).toContainText('Signed');

        expect(await row(ids[0])).toMatchObject({ status: 'signed', signature_type: 'drawn' });
        expect(await row(ids[1])).toMatchObject({ status: 'signed', signature_type: 'typed' });
    } finally {
        await restRequest(hr, { method: 'DELETE', path: `hr_document_archive?id=eq.${archiveId}` });
    }
});
