import { friendlyMessage } from '../lib/errors.js';
// ==================================================
// KPI MODULE — KPI Input & Management
// ==================================================

import { state, updaterName, isAdmin } from '../lib/store.js';
import { escapeHTML, escapeInlineArg, formatPeriod, formatNumber, debugError, formatDateTime } from '../lib/utils.js';
import {
    saveKpiDefinition,
    submitKpiDefinitionVersion,
    decideKpiDefinitionVersion,
    deleteKpiDefinition,
    saveKpiRecord,
    deleteKpiRecord,
    fetchKpiRecords,
    submitEmployeeKpiTargetVersions,
    decideEmployeeKpiTargetVersion,
} from './data/kpi.js';
import { logActivity } from './data/activity.js';
import { saveSetting } from './data/settings.js';
import {
    requestKpiDefinitionNotification,
    requestKpiTargetNotification,
} from '../lib/edge/notifications.js';
import {
    getEmployeeKpiTarget,
    getKpiRecordTarget,
    getKpiDefinitionForPeriod,
} from './data/targets.js';
import * as notify from '../lib/notify.js';
import { getFilteredEmployeeIds, getDirectorOperationalScopeIds } from '../lib/reportFilters.js';
import { requireRecentAuth } from './auth.js';

// ---- RENDER KPI SETTINGS TAB ----
export function renderKpiManager() {
    renderKpiDefinitions();
    renderKpiTargetConfig();
    renderKpiGovernanceControls();
    renderKpiPendingApprovals();
    renderKpiVersionHistory();
}

function isHrApproverRole() {
    return state.currentUser?.role === 'superadmin' || state.currentUser?.role === 'hr';
}

function canEditKpiSettings() {
    return state.currentUser?.role === 'superadmin'
        || state.currentUser?.role === 'manager'
        || state.currentUser?.role === 'hr';
}

function isKpiApprovalRequired() {
    const val = String(state.appSettings?.kpi_hr_approval_required || '').toLowerCase();
    return ['1', 'true', 'yes', 'on'].includes(val);
}

function formatKpiStatusBadge(status) {
    const key = String(status || 'approved').toLowerCase();
    if (key === 'pending') return '<span class="badge bg-warning text-dark ms-2">Pending Approval</span>';
    if (key === 'rejected') return '<span class="badge bg-danger ms-2">Rejected</span>';
    return '<span class="badge bg-success-subtle text-success border ms-2">Approved</span>';
}

async function sendApprovalNotification(requester, contextLabel) {
    try {
        const result = await requester();
        if (result?.delivered === false && result?.provider === 'unconfigured') {
            debugError(`${contextLabel} notification skipped: email provider is not configured.`);
        }
        return result;
    } catch (error) {
        debugError(`${contextLabel} notification failed:`, error);
        await notify.warn(`${contextLabel} saved, but notification delivery failed: ${error.message}`);
        return null;
    }
}

function isDefinitionActive(kpi, period = '') {
    const status = String(kpi?.approval_status || 'approved').toLowerCase();
    if (status !== 'approved') return false;
    if (kpi?.is_active === false) return false;
    const effective = String(kpi?.effective_period || '').trim();
    if (!period || !effective) return true;
    return effective <= period;
}

function normalizeEmployeeId(value) {
    return String(value ?? '').trim();
}

function setKpiRecordsCount(visibleCount, scopedCount = visibleCount) {
    const badge = document.getElementById('kpi-records-count');
    if (!badge) return;
    badge.innerText = String(visibleCount);
    badge.title = visibleCount === scopedCount
        ? `${visibleCount} KPI record${visibleCount === 1 ? '' : 's'} shown`
        : `Showing ${visibleCount} of ${scopedCount} KPI records`;
}

const KPI_UNIT_OPTIONS = [
    '',
    '%',
    'IDR',
    'Count',
    'Point',
    'Hours',
    'Days',
    'Leads',
    'Clients',
    'Items',
    'Projects',
];

function renderKpiUnitOptions(selectedValue = '') {
    const unitSelect = document.getElementById('kpi-def-unit');
    if (!unitSelect) return;

    const normalized = String(selectedValue || unitSelect.value || '').trim();
    unitSelect.innerHTML = KPI_UNIT_OPTIONS
        .map(unit => `<option value="${escapeHTML(unit)}">${escapeHTML(unit || '-- Unit --')}</option>`)
        .join('');

    if (normalized && !KPI_UNIT_OPTIONS.includes(normalized)) {
        unitSelect.innerHTML += `<option value="${escapeHTML(normalized)}">${escapeHTML(normalized)} (Legacy)</option>`;
    }

    unitSelect.value = normalized || '';
}

function getLatestTargetVersionForPeriod(employeeId, kpiId, period, options = {}) {
    const includePending = Boolean(options.includePending);
    return (state.employeeKpiTargetVersions || [])
        .filter(row => String(row.employee_id || '') === String(employeeId || ''))
        .filter(row => String(row.kpi_id || '') === String(kpiId || ''))
        .filter(row => String(row.effective_period || '') === String(period || ''))
        .filter(row => includePending || String(row.status || '').toLowerCase() === 'approved')
        .sort((a, b) => Number(b.version_no || 0) - Number(a.version_no || 0))[0] || null;
}

function getDefinitionMetaForPeriod(kpiId, period) {
    const resolved = getKpiDefinitionForPeriod(kpiId, period);
    if (resolved) return resolved;
    return state.kpiConfig.find(k => String(k.id || '') === String(kpiId || '')) || null;
}


function getManagerScopePositionSet() {
    if (state.currentUser?.role !== 'manager') return null;
    const mgrId = state.currentUser?.id;
    const ownDept = state.db[mgrId]?.department || '';
    const positions = new Set();

    if (ownDept) {
        try {
            const deptMap = JSON.parse(state.appSettings?.dept_positions || '{}');
            const scopedPositions = Array.isArray(deptMap[ownDept]) ? deptMap[ownDept] : [];
            scopedPositions.forEach(pos => {
                if (pos) positions.add(pos);
            });
        } catch {
            // ignore malformed dept_positions payload
        }
    }

    Object.values(state.db || {}).forEach(emp => {
        if (!emp || !emp.position || emp.role !== 'employee') return;
        if (emp.manager_id === mgrId || (ownDept && emp.department === ownDept)) {
            positions.add(emp.position);
        }
    });

    return positions;
}

function getManagerScopeEmployeeIds() {
    if (state.currentUser?.role !== 'manager') return null;
    const mgrId = state.currentUser?.id;
    const ownDept = state.db[mgrId]?.department || '';
    const ids = new Set();

    Object.entries(state.db || {}).forEach(([id, emp]) => {
        if (!emp || emp.role !== 'employee') return;
        if (emp.manager_id === mgrId || (ownDept && emp.department === ownDept)) {
            ids.add(id);
        }
    });

    return ids;
}

function canManageEmployeeTarget(empId) {
    if (state.currentUser?.role === 'superadmin' || state.currentUser?.role === 'hr') return true;
    if (state.currentUser?.role !== 'manager') return false;
    const scopedIds = getManagerScopeEmployeeIds();
    return scopedIds?.has(empId) || false;
}


function getKpiRecordScopeEmployeeIds() {
    const { currentUser, db } = state;
    if (!currentUser) return new Set();

    if (currentUser.role === 'superadmin' || currentUser.role === 'hr') {
        return new Set(Object.keys(db || {}));
    }

    if (currentUser.role === 'manager') {
        return new Set(getManagerScopeEmployeeIds() || []);
    }

    if (currentUser.role === 'director') {
        return new Set(getDirectorOperationalScopeIds(db, currentUser.id));
    }

    if (currentUser.role === 'employee') {
        return new Set([String(currentUser.id)]);
    }

    return new Set();
}

function canManageKpiRecordForEmployee(empId) {
    const target = String(empId || '');
    if (!target) return false;
    const scopedIds = getKpiRecordScopeEmployeeIds();
    return scopedIds.has(target);
}

function getSelectedTargetPeriod() {
    const input = document.getElementById('kpi-target-period');
    return input?.value || '';
}

function getCurrentPeriodKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function onKpiTargetPeriodChange() {
    onKpiEmployeeChange();
}

// The rule lives in app_settings, which only a Super Admin can write.
function renderKpiGovernanceControls() {
    const toggle = document.getElementById('kpi-approval-required-toggle');
    if (!toggle) return;
    toggle.checked = isKpiApprovalRequired();
    toggle.disabled = !isAdmin();
    toggle.title = isAdmin() ? '' : 'Only a Super Admin can change this rule.';
    document.getElementById('kpi-governance-save')?.classList.toggle('d-none', !isAdmin());
}

export async function saveKpiGovernanceConfig() {
    if (!isAdmin()) {
        await notify.error('Only a Super Admin can change the KPI approval rule.');
        return;
    }

    const toggle = document.getElementById('kpi-approval-required-toggle');
    const enabled = Boolean(toggle?.checked);

    try {
        await notify.withLoading(async () => {
            await saveSetting('kpi_hr_approval_required', enabled ? 'true' : 'false');
        }, 'Saving Governance Rule', 'Updating KPI approval policy...');

        await logActivity({
            action: 'kpi.governance.approval_rule',
            entityType: 'app_setting',
            entityId: 'kpi_hr_approval_required',
            details: {
                enabled,
            },
        });

        await notify.success('KPI governance rule saved.');
    } catch (error) {
        debugError('[kpi] governance save failed:', error);
        await notify.error(friendlyMessage(error));
    }
}

function renderKpiPendingApprovals() {
    const container = document.getElementById('kpi-pending-approvals');
    if (!container) return;

    const canApprove = isHrApproverRole();
    const me = String(state.currentUser?.id || '');

    let definitionRows = (state.kpiDefinitionVersions || [])
        .filter(row => String(row.status || '').toLowerCase() === 'pending');
    let targetRows = (state.employeeKpiTargetVersions || [])
        .filter(row => String(row.status || '').toLowerCase() === 'pending');

    if (!canApprove) {
        definitionRows = definitionRows.filter(row => String(row.requested_by || '') === me);
        targetRows = targetRows.filter(row => String(row.requested_by || '') === me);
    }

    definitionRows = definitionRows.slice(0, 10);
    targetRows = targetRows.slice(0, 10);

    if (definitionRows.length === 0 && targetRows.length === 0) {
        container.innerHTML = '<div class="text-muted small fst-italic">No pending approvals.</div>';
        return;
    }

    const definitionHtml = definitionRows.map(row => {
        const targetText = `${formatNumber(row.target || 0)} ${escapeHTML(row.unit || '')}`.trim();
        const actions = canApprove
            ? `<div class="btn-group btn-group-sm ms-2"><button class="btn btn-outline-primary" onclick="window.__app.approveKpiDefinitionVersion('${escapeInlineArg(row.id)}')" title="Approve change" aria-label="Approve change"><i class="bi bi-check-lg"></i></button><button class="btn btn-outline-danger" onclick="window.__app.rejectKpiDefinitionVersion('${escapeInlineArg(row.id)}')" title="Reject change" aria-label="Reject change"><i class="bi bi-x-lg"></i></button></div>`
            : '<span class="badge bg-light text-muted border ms-2">Awaiting HR</span>';

        return `<div class="border rounded p-2 mb-2 bg-white">
            <div class="d-flex justify-content-between align-items-start gap-2">
                <div>
                    <div class="fw-semibold small">Definition: ${escapeHTML(row.name || '-')}</div>
                    <div class="text-muted" style="font-size:11px;">${escapeHTML(row.category || 'General')} | Effective ${escapeHTML(formatPeriod(row.effective_period))} | ${escapeHTML(targetText || '-')}</div>
                    <div class="text-muted" style="font-size:10px;">Requested by: ${escapeHTML(state.db[row.requested_by]?.name || row.requested_by || '-')}</div>
                </div>
                ${actions}
            </div>
        </div>`;
    }).join('');

    const targetHtml = targetRows.map(row => {
        const emp = state.db[row.employee_id];
        const def = state.kpiConfig.find(k => k.id === row.kpi_id);
        const targetText = row.target_value === null || row.target_value === undefined
            ? 'Clear override'
            : `${formatNumber(row.target_value)} ${escapeHTML(row.unit || def?.unit || '')}`.trim();
        const actions = canApprove
            ? `<div class="btn-group btn-group-sm ms-2"><button class="btn btn-outline-primary" onclick="window.__app.approveKpiTargetVersion('${escapeInlineArg(row.id)}')" title="Approve change" aria-label="Approve change"><i class="bi bi-check-lg"></i></button><button class="btn btn-outline-danger" onclick="window.__app.rejectKpiTargetVersion('${escapeInlineArg(row.id)}')" title="Reject change" aria-label="Reject change"><i class="bi bi-x-lg"></i></button></div>`
            : '<span class="badge bg-light text-muted border ms-2">Awaiting HR</span>';

        return `<div class="border rounded p-2 mb-2 bg-white">
            <div class="d-flex justify-content-between align-items-start gap-2">
                <div>
                    <div class="fw-semibold small">Target: ${escapeHTML(emp?.name || row.employee_id)} - ${escapeHTML(def?.name || row.kpi_id)}</div>
                    <div class="text-muted" style="font-size:11px;">Effective ${escapeHTML(formatPeriod(row.effective_period))} | ${targetText}</div>
                    <div class="text-muted" style="font-size:10px;">Requested by: ${escapeHTML(state.db[row.requested_by]?.name || row.requested_by || '-')}</div>
                </div>
                ${actions}
            </div>
        </div>`;
    }).join('');

    container.innerHTML = `<div class="small fw-semibold text-primary mb-2">Definition Changes</div>${definitionHtml || '<div class="text-muted small fst-italic mb-2">No pending definition changes.</div>'}<div class="small fw-semibold text-primary mb-2 mt-2">Target Changes</div>${targetHtml || '<div class="text-muted small fst-italic">No pending target changes.</div>'}`;
}

function renderKpiVersionHistory() {
    const container = document.getElementById('kpi-version-history');
    if (!container) return;

    const definitionRows = (state.kpiDefinitionVersions || []).slice(0, 10);
    const targetRows = (state.employeeKpiTargetVersions || []).slice(0, 10);

    if (definitionRows.length === 0 && targetRows.length === 0) {
        container.innerHTML = '<div class="text-muted small fst-italic">No version history yet.</div>';
        return;
    }

    const defs = definitionRows.map(row => {
        const targetText = `${formatNumber(row.target || 0)} ${escapeHTML(row.unit || '')}`.trim();
        return `<tr>
            <td class="small">Definition</td>
            <td class="small">${escapeHTML(row.name || '-')}</td>
            <td class="small">${escapeHTML(formatPeriod(row.effective_period))}</td>
            <td class="small text-end">v${escapeHTML(String(row.version_no || 0))}</td>
            <td class="small">${formatKpiStatusBadge(row.status)}</td>
            <td class="small">${escapeHTML(targetText || '-')}</td>
        </tr>`;
    }).join('');

    const targets = targetRows.map(row => {
        const emp = state.db[row.employee_id];
        const def = state.kpiConfig.find(k => k.id === row.kpi_id);
        const targetText = row.target_value === null || row.target_value === undefined
            ? 'Clear override'
            : `${formatNumber(row.target_value)} ${escapeHTML(row.unit || def?.unit || '')}`.trim();

        return `<tr>
            <td class="small">Target</td>
            <td class="small">${escapeHTML(emp?.name || row.employee_id)} / ${escapeHTML(def?.name || row.kpi_id)}</td>
            <td class="small">${escapeHTML(formatPeriod(row.effective_period))}</td>
            <td class="small text-end">v${escapeHTML(String(row.version_no || 0))}</td>
            <td class="small">${formatKpiStatusBadge(row.status)}</td>
            <td class="small">${escapeHTML(targetText)}</td>
        </tr>`;
    }).join('');

    container.innerHTML = `<div class="table-responsive"><table class="table table-sm align-middle mb-0"><thead class="table-light sticky-top"><tr><th>Type</th><th>Scope</th><th>Effective</th><th class="text-end">Version</th><th>Status</th><th>Value</th></tr></thead><tbody>${defs}${targets}</tbody></table></div>`;
}

export async function approveKpiDefinitionVersion(versionId) {
    if (!isHrApproverRole()) {
        await notify.error('Only HR or Super Admin can approve KPI changes.');
        return;
    }
    await decideKpiDefinitionVersion(versionId, 'approved');
    await logActivity({ action: 'kpi.definition.approve', entityType: 'kpi_definition_version', entityId: versionId, details: {} });
    await sendApprovalNotification(
        () => requestKpiDefinitionNotification(versionId),
        'KPI definition approval'
    );
    renderKpiManager();
    await notify.success('KPI definition version approved.');
}

export async function rejectKpiDefinitionVersion(versionId) {
    if (!isHrApproverRole()) {
        await notify.error('Only HR or Super Admin can reject KPI changes.');
        return;
    }
    const reason = await notify.input({ title: 'Rejection Reason', input: 'textarea', inputValue: '', confirmButtonText: 'Reject' });
    if (reason === null) return;
    await decideKpiDefinitionVersion(versionId, 'rejected', reason);
    await logActivity({ action: 'kpi.definition.reject', entityType: 'kpi_definition_version', entityId: versionId, details: { reason } });
    await sendApprovalNotification(
        () => requestKpiDefinitionNotification(versionId),
        'KPI definition rejection'
    );
    renderKpiManager();
    await notify.success('KPI definition version rejected.');
}

export async function approveKpiTargetVersion(versionId) {
    if (!isHrApproverRole()) {
        await notify.error('Only HR or Super Admin can approve KPI changes.');
        return;
    }
    await decideEmployeeKpiTargetVersion(versionId, 'approved');
    await logActivity({ action: 'kpi.target.approve', entityType: 'employee_kpi_target_version', entityId: versionId, details: {} });
    await sendApprovalNotification(
        () => requestKpiTargetNotification(versionId),
        'KPI target approval'
    );
    renderKpiManager();
    await notify.success('KPI target version approved.');
}

export async function rejectKpiTargetVersion(versionId) {
    if (!isHrApproverRole()) {
        await notify.error('Only HR or Super Admin can reject KPI changes.');
        return;
    }
    const reason = await notify.input({ title: 'Rejection Reason', input: 'textarea', inputValue: '', confirmButtonText: 'Reject' });
    if (reason === null) return;
    await decideEmployeeKpiTargetVersion(versionId, 'rejected', reason);
    await logActivity({ action: 'kpi.target.reject', entityType: 'employee_kpi_target_version', entityId: versionId, details: { reason } });
    await sendApprovalNotification(
        () => requestKpiTargetNotification(versionId),
        'KPI target rejection'
    );
    renderKpiManager();
    await notify.success('KPI target version rejected.');
}

// ---- KPI DEFINITIONS (Admin only) ----
function renderKpiDefinitions() {
    const container = document.getElementById('kpi-definitions-list');
    if (!container) return;
    container.innerHTML = '';

    const isEditor = canEditKpiSettings();
    let defs = state.kpiConfig || [];

    if (state.currentUser?.role === 'manager') {
        const managedPositions = getManagerScopePositionSet();
        defs = defs.filter(kpi => {
            const cat = kpi.category || 'General';
            return cat === 'General' || managedPositions?.has(cat);
        });
    }

    if (defs.length === 0) {
        container.innerHTML = '<div class="text-muted text-center py-3 fst-italic">No KPIs defined yet. You can add a new KPI definition above.</div>';
        return;
    }

    // Group by category (which we now treat as Position)
    const groups = {};
    defs.forEach(kpi => {
        const cat = kpi.category || 'General';
        if (!groups[cat]) groups[cat] = [];
        groups[cat].push(kpi);
    });

    Object.keys(groups).sort().forEach(cat => {
        let html = `<div class="mb-3"><h6 class="fw-bold text-uppercase small text-primary mb-2"><i class="bi bi-briefcase-fill me-1"></i>${escapeHTML(cat)}</h6>`;

        groups[cat].forEach(kpi => {
            html += `
        <div class="d-flex justify-content-between align-items-center bg-white border rounded p-2 mb-2">
          <div>
            <span class="fw-bold">${escapeHTML(kpi.name)}</span>
            <span class="text-muted small ms-2">${escapeHTML(kpi.description || '')}</span>
            <span class="badge bg-light text-dark border ms-2">Target: ${kpi.target ? formatNumber(kpi.target) : '-'} ${escapeHTML(kpi.unit || '')}</span>
            <span class="badge bg-info-subtle text-info border ms-2">Effective: ${escapeHTML(formatPeriod(kpi.effective_period))}</span>
            ${formatKpiStatusBadge(kpi.approval_status)}
          </div>
          ${isEditor ? `<div class="btn-group btn-group-sm">
            <button class="btn btn-outline-secondary" onclick="window.__app.copyKpiDef('${escapeInlineArg(kpi.id)}')" title="Copy KPI" aria-label="Copy KPI"><i class="bi bi-files"></i></button>
            <button class="btn btn-outline-primary" onclick="window.__app.editKpiDef('${escapeInlineArg(kpi.id)}')" title="Edit KPI" aria-label="Edit KPI"><i class="bi bi-pencil"></i></button>
            <button class="btn btn-outline-danger" onclick="window.__app.removeKpiDef('${escapeInlineArg(kpi.id)}')" title="Delete KPI" aria-label="Delete KPI"><i class="bi bi-trash"></i></button>
          </div>` : ''}
        </div>`;
        });

        html += '</div>';
        container.innerHTML += html;
    });
}

// ---- KPI TARGET ASSIGNMENT FORM (Settings) ----
function renderKpiTargetConfig() {
    const empSelect = document.getElementById('kpi-employee-select');
    if (!empSelect) return;

    empSelect.innerHTML = '<option value="">-- Select Employee --</option>';
    const { currentUser, db } = state;

    const assignableRoles = new Set(['employee', 'manager', 'superadmin', 'director', 'hr']);
    let keys = Object.keys(db).filter(id => assignableRoles.has(String(db[id]?.role || '').toLowerCase()));
    if (currentUser.role === 'manager') {
        const scopedIds = getManagerScopeEmployeeIds();
        keys = keys.filter(id => scopedIds?.has(id));
    }
    keys.sort((a, b) => (db[a].name || '').localeCompare(db[b].name || ''));
    keys.forEach(id => {
        empSelect.innerHTML += `<option value="${escapeHTML(id)}">${escapeHTML(db[id].name)} (${escapeHTML(db[id].position)})</option>`;
    });

    const periodInput = document.getElementById('kpi-target-period');
    if (periodInput && !periodInput.value) {
        periodInput.value = getCurrentPeriodKey();
    }
    const defPeriodInput = document.getElementById('kpi-def-effective-period');
    if (defPeriodInput && !defPeriodInput.value) {
        defPeriodInput.value = getCurrentPeriodKey();
    }

    renderKpiUnitOptions();

    const defSelect = document.getElementById('kpi-def-category');
    if (defSelect) {
        const currentVal = defSelect.value;
        defSelect.innerHTML = '<option value="">-- Apply to Position (Global if blank) --</option>';
        const allPositions = new Set();
        const managerPositions = state.currentUser?.role === 'manager' ? getManagerScopePositionSet() : null;

        if (state.appConfig) Object.keys(state.appConfig).forEach(pos => allPositions.add(pos));
        try {
            const deptMap = JSON.parse(state.appSettings?.dept_positions || '{}');
            Object.values(deptMap).forEach(positions => positions.forEach(pos => allPositions.add(pos)));
        } catch { /* ignore */ }

        [...allPositions]
            .filter(pos => !managerPositions || managerPositions.has(pos))
            .sort()
            .forEach(pos => {
                defSelect.innerHTML += `<option value="${escapeHTML(pos)}">${escapeHTML(pos)}</option>`;
            });

        if (currentVal) defSelect.value = currentVal;
    }
}

export function onKpiEmployeeChange() {
    const empId = document.getElementById('kpi-employee-select')?.value;
    const listDiv = document.getElementById('kpi-target-list');
    const saveBtn = document.getElementById('kpi-target-save-btn');
    if (!listDiv || !saveBtn) return;

    if (!empId) {
        listDiv.innerHTML = '<div class="text-muted small fst-italic">Please select an employee...</div>';
        saveBtn.classList.add('hidden');
        return;
    }

    if (!canEditKpiSettings()) {
        listDiv.innerHTML = '<div class="alert alert-danger py-2 small m-0">Access denied.</div>';
        saveBtn.classList.add('hidden');
        return;
    }

    if (!canManageEmployeeTarget(empId)) {
        listDiv.innerHTML = '<div class="alert alert-warning py-2 small m-0">Manager can only manage KPI targets for team members.</div>';
        saveBtn.classList.add('hidden');
        return;
    }

    const { db, kpiConfig } = state;
    const emp = db[empId];
    if (!emp || !kpiConfig) return;

    const empPos = emp.position || '';
    const period = getSelectedTargetPeriod() || getCurrentPeriodKey();
    const applicableKpis = kpiConfig.filter(kpi => {
        if (!isDefinitionActive(kpi, period)) return false;
        const pos = kpi.category || 'General';
        return pos === 'General' || pos === empPos;
    });

    if (applicableKpis.length === 0) {
        listDiv.innerHTML = '<div class="alert alert-warning py-2 small m-0">No active approved KPIs found for this position and month.</div>';
        saveBtn.classList.add('hidden');
        return;
    }

    let html = '';

    applicableKpis.forEach(kpi => {
        const effectiveTarget = getEmployeeKpiTarget(emp, kpi.id, period);
        const approvedVersion = getLatestTargetVersionForPeriod(emp.id, kpi.id, period);
        const pendingVersion = getLatestTargetVersionForPeriod(emp.id, kpi.id, period, { includePending: true });
        const hasPending = pendingVersion && String(pendingVersion.status || '').toLowerCase() === 'pending';

        const val = approvedVersion && approvedVersion.target_value !== null && approvedVersion.target_value !== undefined
            ? approvedVersion.target_value
            : '';

        const pendingLabel = hasPending
            ? '<div class="text-warning" style="font-size: 10px;">Pending change waiting for HR approval.</div>'
            : '';

        html += `
        <div class="d-flex justify-content-between align-items-center bg-white border rounded px-2 py-1">
            <div class="flex-grow-1">
                <div class="small fw-bold text-truncate" style="max-width: 250px;" title="${escapeHTML(kpi.name)}">${escapeHTML(kpi.name)}</div>
                <div class="text-muted" style="font-size: 10px;">Effective target: ${formatNumber(effectiveTarget)} ${escapeHTML(kpi.unit || '')}</div>
                <div class="text-muted" style="font-size: 10px;">Global Default: ${formatNumber(kpi.target)} ${escapeHTML(kpi.unit || '')}</div>
                ${pendingLabel}
            </div>
            <div class="ms-2 d-flex gap-1 align-items-center" style="width: 140px;">
                <input type="number" class="form-control form-control-sm text-end target-custom-input"
                    data-kpi="${escapeHTML(kpi.id)}" value="${val}" placeholder="${kpi.target}">
                <span class="small text-muted" style="width: 40px;">${escapeHTML(kpi.unit || '')}</span>
            </div>
        </div>`;
    });

    listDiv.innerHTML = html;
    saveBtn.classList.remove('hidden');
}

export async function saveKpiTargets() {
    const empId = document.getElementById('kpi-employee-select')?.value;
    if (!empId) return;
    if (!canEditKpiSettings()) { await notify.error('Access Denied'); return; }
    if (!canManageEmployeeTarget(empId)) { await notify.error('Manager can only update targets for team members.'); return; }

    const period = getSelectedTargetPeriod() || getCurrentPeriodKey();
    if (!period) {
        await notify.warn('Please select an effective month first.');
        return;
    }

    const inputs = document.querySelectorAll('.target-custom-input');
    const items = [];

    for (const inp of inputs) {
        const kpiId = String(inp.dataset.kpi || '').trim();
        if (!kpiId) continue;

        const val = inp.value.trim();
        const parsed = val === '' ? null : Number(val);
        if (val !== '' && Number.isNaN(parsed)) {
            await notify.warn('All target values must be numeric.');
            return;
        }

        const existing = getLatestTargetVersionForPeriod(empId, kpiId, period, { includePending: true });
        const previous = existing?.target_value ?? null;
        const normalizedPrev = previous === null || previous === undefined ? null : Number(previous);
        const normalizedNext = parsed === null ? null : Number(parsed);

        if (normalizedPrev === normalizedNext) continue;

        const def = getDefinitionMetaForPeriod(kpiId, period);
        items.push({
            kpi_id: kpiId,
            target_value: normalizedNext,
            unit: String(def?.unit || ''),
        });
    }

    if (items.length === 0) {
        await notify.info('No target changes detected for this month.');
        return;
    }

    const employee = state.db[empId];
    try {
        const result = await notify.withLoading(async () => {
            return await submitEmployeeKpiTargetVersions({
                employee_id: empId,
                effective_period: period,
                items,
            });
        }, 'Saving KPI Targets', `Updating monthly targets for ${employee?.name || empId}...`);

        await logActivity({
            action: result?.status === 'pending' ? 'kpi.targets.submit_for_approval' : 'kpi.targets.update',
            entityType: 'employee_kpi_target_version',
            entityId: empId,
            details: {
                employee_name: employee?.name || empId,
                period,
                total_changes: items.length,
                status: result?.status || 'approved',
            },
        });

        if (result?.status === 'pending') {
            for (const row of result?.rows || []) {
                await sendApprovalNotification(
                    () => requestKpiTargetNotification(row?.id),
                    'KPI target submission'
                );
            }
        }

        if (result?.status === 'pending') {
            await notify.success('Target changes submitted. Waiting for HR approval.');
        } else {
            await notify.success('Monthly KPI targets saved successfully.');
        }

        onKpiEmployeeChange();
        renderKpiPendingApprovals();
        renderKpiVersionHistory();
    } catch (e) {
        await notify.error('Error saving KPI targets: ' + e.message);
    }
}
// ---- START KPI INPUT (from Assessment Tab) ----
export function startKpiInput() {
    const targetId = document.getElementById('inp-id')?.value?.trim();
    if (!targetId) { notify.error('Error: No Employee ID identified.'); return; }

    const rec = state.db[targetId];
    if (!rec) { notify.error('Employee Record not found in database.'); return; }

    const role = state.currentUser?.role || 'employee';
    if (role === 'employee' && targetId !== state.currentUser?.id) {
        notify.error('Access denied: employee can only submit KPI for own account.');
        return;
    }
    if (role !== 'employee' && !canManageKpiRecordForEmployee(targetId)) {
        notify.error('Access denied: selected employee is outside your KPI input scope.');
        return;
    }

    document.getElementById('step-login').classList.add('hidden');
    document.getElementById('step-kpi-input').classList.remove('hidden');

    const nameLabel = document.getElementById('kpi-input-emp-name');
    if (nameLabel) nameLabel.innerText = rec.name;

    const periodInput = document.getElementById('kpi-period');
    if (periodInput) {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        periodInput.max = `${yyyy}-${mm}`;
        if (!periodInput.value) periodInput.value = `${yyyy}-${mm}`;
    }

    const activePeriod = periodInput?.value || getCurrentPeriodKey();

    const kpiSelect = document.getElementById('kpi-metric-select');
    if (kpiSelect) {
        kpiSelect.innerHTML = '<option value="">-- Select KPI --</option>';
        document.getElementById('kpi-unit-label').innerText = '';
        document.getElementById('kpi-target-label').innerText = 'Target: -';

        const { kpiConfig } = state;
        const empPos = rec.position || '';

        const applicableKpis = (kpiConfig || [])
            .filter(kpi => {
                if (!isDefinitionActive(kpi, activePeriod)) return false;
                const pos = kpi.category || 'General';
                return pos === 'General' || pos === empPos;
            })
            .map(kpi => getDefinitionMetaForPeriod(kpi.id, activePeriod) || kpi);

        applicableKpis.forEach(kpi => {
            const effectiveTarget = getEmployeeKpiTarget(rec, kpi.id, activePeriod);
            kpiSelect.innerHTML += `<option value = "${escapeHTML(kpi.id)}" data-unit="${escapeHTML(kpi.unit || '')}" data-target="${effectiveTarget || ''}" > ${escapeHTML(kpi.name)}</option> `;
        });
    }

    const histBody = document.getElementById('kpi-quick-history');
    if (histBody) {
        const empRecords = (state.kpiRecords || []).filter(r => normalizeEmployeeId(r.employee_id) === normalizeEmployeeId(rec.id)).slice(0, 5);
        histBody.innerHTML = '';
        if (empRecords.length === 0) {
            histBody.innerHTML = '<tr><td colspan="6" class="text-center text-muted fst-italic py-2 small">No recent KPI achievements logged.</td></tr>';
        } else {
            empRecords.forEach(r => {
                const kpiMeta = getDefinitionMetaForPeriod(r.kpi_id, r.period);
                const kpiName = r.kpi_name_snapshot || kpiMeta?.name || '-';
                const t = getKpiRecordTarget(r, rec);
                const ach = t > 0 ? Math.round((r.value / t) * 100) : 0;
                let bg = ach >= 100 ? 'bg-success' : ach >= 75 ? 'bg-primary' : ach >= 50 ? 'bg-warning text-dark' : 'bg-danger';
                histBody.innerHTML += `<tr>
                    <td class="small">${formatPeriod(r.period)}</td>
                    <td class="small text-truncate" style="max-width: 150px;" title="${escapeHTML(kpiName || '')}">${escapeHTML(kpiName || '-')}</td>
                    <td class="text-center small fw-bold">${formatNumber(r.value)}</td>
                    <td class="text-center small">${formatNumber(t)}</td>
                    <td class="text-center"><span class="badge ${bg} px-1" style="font-size: 9px;">${ach}%</span></td>
                </tr> `;
            });
        }
    }
}
// ---- KPI HISTORY TABLE (now in Records tab) ----
export async function renderKpiHistory() {
    const tbody = document.getElementById('kpi-history-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    const { currentUser, db, kpiRecords } = state;

    // Populate employee filter dropdown
    const empFilter = document.getElementById('kpi-records-filter-emp');
    if (empFilter) {
        const selectedEmp = empFilter.value || '';
        empFilter.innerHTML = '<option value="">All Employees</option>';
        const keys = getFilteredEmployeeIds().sort((a, b) => (db[a].name || '').localeCompare(db[b].name || ''));
        keys.forEach(id => {
            empFilter.innerHTML += `<option value = "${escapeHTML(id)}" > ${escapeHTML(db[id].name)}</option> `;
        });
        if (selectedEmp && keys.includes(selectedEmp)) {
            empFilter.value = selectedEmp;
        }
    }

    const scopedIds = new Set(getFilteredEmployeeIds().map(normalizeEmployeeId));
    const scopedRecords = (kpiRecords || []).filter(r => scopedIds.has(normalizeEmployeeId(r.employee_id)));
    let records = [...scopedRecords];

    // Apply employee filter
    const filterEmp = document.getElementById('kpi-records-filter-emp')?.value;
    if (filterEmp) {
        records = records.filter(r => normalizeEmployeeId(r.employee_id) === normalizeEmployeeId(filterEmp));
    }

    // Apply period filter
    const filterPeriod = document.getElementById('kpi-records-filter-period')?.value;
    if (filterPeriod) {
        records = records.filter(r => r.period === filterPeriod);
    }
    const globalPeriod = state.reportFilters?.period || '';
    if (globalPeriod) {
        records = records.filter(r => r.period === globalPeriod);
    }

    // Sort by most recent first
    records.sort((a, b) => (b.submitted_at || '').localeCompare(a.submitted_at || ''));

    setKpiRecordsCount(records.length, scopedRecords.length);

    if (records.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-3">No KPI records found.</td></tr>';
        return;
    }

    records.forEach(record => {
        const recordEmployeeId = normalizeEmployeeId(record.employee_id);
        const emp = db[recordEmployeeId] || db[record.employee_id];
        const kpiDef = getDefinitionMetaForPeriod(record.kpi_id, record.period);
        const unit = record.kpi_unit_snapshot || kpiDef?.unit || '';
        const target = getKpiRecordTarget(record, emp);
        const achievement = target > 0 ? Math.round((record.value / target) * 100) : 0;

        let achBadge = 'bg-secondary';
        if (achievement >= 100) achBadge = 'bg-success';
        else if (achievement >= 75) achBadge = 'bg-primary';
        else if (achievement >= 50) achBadge = 'bg-warning text-dark';
        else achBadge = 'bg-danger';

        const canEditRecord = currentUser.role !== 'employee'
            && (currentUser.role === 'superadmin' || recordEmployeeId !== currentUser.id)
            && canManageKpiRecordForEmployee(recordEmployeeId);

        tbody.innerHTML += `
            <tr>
        <td class="fw-bold">${escapeHTML(emp?.name || recordEmployeeId)}</td>
        <td>${escapeHTML(record.kpi_name_snapshot || kpiDef?.name || 'Unknown KPI')}</td>
        <td class="text-center">${formatPeriod(record.period)}</td>
        <td class="text-center fw-bold">${formatNumber(record.value)} ${escapeHTML(unit)}</td>
        <td class="text-center">${formatNumber(target)} ${escapeHTML(unit)}</td>
        <td class="text-center"><span class="badge ${achBadge}">${achievement}%</span></td>
        <td class="small text-muted">
          <div>${escapeHTML(updaterName(record.updated_by || record.submitted_by))}</div>
          <div>${escapeHTML(formatDateTime(record.updated_at || record.submitted_at))}</div>
        </td>
        <td class="text-end">
          ${canEditRecord ? `
            <div class="btn-group btn-group-sm" role="group">
                <button class="btn btn-outline-primary" onclick="window.__app.editKpiRecord('${escapeInlineArg(record.id)}')" title="Edit KPI Record" aria-label="Edit KPI Record"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-outline-danger" onclick="window.__app.removeKpiRecord('${escapeInlineArg(record.id)}')" title="Delete KPI Record" aria-label="Delete KPI Record"><i class="bi bi-trash"></i></button>
            </div>
          ` : ''}
        </td>
      </tr> `;
    });
}

// ---- SAVE KPI RECORD ----
export async function submitKpiRecord() {
    const empId = document.getElementById('inp-id')?.value?.trim();
    const kpiId = document.getElementById('kpi-metric-select')?.value;
    const period = document.getElementById('kpi-period')?.value;
    const value = parseFloat(document.getElementById('kpi-value')?.value);
    const notes = document.getElementById('kpi-notes')?.value?.trim() || '';

    if (!empId || !kpiId || !period || isNaN(value)) {
        await notify.warn('Please fill in all required fields.');
        return;
    }

    const role = state.currentUser?.role || 'employee';
    if (role === 'employee' && empId !== state.currentUser?.id) {
        await notify.error('Access denied: employee can only submit KPI for own account.');
        return;
    }
    if (role !== 'employee' && !canManageKpiRecordForEmployee(empId)) {
        await notify.error('Access denied: selected employee is outside your KPI input scope.');
        return;
    }

    const record = {
        employee_id: empId,
        kpi_id: kpiId,
        period: period,
        value: value,
        notes: notes,
        submitted_by: state.currentUser.id,
        submitted_at: new Date().toISOString(),
    };

    try {
        await notify.withLoading(async () => {
            await saveKpiRecord(record);
        }, 'Saving KPI Record', 'Submitting KPI achievement...');
        await logActivity({
            action: 'kpi.record.create',
            entityType: 'kpi_record',
            entityId: `${record.employee_id}:${record.kpi_id}:${record.period}`,
            details: {
                employee_id: record.employee_id,
                kpi_id: record.kpi_id,
                period: record.period,
                value: record.value,
            },
        });
        await notify.success('KPI record saved successfully!');

        // Clear form
        document.getElementById('kpi-value').value = '';
        document.getElementById('kpi-notes').value = '';
        document.getElementById('kpi-dividend').value = '';
        document.getElementById('kpi-divisor').value = '';

        await fetchKpiRecords();
        renderKpiHistory();
        startKpiInput(); // Refresh target history
    } catch (err) {
        await notify.error('Error saving KPI record: ' + err.message);
    }
}

// ---- KPI DEFINITION CRUD ----
export async function saveKpiDef() {
    if (!canEditKpiSettings()) { await notify.error('Access Denied'); return; }
    if (!(await requireRecentAuth('saving KPI definition'))) return;

    const name = document.getElementById('kpi-def-name')?.value?.trim();
    const description = document.getElementById('kpi-def-desc')?.value?.trim();
    const category = document.getElementById('kpi-def-category')?.value?.trim();
    const effective_period = document.getElementById('kpi-def-effective-period')?.value?.trim() || getCurrentPeriodKey();
    const request_note = document.getElementById('kpi-def-request-note')?.value?.trim() || '';
    const target = parseFloat(document.getElementById('kpi-def-target')?.value) || 0;
    const unitSelect = document.getElementById('kpi-def-unit');
    const unit = unitSelect?.value?.trim() || '';
    if (unitSelect && unit && !Array.from(unitSelect.options).some(opt => opt.value === unit)) {
        await notify.warn('Please select KPI unit from dropdown.');
        return;
    }

    if (!name) { await notify.warn('Please enter a KPI name.'); return; }

    const editingId = document.getElementById('kpi-def-edit-id')?.value;

    if (state.currentUser?.role === 'manager') {
        const managedPositions = getManagerScopePositionSet();
        const resolvedCategory = category || 'General';
        if (resolvedCategory !== 'General' && !managedPositions?.has(resolvedCategory)) {
            await notify.error('Manager can only edit KPI definitions for team positions.');
            return;
        }
    }

    try {
        const result = await notify.withLoading(async () => {
            return await submitKpiDefinitionVersion({
                id: editingId || undefined,
                name,
                description,
                category: category || 'General',
                target,
                unit,
                effective_period,
                request_note,
            });
        }, 'Saving KPI Definition', 'Updating KPI definition...');

        await logActivity({
            action: result?.status === 'pending' ? 'kpi.definition.submit_for_approval' : (editingId ? 'kpi.definition.update' : 'kpi.definition.create'),
            entityType: 'kpi_definition',
            entityId: result?.definition_id || editingId || name,
            details: {
                name,
                category: category || 'General',
                target,
                unit,
                effective_period,
                version_no: result?.version_no || null,
                status: result?.status || 'approved',
            },
        });

        if (result?.status === 'pending' && result?.version_id) {
            await sendApprovalNotification(
                () => requestKpiDefinitionNotification(result.version_id),
                'KPI definition submission'
            );
        }

        clearKpiDefForm();
        renderKpiManager();

        if (result?.status === 'pending') {
            await notify.success('KPI definition submitted for HR approval.');
        } else {
            await notify.success('KPI definition saved.');
        }
    } catch (err) {
        await notify.error('Error saving KPI: ' + err.message);
    }
}

export function editKpiDef(id) {
    if (!canEditKpiSettings()) return;
    const kpi = state.kpiConfig.find(k => k.id === id);
    if (!kpi) return;

    document.getElementById('kpi-def-name').value = kpi.name;
    document.getElementById('kpi-def-desc').value = kpi.description || '';
    document.getElementById('kpi-def-category').value = kpi.category || 'General';
    document.getElementById('kpi-def-target').value = kpi.target || '';
    renderKpiUnitOptions(kpi.unit || '');
    document.getElementById('kpi-def-effective-period').value = kpi.effective_period || getCurrentPeriodKey();
    document.getElementById('kpi-def-request-note').value = '';
    document.getElementById('kpi-def-edit-id').value = kpi.id;

    document.getElementById('kpi-def-title').innerText = 'Edit KPI Definition';
}

export function copyKpiDef(id) {
    if (!canEditKpiSettings()) return;
    const kpi = state.kpiConfig.find(k => k.id === id);
    if (!kpi) return;

    document.getElementById('kpi-def-name').value = kpi.name + ' (Copy)';
    document.getElementById('kpi-def-desc').value = kpi.description || '';
    document.getElementById('kpi-def-category').value = kpi.category || 'General';
    document.getElementById('kpi-def-target').value = kpi.target || '';
    renderKpiUnitOptions(kpi.unit || '');
    document.getElementById('kpi-def-effective-period').value = kpi.effective_period || getCurrentPeriodKey();
    document.getElementById('kpi-def-request-note').value = '';

    // Explicitly reset the ID so it saves as a NEW definition
    document.getElementById('kpi-def-edit-id').value = '';

    document.getElementById('kpi-def-title').innerText = 'Copying KPI Definition: ' + kpi.name;

    // Scroll to the definition form
    const formEl = document.getElementById('kpi-def-title');
    if (formEl) formEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

export async function removeKpiDef(id) {
    if (!canEditKpiSettings()) { await notify.error('Access Denied'); return; }
    if (!(await requireRecentAuth('deleting KPI definition'))) return;
    const definition = state.kpiConfig.find(k => k.id === id);
    if (state.currentUser?.role === 'manager' && isKpiApprovalRequired()
        && String(definition?.approval_status || 'approved').toLowerCase() === 'approved') {
        await notify.error('Only HR or a Super Admin can delete an approved KPI while HR approval is required.');
        return;
    }
    const definitionName = definition?.name || 'this KPI';
    if (!(await notify.confirm('Its recorded results and targets are deleted with it. This cannot be undone.', { title: `Delete the KPI "${definitionName}"?`, confirmButtonText: 'Delete KPI' }))) return;
    try {
        const kpi = state.kpiConfig.find(k => k.id === id);
        if (state.currentUser?.role === 'manager') {
            const managedPositions = getManagerScopePositionSet();
            const resolvedCategory = kpi?.category || 'General';
            if (resolvedCategory !== 'General' && !managedPositions?.has(resolvedCategory)) {
                await notify.error('Manager can only delete KPI definitions for team positions.');
                return;
            }
        }
        await notify.withLoading(async () => {
            await deleteKpiDefinition(id);
        }, 'Deleting KPI Definition', 'Removing KPI definition...');
        await logActivity({
            action: 'kpi.definition.delete',
            entityType: 'kpi_definition',
            entityId: id,
            details: {
                name: kpi?.name || id,
            },
        });
        renderKpiManager();
    } catch (err) {
        debugError('[kpi] delete failed:', err);
        await notify.error(friendlyMessage(err));
    }
}

export async function removeKpiRecord(id) {
    const record = state.kpiRecords.find(r => r.id === id);
    if (!record) { await notify.error('Record not found.'); return; }
    if (!canManageKpiRecordForEmployee(record.employee_id)) { await notify.error('Access Denied'); return; }
    if (!(await notify.confirm(`The ${record.period ? formatPeriod(record.period) : ''} result for ${state.db[record.employee_id]?.name || record.employee_id} is removed. This cannot be undone.`, { title: 'Delete this KPI result?', confirmButtonText: 'Delete result' }))) return;
    try {
        await notify.withLoading(async () => {
            await deleteKpiRecord(id);
        }, 'Deleting KPI Record', 'Removing KPI record...');
        await logActivity({
            action: 'kpi.record.delete',
            entityType: 'kpi_record',
            entityId: id,
            details: {},
        });
        renderKpiHistory();
    } catch (err) {
        await notify.error('Error: ' + err.message);
    }
}

export async function editKpiRecord(id) {
    if (state.currentUser?.role === 'employee') { await notify.error('Access Denied'); return; }

    const record = state.kpiRecords.find(r => r.id === id);
    if (!record) { await notify.error('Record not found.'); return; }
    if (!canManageKpiRecordForEmployee(record.employee_id)) { await notify.error('Access Denied'); return; }

    const emp = state.db[record.employee_id];
    const kpiDef = getDefinitionMetaForPeriod(record.kpi_id, record.period);
    const kpiName = record.kpi_name_snapshot || kpiDef?.name || 'Unknown KPI';
    const unit = (record.kpi_unit_snapshot || kpiDef?.unit) ? ` ${record.kpi_unit_snapshot || kpiDef?.unit}` : '';

    const newValueRaw = await notify.input({
        title: 'Edit KPI Value',
        text: `Employee: ${emp?.name || record.employee_id}\nKPI: ${kpiName}`,
        input: 'number',
        inputLabel: `Enter new value${unit}:`,
        inputValue: String(record.value ?? ''),
        confirmButtonText: 'Next',
        validate: value => {
            const parsed = parseFloat(value);
            if (value === '' || Number.isNaN(parsed)) return 'Invalid value. Please enter a numeric KPI value.';
            return null;
        },
    });
    if (newValueRaw === null) return;
    const newValue = parseFloat(newValueRaw);
    if (isNaN(newValue)) return;

    const newPeriod = await notify.input({
        title: 'Edit KPI Period',
        input: 'text',
        inputPlaceholder: 'YYYY-MM',
        inputValue: String(record.period || ''),
        confirmButtonText: 'Next',
        validate: value => {
            const periodVal = String(value || '').trim();
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodVal)) return 'Invalid period format. Use YYYY-MM.';
            return null;
        },
    });
    if (newPeriod === null) return;
    const period = newPeriod.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return;

    const newNotes = await notify.input({
        title: 'Edit Notes (optional)',
        input: 'textarea',
        inputValue: String(record.notes || ''),
        confirmButtonText: 'Save',
    });
    if (newNotes === null) return;

    const updated = {
        ...record,
        value: newValue,
        period,
        notes: newNotes.trim(),
        submitted_by: state.currentUser.id,
        submitted_at: new Date().toISOString(),
    };

    try {
        await notify.withLoading(async () => {
            await saveKpiRecord(updated);
        }, 'Updating KPI Record', 'Saving KPI changes...');
        await logActivity({
            action: 'kpi.record.update',
            entityType: 'kpi_record',
            entityId: id,
            details: {
                employee_id: updated.employee_id,
                kpi_id: updated.kpi_id,
                period: updated.period,
                value: updated.value,
            },
        });
        await fetchKpiRecords();
        renderKpiHistory();
        await notify.success('KPI record updated successfully!');
    } catch (err) {
        await notify.error('Error updating KPI record: ' + err.message);
    }
}

export function clearKpiDefForm() {
    document.getElementById('kpi-def-name').value = '';
    document.getElementById('kpi-def-desc').value = '';
    document.getElementById('kpi-def-category').value = '';
    document.getElementById('kpi-def-target').value = '';
    renderKpiUnitOptions('');
    document.getElementById('kpi-def-effective-period').value = getCurrentPeriodKey();
    document.getElementById('kpi-def-request-note').value = '';
    document.getElementById('kpi-def-edit-id').value = '';
    document.getElementById('kpi-def-title').innerText = 'Add New KPI Definition';
}

export function onKpiMetricChange() {
    const sel = document.getElementById('kpi-metric-select');
    const opt = sel.options[sel.selectedIndex];
    const unitLabel = document.getElementById('kpi-unit-label');
    const targetLabel = document.getElementById('kpi-target-label');

    const unit = opt?.dataset?.unit || '';
    if (unitLabel) unitLabel.innerText = unit;
    if (targetLabel) {
        const t = opt?.dataset?.target || '-';
        targetLabel.innerText = `Target: ${t} ${unit} `;
    }

    // Handle percentage inputs
    const divCol = document.getElementById('kpi-pct-dividend-col');
    const diviCol = document.getElementById('kpi-pct-divisor-col');
    const valInput = document.getElementById('kpi-value');

    if (unit === '%') {
        divCol?.classList.remove('d-none');
        diviCol?.classList.remove('d-none');
        if (valInput) valInput.readOnly = true;
    } else {
        divCol?.classList.add('d-none');
        diviCol?.classList.add('d-none');
        if (valInput) valInput.readOnly = false;

        // Reset specific inputs
        if (document.getElementById('kpi-dividend')) document.getElementById('kpi-dividend').value = '';
        if (document.getElementById('kpi-divisor')) document.getElementById('kpi-divisor').value = '';
    }
}

export function calcKpiPercentage() {
    const dividend = parseFloat(document.getElementById('kpi-dividend')?.value);
    const divisor = parseFloat(document.getElementById('kpi-divisor')?.value);
    const valInput = document.getElementById('kpi-value');

    if (valInput && !isNaN(dividend) && !isNaN(divisor) && divisor !== 0) {
        valInput.value = Number(((dividend / divisor) * 100).toFixed(2));
    } else if (valInput) {
        valInput.value = '';
    }
}

// ---- KPI JSON EXPORT / IMPORT ----
export function exportKpiJSON() {
    const sanitizedConfig = state.kpiConfig.map(k => {
        const { id, ...rest } = k;
        return rest; // export without DB IDs
    });
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(sanitizedConfig, null, 2));
    const a = document.createElement('a');
    a.setAttribute('href', dataStr);
    a.setAttribute('download', 'kpi_definitions.json');
    document.body.appendChild(a);
    a.click();
    a.remove();
}

export async function importKpiJSON(input) {
    if (state.currentUser?.role !== 'superadmin') { await notify.error('Access Denied'); return; }
    if (!(await requireRecentAuth('importing KPI definitions'))) return;
    const file = input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async function (e) {
        try {
            const json = JSON.parse(e.target.result);
            if (!Array.isArray(json)) throw new Error("Expected an array of KPI definitions.");
            const errors = [];
            const normalized = [];
            json.forEach((kpi, idx) => {
                const rowNo = idx + 1;
                const name = String(kpi?.name || '').trim();
                if (!name) {
                    errors.push(`Row ${rowNo}: KPI name is required.`);
                    return;
                }
                const targetRaw = kpi?.target ?? 0;
                const targetNum = Number(targetRaw);
                if (Number.isNaN(targetNum)) {
                    errors.push(`Row ${rowNo}: target must be numeric.`);
                    return;
                }
                const { id, ...cleanKpi } = kpi;
                normalized.push({
                    ...cleanKpi,
                    name,
                    target: targetNum,
                    category: String(cleanKpi.category || 'General'),
                    unit: String(cleanKpi.unit || ''),
                });
            });

            if (errors.length > 0) {
                await notify.error(`Import validation failed:\n${errors.slice(0, 5).join('\n')}${errors.length > 5 ? `\n...and ${errors.length - 5} more error(s)` : ''}`);
                return;
            }

            const previewRows = normalized.slice(0, 10).map(kpi => `
                <tr>
                    <td>${escapeHTML(kpi.name)}</td>
                    <td>${escapeHTML(kpi.category || 'General')}</td>
                    <td>${formatNumber(kpi.target)}</td>
                    <td>${escapeHTML(kpi.unit || '-')}</td>
                </tr>
            `).join('');

            const proceed = await notify.confirm('', {
                title: `Import ${normalized.length} KPIs?`,
                confirmButtonText: 'Import',
                html: `
                    <div class="text-start small">
                        <div class="mb-2"><strong>Total KPI rows:</strong> ${normalized.length}</div>
                        <div class="table-responsive" style="max-height:220px;">
                            <table class="table table-sm table-bordered mb-0">
                                <thead><tr><th>Name</th><th>Category</th><th>Target</th><th>Unit</th></tr></thead>
                                <tbody>${previewRows || '<tr><td colspan="4" class="text-center text-muted">No rows</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>
                `,
            });
            if (!proceed) return;

            await notify.withLoading(async () => {
                for (const kpi of normalized) {
                    await saveKpiDefinition(kpi);
                }
            }, 'Importing KPI Definitions', 'Applying validated KPI rows...');

            await logActivity({
                action: 'kpi.definition.import',
                entityType: 'kpi_definition',
                entityId: 'bulk',
                details: {
                    total: normalized.length,
                },
            });

            renderKpiManager();
            await notify.success(`Imported ${normalized.length} KPIs successfully!`);
        } catch (err) {
            await notify.error('Invalid JSON file. Error: ' + err.message);
            debugError(err);
        }
        input.value = '';
    };
    reader.readAsText(file);
}

export async function importKpiCSV(input) {
    if (state.currentUser?.role !== 'superadmin' && state.currentUser?.role !== 'hr') {
        await notify.error('Access Denied');
        return;
    }
    if (!(await requireRecentAuth('importing KPI definitions from CSV'))) return;
    const file = input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async function (e) {
        try {
            const text = String(e.target.result || '');
            const lines = text.split(/\r\n|\n/);
            const headerLine = (lines[0] || '').toLowerCase();
            const startRow = headerLine.includes('kpi_name') || headerLine.includes('name') ? 1 : 0;
            const errors = [];
            const normalized = [];

            for (let i = startRow; i < lines.length; i++) {
                const line = lines[i].trim();
                if (!line) continue;
                const rowNo = i + 1;
                const parts = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(s => s.replace(/^"|"$/g, '').trim());

                const name = parts[0] || '';
                if (!name) {
                    errors.push(`Row ${rowNo}: KPI name is required.`);
                    continue;
                }

                const category = parts[1] || 'General';
                const position = parts[2] || '';
                const target = Number(parts[3] || 0);
                if (Number.isNaN(target)) {
                    errors.push(`Row ${rowNo}: target must be numeric.`);
                    continue;
                }

                const unit = parts[4] || '';
                const period = parts[5] || '';
                const description = parts[6] || '';

                normalized.push({
                    name,
                    category,
                    position,
                    target,
                    unit,
                    effective_period: period,
                    description,
                });
            }

            if (errors.length > 0) {
                await notify.error(`CSV validation failed:\n${errors.slice(0, 5).join('\n')}${errors.length > 5 ? `\n...and ${errors.length - 5} more error(s)` : ''}`);
                input.value = '';
                return;
            }

            if (normalized.length === 0) {
                await notify.warn('No valid KPI rows found in CSV.');
                input.value = '';
                return;
            }

            const previewRows = normalized.slice(0, 10).map(kpi => `
                <tr>
                    <td>${escapeHTML(kpi.name)}</td>
                    <td>${escapeHTML(kpi.category)}</td>
                    <td>${escapeHTML(kpi.position || '-')}</td>
                    <td>${formatNumber(kpi.target)}</td>
                    <td>${escapeHTML(kpi.unit || '-')}</td>
                    <td>${escapeHTML(formatPeriod(kpi.effective_period))}</td>
                </tr>
            `).join('');

            const proceed = await notify.confirm('', {
                title: `Import ${normalized.length} KPIs?`,
                confirmButtonText: 'Import',
                cancelButtonText: 'Cancel',
                html: `
                    <div class="text-start small">
                        <div class="mb-2"><strong>Total KPI rows:</strong> ${normalized.length}</div>
                        <div class="table-responsive" style="max-height:220px;">
                            <table class="table table-sm table-bordered mb-0">
                                <thead><tr><th>Name</th><th>Department</th><th>Position</th><th>Target</th><th>Unit</th><th>Period</th></tr></thead>
                                <tbody>${previewRows || '<tr><td colspan="6" class="text-center text-muted">No rows</td></tr>'}</tbody>
                            </table>
                        </div>
                        <div class="mt-2 text-muted">CSV format: kpi_name, department, position, target, unit, period, description</div>
                    </div>
                `,
            });
            if (!proceed) { input.value = ''; return; }

            await notify.withLoading(async () => {
                for (const kpi of normalized) {
                    await saveKpiDefinition(kpi);
                }
            }, 'Importing KPI Definitions', 'Applying validated CSV rows...');

            await logActivity({
                action: 'kpi.definition.import.csv',
                entityType: 'kpi_definition',
                entityId: 'bulk',
                details: { total: normalized.length },
            });

            renderKpiManager();
            await notify.success(`Imported ${normalized.length} KPI definitions from CSV!`);
        } catch (err) {
            await notify.error('CSV import error: ' + err.message);
            debugError(err);
        }
        input.value = '';
    };
    reader.readAsText(file);
}

export function downloadKpiCsvTemplate() {
    const template = 'kpi_name,department,position,target,unit,period,description\n"Monthly Sales Target","Sales","Sales Executive",100,"%","2026-06","Achieve monthly sales quota"\n"Customer Satisfaction","Support","Support Agent",90,"%","2026-06","Maintain CSAT score"';
    const blob = new Blob([template], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kpi_definitions_template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}