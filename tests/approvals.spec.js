import { test, expect } from '@playwright/test';

// UI coverage for the notification bell and approvals inbox. All Supabase traffic is mocked.

const employees = [
    { employee_id: 'T-HR', name: 'Hana HR', role: 'hr', department: 'HR', position: 'HR Partner', auth_email: 'hr@test.local' },
    { employee_id: 'T-EMP', name: 'Eko Employee', role: 'employee', department: 'IT', position: 'Developer', auth_email: 'emp@test.local' },
];

const headcount = (id, requestedBy, position) => ({
    id, request_code: id, requested_by: requestedBy, requested_by_name: 'Requester', position, department: 'IT',
    requested_count: 1, priority: 'normal', business_reason: '', approval_status: 'pending', created_at: '2026-01-02T00:00:00Z',
});

const leave = (id, employeeId) => ({
    id, employee_id: employeeId, leave_type_id: 'LT1', leave_types: { name_id: 'Cuti Tahunan' }, status: 'pending',
    start_date: '2026-02-02', end_date: '2026-02-03', days_count: 2, reason: '', created_at: '2026-01-01T00:00:00Z',
});

async function login(page, email) {
    const patches = [];
    const tables = {
        employees,
        leave_requests: [leave('L-EMP', 'T-EMP'), leave('L-HR', 'T-HR')],
        headcount_request_overview: [headcount('HC-1', 'T-EMP', '<img src=x onerror="window.__xss=1">')],
        notifications: [{
            id: 'N1', title: 'Leave request approved', body: '<b>bold</b>', link_view: 'records-leave',
            read_at: null, created_at: new Date().toISOString(),
        }],
    };
    const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email };

    await page.route('**/auth/v1/**', route => route.fulfill({
        json: route.request().url().includes('/token')
            ? { access_token: 'x.eyJleHAiOjQxMDI0NDQ4MDB9.x', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, refresh_token: 'r', user }
            : user,
    }));
    await page.route('**/functions/v1/**', route => route.fulfill({ json: {} }));
    await page.route('**/rest/v1/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const table = url.pathname.split('/').pop();
        let rows = tables[table] || [];
        url.searchParams.forEach((value, column) => {
            if (value.startsWith('eq.') && table === 'employees') rows = rows.filter(row => String(row[column]) === value.slice(3));
        });
        if (request.method() === 'HEAD') {
            const unread = rows.filter(row => !row.read_at).length;
            return route.fulfill({ status: 200, headers: { 'content-range': `0-0/${unread}`, 'access-control-expose-headers': 'content-range' } });
        }
        if (request.method() === 'PATCH') {
            patches.push({ table, url: decodeURIComponent(url.search), body: request.postDataJSON() });
            if (table === 'headcount_requests') tables.headcount_request_overview = [];
            if (table === 'notifications') tables.notifications.forEach(row => { row.read_at = new Date().toISOString(); });
        }
        const single = (request.headers().accept || '').includes('vnd.pgrst.object');
        return route.fulfill({ json: single ? rows[0] || {} : rows });
    });

    await page.goto('/');
    await page.fill('#login-user', email);
    await page.fill('#login-pass', 'demo');
    await page.click('#login-btn');
    await expect(page.locator('#approvals-bell-toggle')).toBeVisible();
    await page.evaluate(() => window.__app.handleSidebarItemClick('nav-records-approvals'));
    return patches;
}

test('HR inbox lists decidable requests, excludes own, and filters by type', async ({ page }) => {
    await login(page, 'hr@test.local');
    const rows = page.locator('#approvals-inbox .list-group-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Eko Employee'); // oldest first; HR's own leave is absent
    await page.click('[data-filter="headcount"]');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('<img src=x');
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
});

test('rejecting needs a reason and only touches a still-pending row', async ({ page }) => {
    const patches = await login(page, 'hr@test.local');
    await page.locator('#approvals-inbox .list-group-item', { hasText: 'HC-1' }).locator('[data-decide="reject"]').click();
    await page.click('.swal2-confirm');
    await expect(page.locator('.swal2-validation-message')).toHaveText('Please give a reason.');
    await page.fill('.swal2-textarea', 'No budget');
    await page.click('.swal2-confirm');

    await expect(page.locator('#approvals-inbox .list-group-item')).toHaveCount(1);
    const patch = patches.find(p => p.table === 'headcount_requests');
    expect(patch.url).toContain('approval_status=eq.pending');
    expect(patch.body).toEqual({ approval_status: 'rejected', approved_by: 'T-HR', approval_note: 'No budget' });
});

test('employee sees notifications and own pending requests, without decision buttons', async ({ page }) => {
    const patches = await login(page, 'emp@test.local');
    await expect(page.locator('#approvals-bell-count')).toHaveText('1');
    await expect(page.locator('#approvals-notifications')).toContainText('<b>bold</b>');
    await expect(page.locator('#approvals-mine')).toContainText('Cuti Tahunan');
    await expect(page.locator('#records-approvals [data-decide]')).toHaveCount(0);

    await page.click('[data-mark-all]');
    await expect(page.locator('#approvals-bell-count')).toBeHidden();
    expect(patches.some(p => p.table === 'notifications' && p.url.includes('read_at=is.null'))).toBe(true);
});
