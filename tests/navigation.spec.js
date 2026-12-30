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

    test('tables become labelled cards and filters fold away', async ({ page }) => {
        await loginAs(page, 'hr');
        await page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-leave' }));
        const view = page.locator('#records-leave');
        await expect(view.locator('table.stack-table').first()).toBeAttached();
        const from = view.locator('#leave-filter-from');
        await expect(from).toBeHidden();
        await view.getByRole('button', { name: 'Filters' }).first().click();
        await expect(view.getByRole('button', { name: 'Filters', expanded: true })).toHaveCount(1);
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(width).toBeLessThanOrEqual(390);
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

test('a list that fails to load says so and can be retried', async ({ page }) => {
    await loginAs(page, 'hr');
    let fail = true;
    await page.route('**/rest/v1/attendance_records*', route => (fail
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' })
        : route.continue()));
    await page.evaluate(() => window.__app.switchTab('tab-records', { recordsView: 'records-attendance' }));
    const log = page.locator('#att-log-body');
    await expect(log).toContainText('Could not load the attendance log.');
    await expect(log).not.toContainText('boom');
    fail = false;
    await log.getByRole('button', { name: 'Try again' }).click();
    await expect(log).not.toContainText('Could not load');
});

test('HR is only offered the settings pages it can use', async ({ page }) => {
    await loginAs(page, 'hr');
    const sidebar = page.locator('#sidebar-nav, .sidebar').first();
    await expect(sidebar).toContainText('Audit Log');
    await expect(sidebar).not.toContainText('Branding & Layout');
    await expect(sidebar).not.toContainText('Users & Roles');
    await expect(sidebar).not.toContainText('Organization Map');
});
