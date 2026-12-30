import { formatDate } from '../../lib/format.js';
import { state } from './runtime.js';
import { backend } from '../../lib/backend.js';
import { isModuleEnabled } from '../../config/app-modules.js';
import { logActivity } from './activity.js';
import { fetchLeaveTypes, fetchLeaveRequests, fetchMyLeave, decideLeaveRequest } from './leave.js';
import {
    fetchKpiDefinitions,
    fetchKpiDefinitionVersions,
    fetchEmployeeKpiTargetVersions,
    decideKpiDefinitionVersion,
    decideEmployeeKpiTargetVersion,
} from './kpi.js';
import { fetchHeadcountRequests } from './manpower.js';
import { fetchOvertime, fetchPendingOvertimeForApproval, decideOvertimeRequest, isHrUser } from './overtime.js';
import { requestKpiDefinitionNotification, requestKpiTargetNotification } from '../../lib/edge/notifications.js';
import { debugError, formatPeriod } from '../../lib/utils.js';

// --- Notifications ---

async function fetchNotifications(limit) {
    const { data, error } = await backend.approvals.listNotifications(limit);
    if (error) throw error;
    return data || [];
}

async function fetchUnreadCount() {
    const { count, error } = await backend.approvals.countUnread();
    if (error) throw error;
    return count || 0;
}

async function markNotificationRead(id) {
    const { error } = await backend.approvals.markRead(id);
    if (error) throw error;
}

async function markAllNotificationsRead() {
    const { error } = await backend.approvals.markAllRead();
    if (error) throw error;
}

// --- Pending approvals ---
// The role checks below mirror the RLS UPDATE policies of each table, minus own requests:
//   leave_requests                 superadmin, hr, or manager of the direct report / same department
//   kpi_definition_versions        superadmin, hr
//   employee_kpi_target_versions   superadmin, hr
//   headcount_requests             superadmin, hr
//   overtime_requests              superadmin, hr, direct manager (any role), same-department manager

const userId = () => String(state.currentUser?.id || '');
const userRole = () => String(state.currentUser?.role || '').toLowerCase();
const isHrRole = () => userRole() === 'superadmin' || userRole() === 'hr';
const employeeName = (id) => state.db?.[id]?.name || id || '-';
const isPending = (row) => String(row.status ?? row.approval_status) === 'pending';
const notMine = (requesterId) => requesterId !== userId();

function canDecideLeaveFor(employeeId) {
    if (isHrRole()) return true;
    const employee = state.db?.[employeeId];
    if (userRole() !== 'manager' || !employee) return false;
    const department = state.currentUser?.department;
    return employee.manager_id === userId() || Boolean(department && employee.department === department);
}

// Re-read before deciding: another approver may have acted, and a second approval
// would deduct the leave balance twice.
function requirePending(rows, id) {
    if (!rows.some(row => row.id === id && isPending(row))) {
        throw new Error('This request was already decided or withdrawn.');
    }
}

async function loadLeave() {
    await fetchLeaveTypes();
    return fetchLeaveRequests();
}

async function decideLeave(row, status, reason) {
    requirePending(await loadLeave(), row.id);
    await decideLeaveRequest(row.id, { status, decisionNote: reason });
}

async function loadKpiDefinitionVersions() {
    const [, versions] = await Promise.all([fetchKpiDefinitions(), fetchKpiDefinitionVersions()]);
    return versions;
}

// Same log action and email request as the KPI screen (modules/kpi.js).
async function recordKpiDecision({ id, status, reason, scope, entityType, sendEmail }) {
    const verb = status === 'approved' ? 'approve' : 'reject';
    await logActivity({
        action: `kpi.${scope}.${verb}`,
        entityType,
        entityId: id,
        details: reason ? { reason } : {},
    });
    try {
        await sendEmail(id);
    } catch (error) {
        debugError(`[approvals] KPI ${scope} email failed:`, error);
    }
}

async function decideKpiDefinition(row, status, reason) {
    requirePending(await loadKpiDefinitionVersions(), row.id);
    await decideKpiDefinitionVersion(row.id, status, reason);
    await recordKpiDecision({
        id: row.id, status, reason, scope: 'definition',
        entityType: 'kpi_definition_version', sendEmail: requestKpiDefinitionNotification,
    });
}

async function decideKpiTarget(row, status, reason) {
    requirePending(await fetchEmployeeKpiTargetVersions(), row.id);
    await decideEmployeeKpiTargetVersion(row.id, status, reason);
    await recordKpiDecision({
        id: row.id, status, reason, scope: 'target',
        entityType: 'employee_kpi_target_version', sendEmail: requestKpiTargetNotification,
    });
}

async function decideHeadcount(row, status, reason) {
    const { error } = await backend.approvals.decideHeadcountRequest(row.id, {
        approval_status: status,
        approved_by: userId(),
        approval_note: reason,
    });
    if (error) throw error;
    await logActivity({
        action: status === 'approved' ? 'headcount_request.approve' : 'headcount_request.reject',
        entityType: 'headcount_request',
        entityId: row.id,
        details: { request_code: row.request_code, approval_status: status, approval_note: reason },
    });
}

const kpiSummary = (row, title, detail) => ({
    requesterId: row.requested_by,
    requesterName: employeeName(row.requested_by),
    title,
    detail,
    requestedAt: row.requested_at || row.created_at,
});

// One entry per approvable request type. fetchPending returns what this user can decide,
// fetchMine what this user is still waiting on. Both return raw rows for summarise().
const approvalSources = [
    {
        type: 'leave',
        label: 'Leave',
        icon: 'bi-calendar-check',
        module: 'leave',
        fetchPending: async () => (userRole() === 'manager' || isHrRole()
            ? (await loadLeave()).filter(r => isPending(r) && notMine(r.employee_id) && canDecideLeaveFor(r.employee_id))
            : []),
        fetchMine: async () => (await fetchMyLeave()).filter(isPending),
        summarise: (r) => ({
            requesterId: r.employee_id,
            requesterName: employeeName(r.employee_id),
            title: r.leave_types?.name_id || 'Leave',
            detail: `${formatDate(r.start_date)} to ${formatDate(r.end_date)} · ${r.half_day ? 'half day' : `${r.days_count} day(s)`}${r.reason ? ` · ${r.reason}` : ''}`,
            requestedAt: r.created_at,
        }),
        approve: (row) => decideLeave(row, 'approved', ''),
        reject: (row, reason) => decideLeave(row, 'rejected', reason),
    },
    {
        type: 'kpi_target',
        label: 'KPI targets',
        icon: 'bi-bullseye',
        module: 'kpi',
        fetchPending: async () => {
            if (!isHrRole()) return [];
            await fetchKpiDefinitions();
            return (await fetchEmployeeKpiTargetVersions()).filter(r => isPending(r) && notMine(r.requested_by)
                && (state.currentUser?.role === 'superadmin' || notMine(r.employee_id)));
        },
        fetchMine: async () => (await fetchEmployeeKpiTargetVersions())
            .filter(r => isPending(r) && r.requested_by === userId()),
        summarise: (r) => {
            const definition = state.kpiConfig?.find(d => d.id === r.kpi_id);
            const value = r.target_value === null ? 'clear override' : `${r.target_value} ${r.unit || definition?.unit || ''}`.trim();
            return kpiSummary(r, `${definition?.name || 'KPI'} for ${employeeName(r.employee_id)}`,
                `${formatPeriod(r.effective_period)} · target: ${value}${r.request_note ? ` · ${r.request_note}` : ''}`);
        },
        approve: (row) => decideKpiTarget(row, 'approved', ''),
        reject: (row, reason) => decideKpiTarget(row, 'rejected', reason),
    },
    {
        type: 'kpi_definition',
        label: 'KPI definitions',
        icon: 'bi-sliders',
        module: 'kpi',
        fetchPending: async () => (isHrRole()
            ? (await loadKpiDefinitionVersions()).filter(r => isPending(r) && notMine(r.requested_by))
            : []),
        fetchMine: async () => (await fetchKpiDefinitionVersions())
            .filter(r => isPending(r) && r.requested_by === userId()),
        summarise: (r) => kpiSummary(r, r.name,
            `${formatPeriod(r.effective_period)} · ${r.category} · target ${r.target} ${r.unit || ''}${r.request_note ? ` · ${r.request_note}` : ''}`),
        approve: (row) => decideKpiDefinition(row, 'approved', ''),
        reject: (row, reason) => decideKpiDefinition(row, 'rejected', reason),
    },
    {
        type: 'headcount',
        label: 'Headcount',
        icon: 'bi-person-plus',
        module: 'manpower',
        fetchPending: async () => (isHrRole()
            ? (await fetchHeadcountRequests()).filter(r => isPending(r) && notMine(r.requested_by))
            : []),
        fetchMine: async () => (await fetchHeadcountRequests())
            .filter(r => isPending(r) && r.requested_by === userId()),
        summarise: (r) => ({
            requesterId: r.requested_by,
            requesterName: r.requested_by_name || employeeName(r.requested_by),
            title: `${r.requested_count} × ${r.position} (${r.department})`,
            detail: `${r.request_code} · ${r.priority} priority${r.business_reason ? ` · ${r.business_reason}` : ''}`,
            requestedAt: r.created_at,
        }),
        approve: (row) => decideHeadcount(row, 'approved', ''),
        reject: (row, reason) => decideHeadcount(row, 'rejected', reason),
    },
    {
        type: 'overtime',
        label: 'Overtime',
        icon: 'bi-clock-history',
        module: 'overtime',
        fetchPending: () => fetchPendingOvertimeForApproval(),
        fetchMine: () => fetchOvertime({ status: 'pending', employeeId: userId() }),
        summarise: (r) => ({
            requesterId: r.employee_id,
            requesterName: employeeName(r.employee_id),
            title: 'Overtime',
            detail: `${formatDate(r.work_date)}, ${String(r.start_time).slice(0, 5)} to ${String(r.end_time).slice(0, 5)} · ${r.reason}`,
            requestedAt: r.created_at,
        }),
        approve: (row) => decideOvertimeRequest(row.id, 'approved'),
        reject: (row, reason) => decideOvertimeRequest(row.id, 'rejected', reason),
    },
];

function canApproveAnything() {
    if (['superadmin', 'hr', 'manager'].includes(userRole())) return true;
    // Overtime can also be decided by HR-department staff and by any direct manager, e.g. a director.
    return isModuleEnabled('overtime')
        && (isHrUser() || Object.values(state.db || {}).some(e => e.manager_id === userId()));
}

async function collect(method) {
    const enabled = approvalSources.filter(source => isModuleEnabled(source.module));
    const results = await Promise.allSettled(enabled.map(async (source) => {
        const rows = await source[method]();
        return rows.map(row => ({ source, row, ...source.summarise(row) }));
    }));
    results
        .filter(result => result.status === 'rejected')
        .forEach(result => debugError('[approvals] load failed:', result.reason));
    return {
        items: results
            .flatMap(result => result.value || [])
            .sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt))),
        failed: results.some(result => result.status === 'rejected'),
    };
}

// Sources share module state (e.g. KPI versions), so load the two lists one after the other.
async function loadApprovals() {
    const pending = await collect('fetchPending');
    const mine = await collect('fetchMine');
    return { pending: pending.items, mine: mine.items, failed: pending.failed || mine.failed };
}

export {
    approvalSources,
    canApproveAnything,
    loadApprovals,
    fetchNotifications,
    fetchUnreadCount,
    markNotificationRead,
    markAllNotificationsRead,
};
