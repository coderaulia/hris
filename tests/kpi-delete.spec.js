import { test, expect } from '@playwright/test';
import { loginAs } from './support/app.js';

const title = page => page.locator('#content-title');

test('a manager is told why an approved KPI cannot be deleted', async ({ page }) => {
    // Switch the approval rule on for this page only.
    await page.route('**/rest/v1/app_settings*', async route => {
        const response = await route.fetch();
        const rows = await response.json();
        if (!Array.isArray(rows)) return route.fulfill({ response });
        const others = rows.filter(row => row.key !== 'kpi_hr_approval_required');
        await route.fulfill({ response, json: [...others, { key: 'kpi_hr_approval_required', value: 'true' }] });
    });
    await loginAs(page, 'manager');
    await page.evaluate(() => window.__app.handleSidebarItemClick('nav-assessment-kpi'));
    await page.getByRole('button', { name: 'Delete KPI', exact: true }).first().click();
    await expect(page.locator('.swal2-popup')).toContainText('Only HR or a Super Admin can delete an approved KPI');
});
