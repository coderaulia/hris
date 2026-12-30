import { exportToCSV, exportToExcel } from '../../lib/exportUtils.js';
import { escapeHTML } from '../../lib/utils.js';
import * as notify from '../../lib/notify.js';
import { buildPayrollReport } from '../data/overtime.js';
import { guardCell, jakartaDate, addDays } from '../data/overtime-payroll.js';
import { logActivity } from '../data/activity.js';
import { act, card, table, spinner } from './common.js';

const COLUMNS = [
    ['employee_id', 'Employee ID'],
    ['name', 'Name'],
    ['department', 'Department'],
    ['position', 'Position'],
    ['scheduled_days', 'Scheduled days'],
    ['days_present', 'Days present'],
    ['late_count', 'Late count'],
    ['late_minutes', 'Late minutes'],
    ['missing_clock_outs', 'Missing clock-outs'],
    ['absent_days', 'Absent days'],
    ['paid_leave_days', 'Paid leave days'],
    ['unpaid_leave_days', 'Unpaid leave days'],
    ['sick_days', 'Sick days'],
    ['worked_hours', 'Worked hours'],
    ['overtime_weekday_hours', 'Overtime hours (weekday)'],
    ['overtime_rest_day_hours', 'Overtime hours (rest day)'],
];

let report = null;

export function renderPayroll(panel) {
    report = null;
    const today = jakartaDate();
    const month = today.slice(0, 7);
    panel.innerHTML = card('Payroll Export', 'file-earmark-spreadsheet', `<div class="card-body">
        <form id="payroll-form" novalidate>
            <div class="row g-2 align-items-end">
                <div class="col-12 col-md-2"><label class="form-label small" for="payroll-mode">Period</label>
                    <select id="payroll-mode" class="form-select form-select-sm"><option value="month">Month</option><option value="range">Cutoff range</option></select></div>
                <div class="col-12 col-md-3" data-mode="month"><label class="form-label small" for="payroll-month">Month</label>
                    <input type="month" id="payroll-month" class="form-control form-control-sm" value="${month}"></div>
                <div class="col-6 col-md-2 d-none" data-mode="range"><label class="form-label small" for="payroll-from">From</label>
                    <input type="date" id="payroll-from" class="form-control form-control-sm" value="${month}-01"></div>
                <div class="col-6 col-md-2 d-none" data-mode="range"><label class="form-label small" for="payroll-to">To</label>
                    <input type="date" id="payroll-to" class="form-control form-control-sm" value="${today}"></div>
                <div class="col-12 col-md-5 d-flex gap-2 flex-wrap">
                    <button type="submit" class="btn btn-sm btn-primary">Preview</button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-payroll="xlsx" disabled><i class="bi bi-file-earmark-excel me-1"></i>Excel</button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-payroll="csv" disabled><i class="bi bi-filetype-csv me-1"></i>CSV</button>
                </div>
            </div>
            <div class="form-text">Late minutes count from shift start once past the grace period. Worked hours deduct the shift break from a single session over 4 hours. Today and later are never counted absent.</div>
        </form>
    </div>`) + '<div id="payroll-result"></div>';
}

function selectedRange(panel) {
    const value = (id) => panel.querySelector(id).value;
    if (value('#payroll-mode') === 'range') return { from: value('#payroll-from'), to: value('#payroll-to') };
    const month = value('#payroll-month');
    if (!/^\d{4}-\d{2}$/.test(month)) return { from: '', to: '' };
    const [year, m] = month.split('-').map(Number);
    const nextMonth = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    return { from: `${month}-01`, to: addDays(nextMonth, -1) };
}

function setExportEnabled(panel, enabled) {
    panel.querySelectorAll('[data-payroll]').forEach((b) => { b.disabled = !enabled; });
}

export function onPayrollChange(target, panel) {
    if (!target.id.startsWith('payroll-')) return;
    // A changed period makes the preview stale.
    report = null;
    setExportEnabled(panel, false);
    panel.querySelector('#payroll-result').innerHTML = '';
    if (target.id === 'payroll-mode') {
        panel.querySelectorAll('[data-mode]').forEach((el) => el.classList.toggle('d-none', el.dataset.mode !== target.value));
    }
}

export async function onPayrollSubmit(form, panel) {
    if (form.id !== 'payroll-form') return;
    const range = selectedRange(panel);
    const result = panel.querySelector('#payroll-result');
    report = null;
    setExportEnabled(panel, false);
    result.innerHTML = spinner;
    const ok = await act(async () => {
        const rows = await buildPayrollReport(range);
        report = { ...range, rows };
    });
    if (!ok) { result.innerHTML = ''; return; }
    result.innerHTML = card(`${range.from} to ${range.to}`, 'eye', table(
        COLUMNS.map(([, label]) => label),
        report.rows.map((row) => `<tr>${COLUMNS.map(([key]) => `<td class="small text-nowrap">${escapeHTML(String(row[key]))}</td>`).join('')}</tr>`),
        'No employees in this period.',
    ));
    setExportEnabled(panel, report.rows.length > 0);
}

export async function onPayrollClick(button) {
    const format = button.dataset.payroll;
    if (!format || !report?.rows.length) return;
    const filename = `attendance-payroll-${report.from}_${report.to}`;
    const rows = report.rows.map((row) => Object.fromEntries(COLUMNS.map(([key]) => [key, guardCell(row[key])])));
    try {
        if (format === 'csv') {
            exportToCSV(rows, filename);
        } else {
            await exportToExcel(rows, filename, {
                sheetName: 'Payroll Attendance',
                columns: COLUMNS.map(([key, header]) => ({ key, header, width: 18 })),
            });
        }
        await logActivity({
            action: 'export_payroll_attendance',
            entityType: 'payroll_export',
            details: { from: report.from, to: report.to, format, rows: rows.length },
        });
    } catch {
        await notify.error('Export failed. Please try again.');
    }
}
