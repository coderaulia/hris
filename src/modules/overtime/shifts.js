import { escapeHTML } from '../../lib/utils.js';
import {
    DEFAULT_SHIFT,
    currentEmployeeId,
    isHrUser,
    assignableEmployees,
    fetchShifts,
    fetchAssignments,
    fetchHolidays,
    saveShift,
    setAssignment,
    bulkAssign,
} from '../data/overtime.js';
import { addDays, dateRange, isWeekend, jakartaDate, weekStart } from '../data/overtime-payroll.js';
import { act, card, table, employeeName, hhmm, dayLabel } from './common.js';

let monday = weekStart(jakartaDate());
let shifts = [];

const shiftLabel = (s) => `${s.name} ${hhmm(s.start_time)}–${hhmm(s.end_time)}`;

function options(list, selected, emptyLabel) {
    return `<option value="">${escapeHTML(emptyLabel)}</option>` + list.map((s) =>
        `<option value="${escapeHTML(s.id)}" ${s.id === selected ? 'selected' : ''}>${escapeHTML(shiftLabel(s))}</option>`).join('');
}

function weekNav() {
    return `<div class="d-flex justify-content-between align-items-center gap-2 mb-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" data-shift="prev" aria-label="Previous week"><i class="bi bi-chevron-left"></i></button>
        <span class="fw-semibold small">${escapeHTML(dayLabel(monday))} – ${escapeHTML(dayLabel(addDays(monday, 6)))}</span>
        <button type="button" class="btn btn-sm btn-outline-secondary" data-shift="next" aria-label="Next week"><i class="bi bi-chevron-right"></i></button>
    </div>`;
}

function myScheduleHtml(dates, byKey, holidays) {
    const me = currentEmployeeId();
    return card('My Schedule', 'calendar-week', `<ul class="list-group list-group-flush">${dates.map((date) => {
        const holiday = holidays.get(date);
        const shift = shifts.find((s) => s.id === byKey.get(`${me}|${date}`));
        let text = 'Day off';
        if (holiday) text = `Holiday: ${holiday}`;
        else if (shift) text = shiftLabel(shift);
        else if (!isWeekend(date)) text = `Default ${DEFAULT_SHIFT.start_time}–${DEFAULT_SHIFT.end_time}`;
        return `<li class="list-group-item d-flex justify-content-between gap-2 py-2 small">
            <span class="text-nowrap ${date === jakartaDate() ? 'fw-bold' : ''}">${escapeHTML(dayLabel(date))}</span>
            <span class="text-end">${escapeHTML(text)}</span></li>`;
    }).join('')}</ul>`);
}

function gridHtml(team, dates, byKey, holidays) {
    const active = shifts.filter((s) => s.active);
    const rows = team.map((e) => `<tr>
        <th scope="row" class="small fw-semibold bg-white position-sticky start-0" style="min-width:110px;">${escapeHTML(e.name)}</th>
        ${dates.map((date) => {
            const current = byKey.get(`${e.id}|${date}`) || '';
            // Keep a deactivated shift selectable where it is already assigned.
            const list = shifts.filter((s) => s.active || s.id === current);
            const off = holidays.has(date) || isWeekend(date);
            return `<td><select class="form-select form-select-sm" style="min-width:130px;" data-cell data-employee="${escapeHTML(e.id)}" data-date="${date}"
                aria-label="${escapeHTML(`${e.name}, ${dayLabel(date)}`)}">${options(list.length ? list : active, current, off ? 'Off' : 'Default')}</select></td>`;
        }).join('')}
    </tr>`);
    return card('Week Schedule', 'grid-3x3', table(
        ['Employee', ...dates.map((d) => (holidays.has(d) ? `${dayLabel(d)} (holiday)` : dayLabel(d)))],
        rows,
        'No employees to schedule.',
    ));
}

function bulkHtml(team) {
    return card('Bulk Assign', 'people', `<div class="card-body">
        <form id="shift-bulk-form" novalidate>
            <div class="row g-2">
                <div class="col-12 col-md-4">
                    <div class="d-flex justify-content-between"><span class="form-label small fw-semibold">Employees</span>
                        <button type="button" class="btn btn-link btn-sm p-0" data-shift="all">Select all</button></div>
                    <div class="border rounded p-2 overflow-auto" style="max-height:160px;">
                        ${team.map((e) => `<div class="form-check"><input class="form-check-input" type="checkbox" name="bulk-employee" value="${escapeHTML(e.id)}" id="bulk-${escapeHTML(e.id)}">
                            <label class="form-check-label small" for="bulk-${escapeHTML(e.id)}">${escapeHTML(employeeName(e.id))}</label></div>`).join('')}
                    </div>
                </div>
                <div class="col-12 col-md-8"><div class="row g-2">
                    <div class="col-12"><label class="form-label small fw-semibold" for="bulk-shift">Shift</label>
                        <select id="bulk-shift" class="form-select form-select-sm">${options(shifts.filter((s) => s.active), '', 'Choose a shift')}</select></div>
                    <div class="col-6"><label class="form-label small fw-semibold" for="bulk-from">From</label>
                        <input type="date" id="bulk-from" class="form-control form-control-sm" value="${monday}"></div>
                    <div class="col-6"><label class="form-label small fw-semibold" for="bulk-to">To</label>
                        <input type="date" id="bulk-to" class="form-control form-control-sm" value="${addDays(monday, 4)}"></div>
                    <div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" id="bulk-weekends">
                        <label class="form-check-label small" for="bulk-weekends">Include weekends</label></div>
                        <button type="submit" class="btn btn-sm btn-primary mt-2">Assign</button></div>
                </div></div>
            </div>
        </form>
    </div>`);
}

function shiftFormHtml(shift = {}) {
    const field = (id, label, type, value, col = 'col-6 col-md-2') => `<div class="${col}"><label class="form-label small" for="${id}">${label}</label>
        <input type="${type}" id="${id}" class="form-control form-control-sm" value="${escapeHTML(String(value))}" ${type === 'number' ? 'min="0"' : ''}></div>`;
    return `<form id="shift-form" data-id="${escapeHTML(shift.id || '')}" class="card-body border-top" novalidate>
        <div class="row g-2 align-items-end">
            ${field('shift-name', 'Name', 'text', shift.name || '', 'col-12 col-md-3')}
            ${field('shift-start', 'Start', 'time', hhmm(shift.start_time) || DEFAULT_SHIFT.start_time)}
            ${field('shift-end', 'End', 'time', hhmm(shift.end_time) || DEFAULT_SHIFT.end_time)}
            ${field('shift-break', 'Break (min)', 'number', shift.break_minutes ?? DEFAULT_SHIFT.break_minutes)}
            ${field('shift-grace', 'Grace (min)', 'number', shift.grace_minutes ?? DEFAULT_SHIFT.grace_minutes)}
            <div class="col-12"><div class="form-check form-check-inline"><input class="form-check-input" type="checkbox" id="shift-active" ${shift.active === false ? '' : 'checked'}>
                <label class="form-check-label small" for="shift-active">Active</label></div>
                <div class="form-check form-check-inline"><input class="form-check-input" type="checkbox" id="shift-default" ${shift.is_default ? 'checked' : ''}>
                <label class="form-check-label small" for="shift-default">Default for weekdays with no assigned shift (used for late flags)</label></div>
                <button type="submit" class="btn btn-sm btn-primary">${shift.id ? 'Save shift' : 'Add shift'}</button>
                ${shift.id ? '<button type="button" class="btn btn-sm btn-link" data-shift="new">Cancel</button>' : ''}</div>
        </div>
    </form>`;
}

function definitionsHtml() {
    return card('Shifts', 'clock', table(
        ['Name', 'Hours', 'Break', 'Grace', 'Status', ''],
        shifts.map((s) => `<tr><td>${escapeHTML(s.name)}${s.is_default ? ' <span class="badge bg-info text-dark">Default</span>' : ''}</td><td class="text-nowrap">${escapeHTML(hhmm(s.start_time))}–${escapeHTML(hhmm(s.end_time))}</td>
            <td>${s.break_minutes} min</td><td>${s.grace_minutes} min</td>
            <td><span class="badge ${s.active ? 'bg-success' : 'bg-secondary'}">${s.active ? 'Active' : 'Inactive'}</span></td>
            <td class="text-end"><button type="button" class="btn btn-sm btn-outline-secondary" data-shift="edit" data-id="${escapeHTML(s.id)}">Edit</button></td></tr>`),
        'No shifts yet. Add one below.',
    ) + `<div id="shift-form-slot">${shiftFormHtml()}</div>`);
}

export async function renderShifts(panel) {
    const to = addDays(monday, 6);
    const team = assignableEmployees();
    const [list, assignments, holidayRows] = await Promise.all([
        fetchShifts(),
        fetchAssignments({ from: monday, to }),
        fetchHolidays(monday, to),
    ]);
    shifts = list;
    const dates = dateRange(monday, to);
    const byKey = new Map(assignments.map((a) => [`${a.employee_id}|${a.work_date}`, a.shift_id]));
    const holidays = new Map(holidayRows.map((h) => [h.holiday_date, h.name]));

    panel.innerHTML = weekNav()
        + myScheduleHtml(dates, byKey, holidays)
        + (isHrUser() || team.length ? gridHtml(team, dates, byKey, holidays) + bulkHtml(team) : '')
        + (isHrUser() ? definitionsHtml() : '');
}

export async function onShiftsClick(button, panel, refresh) {
    const action = button.dataset.shift;
    if (action === 'prev' || action === 'next') {
        monday = addDays(monday, action === 'prev' ? -7 : 7);
        await refresh();
    } else if (action === 'all') {
        const boxes = [...panel.querySelectorAll('[name="bulk-employee"]')];
        const check = boxes.some((b) => !b.checked);
        boxes.forEach((b) => { b.checked = check; });
    } else if (action === 'edit' || action === 'new') {
        panel.querySelector('#shift-form-slot').innerHTML = shiftFormHtml(shifts.find((s) => s.id === button.dataset.id));
    }
}

export async function onShiftsChange(target, panel, refresh) {
    if (!target.matches('[data-cell]')) return;
    target.disabled = true;
    const { employee, date } = target.dataset;
    // Reload on failure so the grid shows what is really stored.
    if (await act(() => setAssignment(employee, date, target.value))) target.disabled = false;
    if (target.disabled || employee === currentEmployeeId()) await refresh();
}

export async function onShiftsSubmit(form, panel, refresh) {
    const value = (sel) => form.querySelector(sel).value;
    if (form.id === 'shift-bulk-form') {
        const request = {
            employeeIds: [...form.querySelectorAll('[name="bulk-employee"]:checked')].map((b) => b.value),
            shiftId: value('#bulk-shift'),
            from: value('#bulk-from'),
            to: value('#bulk-to'),
            includeWeekends: form.querySelector('#bulk-weekends').checked,
        };
        if (await act(() => bulkAssign(request), 'Shifts assigned.')) await refresh();
    } else if (form.id === 'shift-form') {
        const input = {
            id: form.dataset.id || undefined,
            name: value('#shift-name'),
            startTime: value('#shift-start'),
            endTime: value('#shift-end'),
            breakMinutes: Number(value('#shift-break')),
            graceMinutes: Number(value('#shift-grace')),
            active: form.querySelector('#shift-active').checked,
            isDefault: form.querySelector('#shift-default').checked,
        };
        if (await act(() => saveShift(input), 'Shift saved.')) await refresh();
    }
}
