import {
    state,
    emit,
    generateUuid,
    isMissingRelationError,
    debugError,
    asArray,
    toNumber,
} from './runtime.js';
import { backend } from '../../lib/backend.js';
import { logActivity } from './activity.js';
import { requestLeaveNotification } from '../../lib/edge/notifications.js';

const VALID_STATUSES = new Set(['pending', 'approved', 'rejected', 'cancelled']);

function currentEmployeeId() {
    return String(state.currentUser?.id || '').trim();
}

function currentYear() {
    return new Date().getFullYear();
}

function localIsoDate(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Count Mon–Fri days between two date strings (inclusive), skipping public holidays.
function countWorkingDays(startDate, endDate, holidays = state.publicHolidays) {
    const s = new Date(`${startDate}T00:00:00`);
    const e = new Date(`${endDate}T00:00:00`);
    if (isNaN(s) || isNaN(e) || s > e) return 0;
    const off = new Set(asArray(holidays).map(h => String(h.holiday_date).slice(0, 10)));
    let count = 0;
    const cur = new Date(s);
    while (cur <= e) {
        const day = cur.getDay();
        if (day !== 0 && day !== 6 && !off.has(localIsoDate(cur))) count++;
        cur.setDate(cur.getDate() + 1);
    }
    return count;
}

// Days charged for a request: 0 when nothing is chargeable, 0.5 for a half day.
function leaveDays(startDate, endDate, halfDay, holidays = state.publicHolidays) {
    const days = countWorkingDays(startDate, endDate, holidays);
    if (!halfDay) return days;
    return startDate === endDate && days === 1 ? 0.5 : 0;
}

async function fetchHolidays() {
    try {
        const { data, error } = await backend.leave.listHolidays();
        if (error) throw error;
        state.publicHolidays = asArray(data);
    } catch (error) {
        if (!isMissingRelationError(error)) debugError('[leave] fetchHolidays:', error);
        state.publicHolidays = [];
    }
    emit('data:publicHolidays', state.publicHolidays);
    return state.publicHolidays;
}

async function addHoliday({ date, name, isJointLeave = false } = {}) {
    const holidayDate = String(date || '').trim();
    const label = String(name || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayDate)) throw new Error('Holiday date is required');
    if (!label || label.length > 120) throw new Error('Holiday name is required (max 120 characters)');
    if ((state.publicHolidays || []).some(h => h.holiday_date === holidayDate)) {
        throw new Error('A holiday already exists on that date');
    }
    const { error } = await backend.leave.addHoliday({
        holiday_date: holidayDate,
        name: label,
        is_joint_leave: Boolean(isJointLeave),
    });
    if (error) throw error;
    await logActivity({
        action: 'add_public_holiday',
        entityType: 'public_holiday',
        entityId: holidayDate,
        details: { name: label, is_joint_leave: Boolean(isJointLeave) },
    });
    await fetchHolidays();
}

async function deleteHoliday(date) {
    const holidayDate = String(date || '').trim();
    if (!holidayDate) throw new Error('Holiday date is required');
    const { error } = await backend.leave.deleteHoliday(holidayDate);
    if (error) throw error;
    await logActivity({
        action: 'delete_public_holiday',
        entityType: 'public_holiday',
        entityId: holidayDate,
    });
    await fetchHolidays();
}

// Lets the view tell "nothing to show" apart from "could not load".
function setLoadError(key, failed) {
    state.leaveLoadErrors = { ...state.leaveLoadErrors, [key]: failed };
}

async function fetchLeaveTypes() {
    try {
        const { data, error } = await backend.leave.listLeaveTypes();
        if (error) throw error;
        setLoadError('types', false);
        state.leaveTypes = asArray(data);
        emit('data:leaveTypes', state.leaveTypes);
        return state.leaveTypes;
    } catch (error) {
        setLoadError('types', !isMissingRelationError(error));
        if (!isMissingRelationError(error)) debugError('[leave] fetchLeaveTypes:', error);
        state.leaveTypes = [];
        emit('data:leaveTypes', state.leaveTypes);
        return [];
    }
}

async function fetchMyLeave(filters = {}) {
    const employeeId = currentEmployeeId();
    if (!employeeId) {
        state.myLeave = [];
        emit('data:myLeave', state.myLeave);
        return [];
    }
    try {
        const { data, error } = await backend.leave.listMyLeave(employeeId, filters);
        if (error) throw error;
        setLoadError('myLeave', false);
        state.myLeave = asArray(data);
        emit('data:myLeave', state.myLeave);
        return state.myLeave;
    } catch (error) {
        setLoadError('myLeave', !isMissingRelationError(error));
        if (!isMissingRelationError(error)) debugError('[leave] fetchMyLeave:', error);
        state.myLeave = [];
        emit('data:myLeave', state.myLeave);
        return [];
    }
}

async function fetchLeaveRequests(filters = {}) {
    try {
        const { data, error } = await backend.leave.listLeaveRequests(filters);
        if (error) throw error;
        setLoadError('requests', false);
        state.leaveRequests = asArray(data);
        emit('data:leaveRequests', state.leaveRequests);
        return state.leaveRequests;
    } catch (error) {
        setLoadError('requests', !isMissingRelationError(error));
        if (!isMissingRelationError(error)) debugError('[leave] fetchLeaveRequests:', error);
        state.leaveRequests = [];
        emit('data:leaveRequests', state.leaveRequests);
        return [];
    }
}

async function fetchMyBalances(year = currentYear()) {
    const employeeId = currentEmployeeId();
    if (!employeeId) {
        state.myLeaveBalances = [];
        emit('data:myLeaveBalances', state.myLeaveBalances);
        return [];
    }
    try {
        const { data, error } = await backend.leave.listMyBalances(employeeId, year);
        if (error) throw error;
        setLoadError('balances', false);
        state.myLeaveBalances = asArray(data);
        emit('data:myLeaveBalances', state.myLeaveBalances);
        return state.myLeaveBalances;
    } catch (error) {
        setLoadError('balances', !isMissingRelationError(error));
        if (!isMissingRelationError(error)) debugError('[leave] fetchMyBalances:', error);
        state.myLeaveBalances = [];
        emit('data:myLeaveBalances', state.myLeaveBalances);
        return [];
    }
}

async function fetchBalances(filters = {}) {
    try {
        const { data, error } = await backend.leave.listBalances(filters);
        if (error) throw error;
        setLoadError('balancesAll', false);
        state.leaveBalances = asArray(data);
        emit('data:leaveBalances', state.leaveBalances);
        return state.leaveBalances;
    } catch (error) {
        setLoadError('balancesAll', !isMissingRelationError(error));
        if (!isMissingRelationError(error)) debugError('[leave] fetchBalances:', error);
        state.leaveBalances = [];
        emit('data:leaveBalances', state.leaveBalances);
        return [];
    }
}

// HR view: includes types that are switched off.
async function fetchAllLeaveTypes() {
    const { data, error } = await backend.leave.listAllLeaveTypes();
    if (error) {
        debugError('[leave] fetchAllLeaveTypes:', error);
        return [];
    }
    return asArray(data);
}

async function saveLeaveType({ id, code, nameId, nameEn, quota, isPaid, requiresAttachment, active }) {
    const payload = {
        code: code || String(nameId || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
        name_id: String(nameId || '').trim(),
        name_en: String(nameEn || '').trim(),
        default_quota_days: quota,
        is_paid: Boolean(isPaid),
        requires_attachment: Boolean(requiresAttachment),
        active: Boolean(active),
        updated_at: new Date().toISOString(),
    };
    if (id) payload.id = id;
    if (!payload.code || !payload.name_id || !payload.name_en) throw new Error('A leave type needs both names');
    const { data, error } = await backend.leave.upsertLeaveType(payload);
    if (error) throw error;
    await logActivity({
        action: id ? 'update_leave_type' : 'create_leave_type',
        entityType: 'leave_type',
        entityId: data?.id || id,
        details: { name: payload.name_id, quota },
    });
    await fetchLeaveTypes();
    return data;
}

// Sets one person's yearly entitlement. used_days is left to the database.
async function saveBalance({ employeeId, leaveTypeId, year, entitled, carried }) {
    if (!employeeId || !leaveTypeId || !year) throw new Error('Choose a person, a leave type and a year');
    const { data, error } = await backend.leave.upsertBalance({
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        year,
        entitled_days: entitled,
        carried_over_days: carried,
        updated_at: new Date().toISOString(),
    });
    if (error) throw error;
    await logActivity({
        action: 'set_leave_balance',
        entityType: 'leave_balance',
        entityId: data?.id,
        details: { employee_id: employeeId, year, entitled_days: entitled, carried_over_days: carried },
    });
    return data;
}

async function submitLeaveRequest({ leaveTypeId, startDate, endDate, halfDay = false, reason = '', attachmentFile = null } = {}) {
    const employeeId = currentEmployeeId();
    if (!employeeId) throw new Error('You must be signed in to submit a leave request');
    if (!leaveTypeId) throw new Error('Leave type is required');
    if (!startDate || !endDate) throw new Error('Start and end dates are required');

    if (halfDay && startDate !== endDate) throw new Error('Half day leave must start and end on the same date');
    const days = leaveDays(startDate, endDate, halfDay, await fetchHolidays());
    if (days <= 0) throw new Error('No working days in the selected date range');

    // Quota check for types with a limit
    const types = state.leaveTypes?.length ? state.leaveTypes : await fetchLeaveTypes();
    const leaveType = types.find(t => t.id === leaveTypeId);
    if (leaveType?.default_quota_days) {
        const year = Number(startDate.slice(0, 4));
        const { data: balances, error: balanceError } = await backend.leave.listMyBalances(employeeId, year);
        if (balanceError) throw balanceError;
        const balance = asArray(balances).find(b => b.leave_type_id === leaveTypeId);
        const remaining = toNumber(balance ? balance.remaining_days : leaveType.default_quota_days, 0);
        if (days > remaining) {
            throw new Error(`Insufficient ${leaveType.name_id} balance. Remaining: ${remaining} day(s), requested: ${days}`);
        }
    }

    if (leaveType?.requires_attachment && !attachmentFile) {
        throw new Error(`Attach a document for ${leaveType.name_id}.`);
    }

    const requestId = generateUuid();
    const row = {
        id: requestId,
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: startDate,
        end_date: endDate,
        days_count: days,
        half_day: Boolean(halfDay),
        reason: String(reason || '').trim() || null,
        status: 'pending',
        created_by: employeeId,
    };

    let attachmentBlob = null;
    let storagePath = null;
    if (attachmentFile) {
        attachmentBlob = attachmentFile;
        const safeFilename = attachmentFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        storagePath = `${employeeId}/${requestId}/${safeFilename}`;
    }

    const { data, error } = await backend.leave.createLeaveRequest(row, attachmentBlob, storagePath);
    if (error) throw error;

    await logActivity({
        action: 'submit_leave_request',
        entityType: 'leave_request',
        entityId: requestId,
        details: { leave_type_id: leaveTypeId, start_date: startDate, end_date: endDate, days_count: row.days_count },
    });

    try {
        await requestLeaveNotification(requestId);
    } catch {
        // Non-blocking — notification failure doesn't abort submission
    }

    await fetchMyLeave();
    return data;
}

async function decideLeaveRequest(id, { status, decisionNote = '' } = {}) {
    const requestId = String(id || '').trim();
    if (!requestId) throw new Error('Leave request id is required');
    if (!VALID_STATUSES.has(status) || status === 'pending' || status === 'cancelled') {
        throw new Error('Decision must be "approved" or "rejected"');
    }

    const approverId = currentEmployeeId();

    const patch = {
        status,
        approver_id: approverId,
        decided_at: new Date().toISOString(),
        decision_note: String(decisionNote || '').trim() || null,
    };

    const { data, error } = await backend.leave.decideLeaveRequest(requestId, patch);
    if (error) throw error;

    await logActivity({
        action: status === 'approved' ? 'approve_leave' : 'reject_leave',
        entityType: 'leave_request',
        entityId: requestId,
        details: { status, decision_note: patch.decision_note },
    });

    try {
        await requestLeaveNotification(requestId);
    } catch {
        // Non-blocking
    }

    await fetchLeaveRequests();
    return data;
}

async function cancelLeaveRequest(id) {
    const requestId = String(id || '').trim();
    if (!requestId) return;
    const { error } = await backend.leave.cancelLeaveRequest(requestId);
    if (error) throw error;
    await logActivity({
        action: 'cancel_leave_request',
        entityType: 'leave_request',
        entityId: requestId,
    });
    await fetchMyLeave();
}

async function getLeaveAttachmentUrl(record) {
    if (!record?.attachment_storage_path) return null;
    const { data, error } = await backend.leave.getLeaveAttachmentUrl(record.attachment_storage_path);
    if (error) throw error;
    return data?.signedUrl || null;
}

export {
    countWorkingDays,
    leaveDays,
    fetchHolidays,
    addHoliday,
    deleteHoliday,
    fetchLeaveTypes,
    fetchAllLeaveTypes,
    saveLeaveType,
    saveBalance,
    fetchMyLeave,
    fetchLeaveRequests,
    fetchMyBalances,
    fetchBalances,
    submitLeaveRequest,
    decideLeaveRequest,
    cancelLeaveRequest,
    getLeaveAttachmentUrl,
};
