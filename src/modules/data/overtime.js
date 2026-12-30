import { state, debugError, asArray, generateUuid, isMissingRelationError } from './runtime.js';
import { backend } from '../../lib/backend.js';
import { logActivity } from './activity.js';
import {
    DEFAULT_SHIFT,
    addDays,
    buildPayrollRows,
    createScheduleResolver,
    jakartaDate,
    jakartaInstant,
    lateArrivals,
    overtimeLimitWarnings,
    spanMinutes,
    weekStart,
} from './overtime-payroll.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:\d{2})?$/;
const MAX_RANGE_DAYS = 92;

function currentEmployeeId() {
    return String(state.currentUser?.id || '').trim();
}

// Mirrors the database helpers is_superadmin() OR is_hr_user().
function isHrUser() {
    const me = currentEmployeeId();
    const role = String(state.currentUser?.role || '').toLowerCase();
    const department = String(state.db?.[me]?.department || state.currentUser?.department || '').toLowerCase();
    return role === 'superadmin' || role === 'hr' || department === 'hr' || department.includes('human resource');
}

// Employees the current user may schedule. HR sees everyone, managers their team.
function assignableEmployees() {
    const me = currentEmployeeId();
    const all = Object.values(state.db || {});
    const role = String(state.currentUser?.role || '').toLowerCase();
    const department = state.db?.[me]?.department || '';
    const list = isHrUser()
        ? all
        : all.filter((e) => e.id !== me && (
            e.manager_id === me
            || ((role === 'manager') && department && e.department === department)
        ));
    return list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function assertDate(value, label) {
    if (!DATE_RE.test(String(value || ''))) throw new Error(`${label} is required`);
}

function unwrap({ data, error }) {
    if (error) throw error;
    return asArray(data);
}

// Reads that return [] when the migration has not been applied yet.
async function readList(label, query) {
    try {
        return unwrap(await query);
    } catch (error) {
        if (isMissingRelationError(error)) return [];
        debugError(`[overtime] ${label}:`, error);
        throw error;
    }
}

const fetchShifts = () => readList('fetchShifts', backend.overtime.listShifts());
const fetchAssignments = (filters) => readList('fetchAssignments', backend.overtime.listAssignments(filters));
const fetchOvertime = (filters) => readList('fetchOvertime', backend.overtime.listOvertime(filters));
// public_holidays comes from another migration; without it there are no holidays.
const fetchHolidays = (from, to) => readList('fetchHolidays', backend.overtime.listHolidays(from, to));

// --- Overtime ---

/** Map of request id -> PP 35/2021 warning texts, for the rows given. */
async function fetchOvertimeWarnings(rows) {
    const result = new Map();
    if (!rows.length) return result;
    const dates = rows.map((r) => r.work_date).sort();
    const from = weekStart(dates[0]);
    const to = addDays(weekStart(dates[dates.length - 1]), 6);
    const single = new Set(rows.map((r) => r.employee_id)).size === 1 ? rows[0].employee_id : undefined;
    const [shifts, assignments, holidays, requests] = await Promise.all([
        fetchShifts(),
        fetchAssignments({ from, to, employeeId: single }),
        fetchHolidays(from, to),
        fetchOvertime({ from, to, employeeId: single }),
    ]);
    const scheduleFor = createScheduleResolver({ shifts, assignments, holidays });
    for (const row of rows) {
        const warnings = overtimeLimitWarnings({
            date: row.work_date,
            requests: requests.filter((r) => r.employee_id === row.employee_id
                && (r.status === 'pending' || r.status === 'approved')),
            isRestDay: (date) => !scheduleFor(row.employee_id, date),
        });
        if (warnings.length) result.set(row.id, warnings);
    }
    return result;
}

/** Warnings for a request of the current user that is not saved yet. */
async function previewOvertimeWarnings({ workDate, startTime, endTime }) {
    const employeeId = currentEmployeeId();
    if (!DATE_RE.test(workDate) || !TIME_RE.test(startTime) || !TIME_RE.test(endTime) || startTime === endTime) return [];
    const from = weekStart(workDate);
    const to = addDays(from, 6);
    const [shifts, assignments, holidays, requests] = await Promise.all([
        fetchShifts(),
        fetchAssignments({ from, to, employeeId }),
        fetchHolidays(from, to),
        fetchOvertime({ from, to, employeeId }),
    ]);
    const scheduleFor = createScheduleResolver({ shifts, assignments, holidays });
    return overtimeLimitWarnings({
        date: workDate,
        requests: [
            ...requests.filter((r) => r.status === 'pending' || r.status === 'approved'),
            { work_date: workDate, planned_minutes: spanMinutes(startTime, endTime) },
        ],
        isRestDay: (date) => !scheduleFor(employeeId, date),
    });
}

function validateTimes({ workDate, startTime, endTime }) {
    assertDate(workDate, 'Date');
    if (!TIME_RE.test(String(startTime || '')) || !TIME_RE.test(String(endTime || ''))) {
        throw new Error('Start and end times are required');
    }
    if (startTime.slice(0, 5) === endTime.slice(0, 5)) throw new Error('Start and end times cannot be the same');
}

function friendly(error, fallback) {
    debugError(`[overtime] ${fallback}`, error);
    if (error?.code === '23P01') return new Error('This overlaps another pending or approved overtime request.');
    return new Error(fallback);
}

async function submitOvertimeRequest({ workDate, startTime, endTime, reason }) {
    const employeeId = currentEmployeeId();
    if (!employeeId) throw new Error('You must be signed in');
    validateTimes({ workDate, startTime, endTime });
    const text = String(reason || '').trim();
    if (!text) throw new Error('A reason is required');
    if (text.length > 500) throw new Error('Reason must be at most 500 characters');

    const id = generateUuid();
    const { error } = await backend.overtime.createOvertime({
        id, employee_id: employeeId, work_date: workDate, start_time: startTime, end_time: endTime, reason: text,
    });
    if (error) throw friendly(error, 'Could not submit the overtime request.');
    await logActivity({
        action: 'submit_overtime_request',
        entityType: 'overtime_request',
        entityId: id,
        details: { work_date: workDate, start_time: startTime, end_time: endTime },
    });
}

async function changeOne(call, failure) {
    const { data, error } = await call;
    if (error) throw friendly(error, failure);
    if (!asArray(data).length) throw new Error('This request was already changed. Refresh and try again.');
    return data[0];
}

async function cancelOvertimeRequest(id) {
    await changeOne(backend.overtime.cancelOvertime(id), 'Could not cancel the request.');
    await logActivity({ action: 'cancel_overtime_request', entityType: 'overtime_request', entityId: id });
}

/** Approve or reject a pending request. Used by this view and the approvals inbox. */
async function decideOvertimeRequest(id, status, note = '') {
    const requestId = String(id || '').trim();
    if (!requestId) throw new Error('Overtime request id is required');
    if (status !== 'approved' && status !== 'rejected') throw new Error('Decision must be "approved" or "rejected"');
    const decisionNote = String(note || '').trim().slice(0, 500) || null;
    const row = await changeOne(
        backend.overtime.decideOvertime(requestId, { status, decision_note: decisionNote }),
        'Could not save the decision.',
    );
    await logActivity({
        action: status === 'approved' ? 'approve_overtime' : 'reject_overtime',
        entityType: 'overtime_request',
        entityId: requestId,
        details: { status },
    });
    return row;
}

/** HR/superadmin correction of a decided request. */
async function correctOvertimeRequest(id, { status, startTime, endTime, workDate, note }) {
    validateTimes({ workDate, startTime, endTime });
    if (!['approved', 'rejected', 'cancelled'].includes(status)) throw new Error('Choose a status');
    await changeOne(backend.overtime.correctOvertime(id, {
        status,
        start_time: startTime,
        end_time: endTime,
        decision_note: String(note || '').trim().slice(0, 500) || null,
    }), 'Could not save the correction.');
    await logActivity({
        action: 'correct_overtime',
        entityType: 'overtime_request',
        entityId: id,
        details: { status, start_time: startTime, end_time: endTime },
    });
}

/** Pending requests the current user may decide, oldest date first. */
async function fetchPendingOvertimeForApproval() {
    const me = currentEmployeeId();
    // RLS returns only own, team (or all for HR) rows, so anything not mine is decidable.
    const rows = await fetchOvertime({ status: 'pending' });
    return rows
        .filter((r) => r.employee_id !== me)
        .reverse()
        .map((r) => ({ ...r, employee_name: state.db?.[r.employee_id]?.name || r.employee_id }));
}

// --- Shifts ---

async function saveShift(input) {
    const name = String(input?.name || '').trim();
    if (!name || name.length > 60) throw new Error('Shift name is required (max 60 characters)');
    if (!TIME_RE.test(input.startTime) || !TIME_RE.test(input.endTime) || input.startTime === input.endTime) {
        throw new Error('Choose different start and end times');
    }
    const breakMinutes = Number(input.breakMinutes);
    const graceMinutes = Number(input.graceMinutes);
    if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 480) throw new Error('Break must be 0 to 480 minutes');
    if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 240) throw new Error('Grace must be 0 to 240 minutes');
    const row = {
        name,
        start_time: input.startTime,
        end_time: input.endTime,
        break_minutes: breakMinutes,
        grace_minutes: graceMinutes,
        active: input.active !== false,
        is_default: input.isDefault === true && input.active !== false,
    };
    if (input.id) row.id = input.id;
    const { data, error } = await backend.overtime.saveShift(row);
    if (error) throw friendly(error, 'Could not save the shift.');
    if (!asArray(data).length) throw new Error('You cannot change shifts.');
    await logActivity({ action: 'save_work_shift', entityType: 'work_shift', entityId: data[0].id, details: { name } });
}

/** Assign a shift to one day, or clear it when shiftId is empty. */
async function setAssignment(employeeId, workDate, shiftId) {
    assertDate(workDate, 'Date');
    const { error } = shiftId
        ? await backend.overtime.upsertAssignments([{ employee_id: employeeId, work_date: workDate, shift_id: shiftId }])
        : await backend.overtime.deleteAssignment(employeeId, workDate);
    if (error) throw friendly(error, 'Could not save the assignment.');
    await logActivity({
        action: 'assign_shift',
        entityType: 'shift_assignment',
        entityId: employeeId,
        details: { work_date: workDate, shift_id: shiftId || null },
    });
}

async function bulkAssign({ employeeIds, shiftId, from, to, includeWeekends = false }) {
    if (!employeeIds?.length) throw new Error('Select at least one employee');
    if (!shiftId) throw new Error('Select a shift');
    assertDate(from, 'Start date');
    assertDate(to, 'End date');
    if (from > to) throw new Error('The end date is before the start date');
    if (to > addDays(from, MAX_RANGE_DAYS - 1)) throw new Error(`Assign at most ${MAX_RANGE_DAYS} days at once`);

    const rows = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
        const day = new Date(`${date}T00:00:00Z`).getUTCDay();
        if (!includeWeekends && (day === 0 || day === 6)) continue;
        employeeIds.forEach((employee_id) => rows.push({ employee_id, work_date: date, shift_id: shiftId }));
    }
    if (!rows.length) throw new Error('No days to assign in this range');
    for (let i = 0; i < rows.length; i += 500) {
        const { error } = await backend.overtime.upsertAssignments(rows.slice(i, i + 500));
        if (error) throw friendly(error, 'Could not save the assignments.');
    }
    await logActivity({
        action: 'bulk_assign_shift',
        entityType: 'shift_assignment',
        entityId: shiftId,
        details: { from, to, employees: employeeIds.length },
    });
    return rows.length;
}

/** Map of punch id -> minutes late, using the same rule as the payroll export. */
async function fetchLateArrivals(punches) {
    if (!punches?.length) return new Map();
    const dates = punches.map((p) => jakartaDate(p.event_time)).sort();
    const [from, to] = [dates[0], dates[dates.length - 1]];
    const people = new Set(punches.map((p) => p.employee_id));
    try {
        const [shifts, assignments, holidays, leaves] = await Promise.all([
            fetchShifts(),
            fetchAssignments({ from, to, employeeId: people.size === 1 ? [...people][0] : undefined }),
            fetchHolidays(from, to),
            readList('fetchLateArrivals leave', backend.overtime.listPayrollLeave(from, to)),
        ]);
        return lateArrivals({ punches, leaves, shifts, assignments, holidays });
    } catch (error) {
        // The punches are still worth showing without the flag.
        debugError('[overtime] late flags:', error);
        return new Map();
    }
}

// --- Payroll export ---

async function buildPayrollReport({ from, to }) {
    assertDate(from, 'Start date');
    assertDate(to, 'End date');
    if (from > to) throw new Error('The end date is before the start date');
    if (to > addDays(from, MAX_RANGE_DAYS - 1)) throw new Error(`Choose at most ${MAX_RANGE_DAYS} days`);

    // Extra day at the end catches the clock-out of an overnight shift.
    const punchFrom = jakartaInstant(from).toISOString();
    const punchTo = jakartaInstant(addDays(to, 2)).toISOString();
    let data;
    try {
        data = await Promise.all([
            backend.overtime.listPayrollPunches(punchFrom, punchTo).then(unwrap),
            backend.overtime.listPayrollLeave(from, to).then(unwrap),
            fetchShifts(),
            fetchAssignments({ from, to }),
            fetchOvertime({ from, to, status: 'approved' }),
            fetchHolidays(from, to),
        ]);
    } catch (error) {
        // A partial read would give wrong pay figures, so fail the whole report.
        throw friendly(error, 'Could not load the payroll data.');
    }
    const [punches, leaves, shifts, assignments, overtime, holidays] = data;
    return buildPayrollRows({
        from, to, today: jakartaDate(),
        employees: Object.values(state.db || {}).sort((a, b) => String(a.name).localeCompare(String(b.name))),
        punches, leaves, shifts, assignments, overtime, holidays,
    });
}

export {
    DEFAULT_SHIFT,
    currentEmployeeId,
    isHrUser,
    assignableEmployees,
    fetchShifts,
    fetchLateArrivals,
    fetchAssignments,
    fetchOvertime,
    fetchHolidays,
    fetchOvertimeWarnings,
    previewOvertimeWarnings,
    fetchPendingOvertimeForApproval,
    submitOvertimeRequest,
    cancelOvertimeRequest,
    decideOvertimeRequest,
    correctOvertimeRequest,
    saveShift,
    setAssignment,
    bulkAssign,
    buildPayrollReport,
};
