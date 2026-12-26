import { test, expect } from '@playwright/test';
import {
    buildPayrollRows,
    guardCell,
    overtimeLimitWarnings,
    isWeekend,
} from '../src/modules/data/overtime-payroll.js';

// Jakarta local time -> ISO instant.
const at = (date, time) => new Date(`${date}T${time}:00+07:00`).toISOString();
const punch = (employee_id, date, inTime, outTime) => [
    { employee_id, event_type: 'clock_in', event_time: at(date, inTime) },
    ...(outTime ? [{ employee_id, event_type: 'clock_out', event_time: at(date, outTime) }] : []),
];

test('payroll aggregation: lateness, missing punch, leave, holiday, overnight, mid-month join', () => {
    const night = { id: 'night', name: 'Night', start_time: '22:00:00', end_time: '06:00:00', break_minutes: 60, grace_minutes: 10 };
    // March 2026: the 2nd is a Monday.
    const rows = buildPayrollRows({
        from: '2026-03-02', to: '2026-03-13', today: '2026-03-12',
        employees: [
            { id: 'A', name: 'Ana', join_date: '2025-01-01' },
            { id: 'B', name: 'Budi', join_date: '2026-03-10' },
            { id: 'C', name: 'Later hire', join_date: '2026-04-01' },
        ],
        shifts: [night],
        assignments: [{ employee_id: 'B', work_date: '2026-03-10', shift_id: 'night' }],
        holidays: [{ holiday_date: '2026-03-04' }],
        punches: [
            ...punch('A', '2026-03-02', '08:15', '17:15'), // within grace
            ...punch('A', '2026-03-03', '08:40', null), // late, no clock-out
            ...punch('A', '2026-03-09', '08:00', '12:00'), // half-day leave
            { employee_id: 'B', event_type: 'clock_in', event_time: at('2026-03-10', '22:30') },
            { employee_id: 'B', event_type: 'clock_out', event_time: at('2026-03-11', '06:00') },
        ],
        leaves: [
            // Starts before the range: only the days inside it count.
            { employee_id: 'A', start_date: '2026-02-26', end_date: '2026-03-02', days_count: 3, leave_types: { code: 'cuti_tahunan', is_paid: true } },
            { employee_id: 'A', start_date: '2026-03-05', end_date: '2026-03-06', days_count: 2, leave_types: { code: 'sakit', is_paid: true } },
            { employee_id: 'A', start_date: '2026-03-09', end_date: '2026-03-09', days_count: 1, half_day: true, leave_types: { code: 'izin', is_paid: false } },
        ],
        overtime: [
            { employee_id: 'A', work_date: '2026-03-03', status: 'approved', planned_minutes: 180 },
            { employee_id: 'A', work_date: '2026-03-07', status: 'approved', start_time: '22:00', end_time: '01:00' }, // Saturday, past midnight
            { employee_id: 'A', work_date: '2026-03-10', status: 'pending', planned_minutes: 60 },
        ],
    });

    expect(rows.map((r) => r.employee_id)).toEqual(['A', 'B']);
    const [ana, budi] = rows;
    expect(ana).toMatchObject({
        scheduled_days: 9, // 10 weekdays less the holiday
        days_present: 3,
        late_count: 1,
        late_minutes: 40,
        missing_clock_outs: 1,
        absent_days: 2, // 10 and 11 March; today and later are not absent
        paid_leave_days: 1, // only 2 March of the leave that began in February
        unpaid_leave_days: 0.5,
        sick_days: 2,
        overtime_weekday_hours: 3,
        overtime_rest_day_hours: 3,
    });
    expect(budi).toMatchObject({
        scheduled_days: 4, // from the join date
        days_present: 1,
        late_count: 1,
        late_minutes: 30,
        missing_clock_outs: 0,
        worked_hours: 6.5, // 7.5 h less the break
        absent_days: 1,
    });
});

test('PP 35/2021 warnings skip rest days and CSV cells cannot start a formula', () => {
    const day = (work_date, planned_minutes) => ({ work_date, planned_minutes });
    const week = [day('2026-03-02', 300), day('2026-03-03', 240), day('2026-03-04', 240), day('2026-03-05', 240), day('2026-03-06', 120), day('2026-03-07', 600)];
    expect(overtimeLimitWarnings({ date: '2026-03-02', requests: week, isRestDay: isWeekend })).toEqual([
        '5 h on this day, above the 4 h limit',
        '19 h this week, above the 18 h limit',
    ]);
    expect(overtimeLimitWarnings({ date: '2026-03-07', requests: week, isRestDay: isWeekend })).toEqual([]);

    expect(['=1+1', '+62', '-x', '@a', 'Ana', 5].map(guardCell)).toEqual(["'=1+1", "'+62", "'-x", "'@a", 'Ana', 5]);
});

test('adapter reads past the 1000 row cap and only decides pending requests', async ({ page }) => {
    const offsets = [];
    let patchUrl = '';
    await page.route('**/rest/v1/attendance_records*', async (route) => {
        const offset = Number(new URL(route.request().url()).searchParams.get('offset') || 0);
        offsets.push(offset);
        const size = Math.max(0, Math.min(1000, 1500 - offset));
        await route.fulfill({ json: Array.from({ length: size }, (_, i) => ({ id: offset + i })) });
    });
    await page.route('**/rest/v1/overtime_requests*', async (route) => {
        patchUrl = route.request().url();
        await route.fulfill({ json: [] });
    });
    await page.goto('/');

    const total = await page.evaluate(async () => {
        const { backend } = await import('./src/lib/backend.js');
        const { data } = await backend.overtime.listPayrollPunches('2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z');
        await backend.overtime.decideOvertime('OT-1', { status: 'approved' });
        return data.length;
    });

    expect(total).toBe(1500);
    expect(offsets.slice(0, 2)).toEqual([0, 1000]);
    expect(patchUrl).toContain('id=eq.OT-1');
    expect(patchUrl).toContain('status=eq.pending');
});

test('manager sees escaped pending requests and can approve; payroll tab is hidden', async ({ page }) => {
    let patch = null;
    const request = {
        id: 'OT-1', employee_id: 'E2', work_date: '2026-03-03', start_time: '17:00:00', end_time: '22:00:00',
        planned_minutes: 300, reason: '<img src=x id=injected>', status: 'pending',
    };
    await page.route('**/rest/v1/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (!url.pathname.endsWith('/overtime_requests')) return route.fulfill({ json: [] });
        if (req.method() === 'PATCH') {
            patch = req.postDataJSON();
            return route.fulfill({ json: [{ ...request, ...patch }] });
        }
        const own = url.searchParams.get('employee_id') === 'eq.M1';
        return route.fulfill({ json: own || patch ? [] : [request] });
    });
    await page.goto('/');
    await page.evaluate(async () => {
        const { state } = await import('./src/lib/store.js');
        const { renderOvertimeView } = await import('./src/modules/overtime.js');
        state.currentUser = { id: 'M1', role: 'manager' };
        state.db = {
            M1: { id: 'M1', name: 'Manager', department: 'IT' },
            E2: { id: 'E2', name: 'Engineer', department: 'IT', manager_id: 'M1' },
        };
        document.getElementById('records-overtime')?.remove();
        const host = document.createElement('div');
        host.id = 'records-overtime';
        host.style.cssText = 'position:fixed;inset:0;overflow:auto;background:#fff;z-index:2000';
        document.body.appendChild(host);
        await renderOvertimeView();
    });

    const view = page.locator('#records-overtime');
    await expect(view.getByText('above the 4 h limit')).toBeVisible();
    await expect(view.locator('#injected')).toHaveCount(0);
    await expect(view.getByRole('button', { name: 'Payroll export' })).toHaveCount(0);
    await view.getByRole('button', { name: 'Approve' }).click();
    await expect(view.getByText('No pending approvals.')).toBeVisible();
    expect(patch).toMatchObject({ status: 'approved' });
});
