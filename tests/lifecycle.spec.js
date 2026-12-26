import { test, expect } from '@playwright/test';

// Mocked Supabase: no database needed. Database rules are covered by the migration itself.
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function fixtures(role) {
    const me = role === 'hr' ? 'HR01' : 'E001';
    const employees = [
        { employee_id: 'HR01', name: 'Hana HR', role: 'hr', department: 'HR', join_date: day(-900), auth_email: 'hr@demo.local' },
        { employee_id: 'E001', name: 'Nadia <img src=x>', role: 'employee', department: 'IT', join_date: day(-10), auth_email: 'employee@demo.local' },
    ];
    const processes = [{
        id: 'P1', employee_id: 'E001', employee_name: 'Nadia <img src=x>', kind: 'onboarding', anchor_date: day(-10),
        status: 'active', visible_to_employee: true, started_by: 'HR01',
    }];
    const task = (id, title, status, offset) => ({
        id, process_id: 'P1', title, description: '', assignee_type: 'employee', assignee_employee_id: 'E001',
        assignee_name: 'Nadia', due_date: day(offset), status, note: '', sort_order: 10,
    });
    return {
        me: employees.find(e => e.employee_id === me),
        employees,
        processes,
        tasks: [task('T1', 'Submit NPWP', 'todo', -3), task('T2', 'Sign contract', 'done', -8)],
    };
}

async function openChecklists(page, role) {
    const data = fixtures(role);
    const writes = [];
    const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const user = { id: `uid-${role}`, aud: 'authenticated', role: 'authenticated', email: data.me.auth_email };

    await page.route('**/auth/v1/**', route => {
        const exp = Math.floor(Date.now() / 1000) + 3600;
        const token = ['{"alg":"HS256"}', JSON.stringify({ exp, sub: user.id }), 'sig']
            .map(part => Buffer.from(part).toString('base64url')).join('.');
        const body = route.request().url().includes('/token')
            ? { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user }
            : user;
        return route.fulfill(json(body));
    });
    await page.route('**/rest/v1/**', route => {
        const request = route.request();
        const url = new URL(request.url());
        const table = url.pathname.split('/rest/v1/')[1];
        const single = (request.headers().accept || '').includes('vnd.pgrst.object');
        if (request.method() !== 'GET') {
            const body = request.postDataJSON();
            writes.push({ method: request.method(), table, query: url.search, body });
            if (table === 'rpc/start_lifecycle_process') return route.fulfill(json('P2'));
            if (table === 'lifecycle_tasks') Object.assign(data.tasks[0], body);
            return route.fulfill(json(single ? { id: 'X' } : []));
        }
        const rows = {
            employees: data.employees,
            lifecycle_processes: data.processes,
            lifecycle_tasks: data.tasks,
            lifecycle_templates: [{ id: 'TPL1', kind: 'offboarding', name: 'Default offboarding', active: true, lifecycle_template_tasks: [] }],
        }[table] || [];
        return route.fulfill(json(single ? rows[0] || null : rows));
    });

    await page.goto('/');
    await page.locator('#login-user').fill(data.me.auth_email);
    await page.locator('#login-pass').fill('demo-password');
    await page.locator('#login-btn').click();
    await expect(page.locator('#main-app')).toBeVisible();
    await page.evaluate(() => document.getElementById('nav-records-lifecycle').click());
    const root = page.locator('#records-lifecycle');
    await expect(root.getByText('My Tasks')).toBeVisible();
    return { root, writes };
}

test.describe('Onboarding and offboarding checklists', () => {
    test('employee sees overdue task and marks it done, without HR controls', async ({ page }) => {
        const { root, writes } = await openChecklists(page, 'employee');
        const task = root.locator('[data-task="T1"]');
        await expect(task.getByText('Overdue')).toBeVisible();
        // Own checklist: skipping is for HR only.
        await expect(task.locator('[data-action="skip"]')).toHaveCount(0);
        await expect(root.locator('[data-action="start-screen"]')).toHaveCount(0);
        await expect(root.locator('img')).toHaveCount(0);

        await task.locator('[data-action="done"]').click();
        await expect(root.getByText('No open tasks for you.')).toBeVisible();
        const patch = writes.find(w => w.table === 'lifecycle_tasks');
        expect(patch.method).toBe('PATCH');
        expect(patch.query).toContain('id=eq.T1');
        expect(patch.body).toEqual({ status: 'done' });
    });

    test('HR starts an offboarding through the RPC, hidden by default', async ({ page }) => {
        const { root, writes } = await openChecklists(page, 'hr');
        await root.locator('[data-action="start-screen"]').click();
        await root.locator('#lc-employee').selectOption('E001');
        await root.locator('#lc-kind').selectOption('offboarding');
        await expect(root.locator('#lc-share')).not.toBeChecked();
        await root.locator('#lc-date').fill(day(14));
        await root.locator('#lc-reason').selectOption('resignation');
        await root.locator('#lc-start-form [type="submit"]').click();

        await expect.poll(() => writes.find(w => w.table === 'rpc/start_lifecycle_process')?.body).toEqual({
            p_employee_id: 'E001', p_kind: 'offboarding', p_template_id: 'TPL1',
            p_anchor_date: day(14), p_reason: 'resignation', p_visible: false,
        });
    });

    test('offboarding without a reason is rejected before any request', async ({ page }) => {
        const { root, writes } = await openChecklists(page, 'hr');
        await root.locator('[data-action="start-screen"]').click();
        await root.locator('#lc-employee').selectOption('E001');
        await root.locator('#lc-kind').selectOption('offboarding');
        await root.locator('#lc-date').fill(day(14));
        await root.locator('#lc-start-form [type="submit"]').click();

        await expect(page.locator('.swal2-popup')).toContainText('Choose a reason.');
        expect(writes.filter(w => w.table.startsWith('rpc/'))).toHaveLength(0);
    });
});
