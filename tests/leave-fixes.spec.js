import { test, expect } from '@playwright/test';

// Half-day leave and public holidays, with the REST layer mocked (no database).
// 2027-03-01 is a Monday.

const HOLIDAYS = [{ holiday_date: '2027-03-03', name: '<b>Nyepi</b>', is_joint_leave: false }];
const ANNUAL = { id: 'LT-1', code: 'cuti_tahunan', name_id: 'Cuti Tahunan', default_quota_days: 12, active: true };

async function mockRest(page, tables = {}) {
    const writes = [];
    await page.route('**/auth/v1/**', route => route.fulfill({ json: {} }));
    await page.route('**/functions/v1/**', route => route.fulfill({ json: { ok: true } }));
    await page.route('**/rest/v1/**', async route => {
        const request = route.request();
        const table = new URL(request.url()).pathname.split('/rest/v1/')[1];
        if (request.method() === 'GET') return route.fulfill({ json: tables[table] || [] });
        writes.push({ table, method: request.method(), body: request.postDataJSON() });
        return route.fulfill({ json: {} });
    });
    await page.goto('/');
    return writes;
}

test('counts skip holidays and a half day needs a single working date', async ({ page }) => {
    await mockRest(page);
    const result = await page.evaluate(async holidays => {
        const { countWorkingDays, leaveDays } = await import('./src/modules/data/leave.js');
        return [
            countWorkingDays('2027-03-01', '2027-03-07', holidays),
            leaveDays('2027-03-01', '2027-03-01', true, holidays),
            leaveDays('2027-03-03', '2027-03-03', true, holidays),
            leaveDays('2027-03-01', '2027-03-02', true, holidays),
        ];
    }, HOLIDAYS);
    expect(result).toEqual([4, 0.5, 0, 0]);
});

test('a half-day request is stored as 0.5 and fits a 0.5 balance', async ({ page }) => {
    const writes = await mockRest(page, {
        leave_types: [ANNUAL],
        public_holidays: HOLIDAYS,
        leave_balance_overview: [{ leave_type_id: 'LT-1', year: 2027, remaining_days: 0.5 }],
    });
    await page.evaluate(async () => {
        const { state } = await import('./src/lib/store.js');
        const { submitLeaveRequest } = await import('./src/modules/data/leave.js');
        state.currentUser = { id: 'EMP-1', role: 'employee' };
        await submitLeaveRequest({ leaveTypeId: 'LT-1', startDate: '2027-03-01', endDate: '2027-03-01', halfDay: true });
    });
    const insert = writes.find(w => w.table === 'leave_requests' && w.method === 'POST');
    expect(insert.body).toMatchObject({ days_count: 0.5, half_day: true, status: 'pending' });
});

test('approving leave leaves the balance to the database', async ({ page }) => {
    const writes = await mockRest(page);
    await page.evaluate(async annual => {
        const { state } = await import('./src/lib/store.js');
        const { decideLeaveRequest } = await import('./src/modules/data/leave.js');
        state.currentUser = { id: 'MGR-1', role: 'manager' };
        state.leaveTypes = [annual];
        state.leaveRequests = [{ id: 'REQ-1', employee_id: 'EMP-1', leave_type_id: 'LT-1', start_date: '2027-03-01', days_count: 0.5, status: 'pending' }];
        await decideLeaveRequest('REQ-1', { status: 'approved' });
    }, ANNUAL);
    expect(writes.find(w => w.table === 'leave_requests' && w.method === 'PATCH').body).toMatchObject({ status: 'approved' });
    expect(writes.filter(w => w.table === 'leave_balances' || w.table.startsWith('rpc/apply_leave'))).toEqual([]);
});

test('HR manages public holidays from the leave view', async ({ page }) => {
    const writes = await mockRest(page, { leave_types: [ANNUAL], public_holidays: HOLIDAYS });
    await page.evaluate(async () => {
        const { state } = await import('./src/lib/store.js');
        const { renderLeaveView } = await import('./src/modules/leave.js');
        state.currentUser = { id: 'EMP-3', role: 'hr' };
        await renderLeaveView();
        const set = (id, value) => { document.getElementById(id).value = value; };
        set('leave-holiday-date', '2027-05-01');
        set('leave-holiday-name', 'Hari Buruh');
        document.getElementById('leave-holiday-form').requestSubmit();
    });
    await expect.poll(() => writes.find(w => w.table === 'public_holidays')?.body)
        .toMatchObject({ holiday_date: '2027-05-01', name: 'Hari Buruh', is_joint_leave: false });
    await page.evaluate(() => {
        const year = document.getElementById('leave-holiday-year');
        year.value = '2027';
        year.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Holiday names are escaped, not rendered as markup.
    await expect(page.locator('#leave-holiday-list')).toContainText('<b>Nyepi</b>');
});
