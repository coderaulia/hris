import { test, expect } from '@playwright/test';
import { loginAs } from './support/app.js';

const title = page => page.locator('#content-title');

test('title and Back follow the current view', async ({ page }) => {
    await loginAs(page, 'hr');
    await expect(page.locator('#recordsPills')).toHaveCount(0);
    const open = id => page.evaluate(item => window.__app.handleSidebarItemClick(item), id);

    await open('nav-records-leave');
    await expect(title(page)).toHaveText('Leave Management');
    await expect(page).toHaveTitle(/^Leave Management - /);
    // A view opened from code, not from the menu, names itself too.
    await page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-attendance' }));
    await expect(title(page)).toHaveText('Live Attendance');

    await page.goBack();
    await expect(title(page)).toHaveText('Leave Management');
    await expect(page.locator('#records-leave')).toBeVisible();
    await page.goBack();
    await expect(title(page)).toHaveText('Dashboard');
    await page.goForward();
    await expect(title(page)).toHaveText('Leave Management');
});

test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('the bottom bar opens the main views and More holds the rest', async ({ page }) => {
        await loginAs(page, 'employee');
        const bar = page.getByRole('navigation', { name: 'Main' });
        await expect(bar.getByRole('button', { name: 'Approvals' })).toHaveCount(0);
        await bar.getByRole('button', { name: 'Leave' }).click();
        await expect(title(page)).toHaveText('Leave Management');
        await expect(bar.getByRole('button', { name: 'Leave' })).toHaveAttribute('aria-current', 'page');

        const sidebar = page.locator('#app-sidebar');
        await expect(sidebar).not.toBeInViewport();
        await bar.getByRole('button', { name: 'More' }).click();
        await expect(sidebar).toBeInViewport();
        await bar.getByRole('button', { name: 'More' }).click();
        await expect(sidebar).not.toBeInViewport();
    });
});

test('an employee starts on Home and can get to leave from it', async ({ page }) => {
    await loginAs(page, 'employee');
    await expect(title(page)).toHaveText('Home');
    const home = page.locator('#records-home');
    await expect(home.getByRole('heading', { name: 'Leave left' })).toBeVisible();
    await expect(home.getByRole('heading', { name: 'Documents to sign' })).toBeVisible();
    await expect(home.locator('#home-clock')).toContainText(/Clocked|Not clocked in/);
    await expect(home.locator('#home-leave li').first()).toContainText(/\d+(\.\d+)? days?/);
    await home.getByRole('button', { name: 'Request leave' }).click();
    await expect(title(page)).toHaveText('Leave Management');
});
