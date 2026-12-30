import { test, expect } from '@playwright/test';
import { loginAs, openSidebarLink } from './support/app.js';

test('a page break in the template starts a new PDF page', async ({ page }) => {
    await loginAs(page, 'hr');
    await openSidebarLink(page, 'Documents', 'HR Documents');
    await page.locator('#doc-type-select').selectOption('offer_letter');
    await page.locator('#doc-manual-name').fill('Page Break Candidate');
    await page.locator('#doc-manual-position').fill('Analyst');
    await page.locator('#doc-manual-department').fill('Finance');

    await page.locator('#doc-surface-edit-btn').click();
    const editor = page.locator('#doc-template-canvas-editor');
    await editor.fill('Pasal 1\n\nFirst page text.');
    await page.locator('#doc-page-break-btn').click();
    await expect(editor.locator('.documents-page-break')).toHaveCount(1);
    await page.locator('#doc-surface-preview-btn').click();
    await expect(page.locator('#doc-preview .documents-preview-break')).toHaveCount(1);

    // Long contract: page count with and without a forced break.
    const pages = await page.evaluate(async () => {
        const { generateHrDocumentPdf } = await import('/src/lib/pdfTemplates.js');
        const paragraph = 'Pihak Kedua wajib melaksanakan pekerjaan sesuai perjanjian ini. '.repeat(6);
        const clauses = Array.from({ length: 40 }, (_, i) => [
            { type: 'paragraph', text: `Pasal ${i + 1}` },
            { type: 'paragraph', text: paragraph },
        ]).flat();
        const count = async body => (await generateHrDocumentPdf({
            type: 'employment_contract',
            employee: { id: 'X1', name: 'Test', position: 'Analyst' },
            template: { header_json: { title: 'Perjanjian Kerja' }, body_json: body },
        })).doc.getNumberOfPages();
        return {
            long: await count(clauses),
            oneHugeParagraph: await count([{ type: 'paragraph', text: paragraph.repeat(60) }]),
            short: await count([{ type: 'paragraph', text: 'A' }, { type: 'paragraph', text: 'B' }]),
            shortBroken: await count([{ type: 'paragraph', text: 'A' }, { type: 'page_break', text: '[page break]' }, { type: 'paragraph', text: 'B' }]),
        };
    });
    expect(pages.long).toBeGreaterThan(3);
    expect(pages.oneHugeParagraph).toBeGreaterThan(1);
    expect(pages.shortBroken).toBe(pages.short + 1);
});
