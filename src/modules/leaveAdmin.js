// HR: leave types, each person's yearly entitlement, and the team balance report.
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import { openSidePanel } from '../lib/sidePanel.js';
import { validateFields } from '../lib/fieldErrors.js';
import { emptyRow, errorRow, skeletonRows } from '../lib/ui.js';
import { exportToExcel } from '../lib/exportUtils.js';
import * as notify from '../lib/notify.js';
import { fetchAllLeaveTypes, fetchBalances, saveBalance, saveLeaveType } from './data/leave.js';

const view = { year: new Date().getFullYear(), department: '', typeId: '', search: '', types: [] };

const number = value => Number(value) || 0;
const days = value => String(number(value));

/** One row per person and leave type that has a quota or a recorded balance. */
export function balanceRows(people, types, balances) {
    const found = new Map(balances.map(b => [`${b.employee_id}|${b.leave_type_id}`, b]));
    return people.flatMap(person => types.flatMap(type => {
        const balance = found.get(`${person.id}|${type.id}`);
        if (!balance && (type.default_quota_days === null || type.active === false)) return [];
        const entitled = number(balance ? balance.entitled_days : type.default_quota_days);
        const carried = number(balance?.carried_over_days);
        const used = number(balance?.used_days);
        return [{
            employeeId: person.id, name: person.name || person.id, department: person.department || '-',
            typeId: type.id, type: type.name_id, entitled, carried, used,
            noLimit: type.default_quota_days === null && entitled + carried === 0,
            remaining: Math.max(0, entitled + carried - used),
        }];
    }));
}

function people() {
    return Object.entries(state.db || {})
        .map(([id, person]) => ({ id, name: person.name, department: person.department }))
        .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
}

function filteredRows() {
    const search = view.search.trim().toLowerCase();
    return balanceRows(people(), view.types, state.leaveBalances || []).filter(row =>
        (!view.department || row.department === view.department)
        && (!view.typeId || row.typeId === view.typeId)
        && (!search || row.name.toLowerCase().includes(search) || row.employeeId.toLowerCase().includes(search)));
}

// Nobody but a superadmin edits their own balance; the database refuses it too.
const canEdit = employeeId => String(state.currentUser?.role || '').toLowerCase() === 'superadmin'
    || employeeId !== state.currentUser?.id;

export function leaveAdminHtml() {
    const year = new Date().getFullYear();
    const departments = [...new Set(people().map(p => p.department).filter(Boolean))].sort();
    return `
        <div class="card shadow-sm border-0 mt-3" id="leave-balances-card">
            <div class="card-header bg-white border-bottom py-2 d-flex justify-content-between align-items-center flex-wrap gap-2">
                <h6 class="m-0 fw-bold">Team Leave Balances</h6>
                <div class="d-flex gap-2 flex-wrap" data-filters>
                    <select class="form-select form-select-sm w-auto" data-balance-filter="year" aria-label="Year">
                        ${[year - 1, year, year + 1].map(y => `<option value="${y}" ${y === view.year ? 'selected' : ''}>${y}</option>`).join('')}
                    </select>
                    <select class="form-select form-select-sm w-auto" data-balance-filter="department" aria-label="Department">
                        <option value="">All departments</option>
                        ${departments.map(d => `<option value="${escapeHTML(d)}" ${d === view.department ? 'selected' : ''}>${escapeHTML(d)}</option>`).join('')}
                    </select>
                    <select class="form-select form-select-sm w-auto" data-balance-filter="typeId" aria-label="Leave type" id="leave-balance-type"></select>
                    <input type="search" class="form-control form-control-sm w-auto" data-balance-filter="search" aria-label="Search name" placeholder="Search name" value="${escapeHTML(view.search)}">
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-leave-admin="export">Export Excel</button>
                </div>
            </div>
            <div class="card-body p-0 table-responsive" style="max-height:420px;">
                <table class="table table-sm align-middle mb-0">
                    <thead class="table-light sticky-top"><tr><th>Employee</th><th>Department</th><th>Type</th><th class="text-end">Entitled</th><th class="text-end">Carried over</th><th class="text-end">Used</th><th class="text-end">Remaining</th><th class="text-end">Actions</th></tr></thead>
                    <tbody id="leave-balances-body">${skeletonRows(8)}</tbody>
                </table>
            </div>
        </div>
        <div class="card shadow-sm border-0 mt-3" id="leave-types-card">
            <div class="card-header bg-white border-bottom py-2 d-flex justify-content-between align-items-center">
                <h6 class="m-0 fw-bold">Leave Types</h6>
                <button type="button" class="btn btn-sm btn-outline-primary" data-leave-admin="add-type">Add type</button>
            </div>
            <div class="card-body p-0 table-responsive">
                <table class="table table-sm align-middle mb-0">
                    <thead class="table-light"><tr><th>Name</th><th>Days a year</th><th>Pay</th><th>Attachment</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody id="leave-types-body">${skeletonRows(6)}</tbody>
                </table>
            </div>
        </div>`;
}

function renderBalances() {
    const body = document.getElementById('leave-balances-body');
    if (!body) return;
    if (state.leaveLoadErrors?.balancesAll) {
        body.innerHTML = errorRow(8, { text: 'Balances did not load.', attr: 'leave-retry' });
        return;
    }
    const rows = filteredRows();
    body.innerHTML = rows.length ? rows.map(row => `
        <tr>
            <td>${escapeHTML(row.name)}</td>
            <td>${escapeHTML(row.department)}</td>
            <td>${escapeHTML(row.type)}</td>
            <td class="text-end">${row.noLimit ? 'No limit' : days(row.entitled)}</td>
            <td class="text-end">${days(row.carried)}</td>
            <td class="text-end">${days(row.used)}</td>
            <td class="text-end fw-bold">${row.noLimit ? 'No limit' : days(row.remaining)}</td>
            <td class="text-end">${canEdit(row.employeeId) ? `<button type="button" class="btn btn-sm btn-outline-secondary" data-leave-admin="edit-balance" data-employee="${escapeHTML(row.employeeId)}" data-type="${escapeHTML(row.typeId)}">Edit</button>` : ''}</td>
        </tr>`).join('')
        : emptyRow(8, { text: 'No balance matches these filters.' });
}

function renderTypes() {
    const body = document.getElementById('leave-types-body');
    if (!body) return;
    const select = document.getElementById('leave-balance-type');
    if (select) {
        select.innerHTML = `<option value="">All types</option>${view.types.map(t =>
            `<option value="${escapeHTML(t.id)}" ${t.id === view.typeId ? 'selected' : ''}>${escapeHTML(t.name_id)}</option>`).join('')}`;
    }
    body.innerHTML = view.types.length ? view.types.map(type => `
        <tr>
            <td>${escapeHTML(type.name_id)} <span class="text-muted small">${escapeHTML(type.name_en)}</span></td>
            <td>${type.default_quota_days === null ? 'No limit' : escapeHTML(String(type.default_quota_days))}</td>
            <td>${type.is_paid ? 'Paid' : 'Unpaid'}</td>
            <td>${type.requires_attachment ? 'Required' : 'Optional'}</td>
            <td><span class="badge ${type.active ? 'bg-success' : 'bg-secondary'}">${type.active ? 'Active' : 'Off'}</span></td>
            <td class="text-end"><button type="button" class="btn btn-sm btn-outline-secondary" data-leave-admin="edit-type" data-type="${escapeHTML(type.id)}">Edit</button></td>
        </tr>`).join('')
        : emptyRow(6, { text: 'No leave types yet.' });
}

export async function loadLeaveAdmin() {
    [view.types] = await Promise.all([fetchAllLeaveTypes(), fetchBalances({ year: view.year })]);
    renderTypes();
    renderBalances();
}

async function editBalance(employeeId, typeId) {
    const row = balanceRows(people(), view.types, state.leaveBalances || [])
        .find(item => item.employeeId === employeeId && item.typeId === typeId);
    if (!row) return;
    const year = view.year;
    const saved = await openSidePanel({
        title: `${row.type} for ${row.name}, ${year}`,
        html: `
            <label class="form-label" for="bal-entitled">Entitled days</label>
            <input id="bal-entitled" type="number" min="0" max="366" step="0.5" class="form-control mb-3" value="${row.entitled}">
            <label class="form-label" for="bal-carried">Carried over from ${year - 1}</label>
            <input id="bal-carried" type="number" min="0" max="366" step="0.5" class="form-control mb-3" value="${row.carried}">
            <p class="text-muted small mb-0">${days(row.used)} day(s) already used. Used days follow approved requests and cannot be typed in.</p>`,
        onSave: async (body, showError) => {
            const entitledText = body.querySelector('#bal-entitled').value;
            const entitled = Number(entitledText);
            const carried = Number(body.querySelector('#bal-carried').value || 0);
            const halfSteps = value => value >= 0 && value <= 366 && Number.isInteger(value * 2);
            const valid = validateFields(body, [
                ['#bal-entitled', entitledText === '' || !halfSteps(entitled), 'Enter 0 to 366, in half days.'],
                ['#bal-carried', !halfSteps(carried), 'Enter 0 to 366, in half days.'],
            ]);
            if (!valid) return false;
            try {
                await saveBalance({ employeeId, leaveTypeId: typeId, year, entitled, carried });
                return true;
            } catch (error) {
                debugError('[leave] save balance:', error);
                showError('The balance was not saved. You cannot change your own balance.');
                return false;
            }
        },
    });
    if (!saved) return;
    await fetchBalances({ year: view.year });
    renderBalances();
    await notify.success('Balance saved.');
}

async function editType(type) {
    const text = key => escapeHTML(String(type?.[key] ?? ''));
    const check = (id, label, on) => `
        <div class="form-check mb-2"><input class="form-check-input" type="checkbox" id="${id}" ${on ? 'checked' : ''}>
            <label class="form-check-label" for="${id}">${label}</label></div>`;
    const saved = await openSidePanel({
        title: type ? `Edit ${type.name_id}` : 'Add leave type',
        saveLabel: 'Save type',
        html: `
            <label class="form-label" for="type-name-id">Indonesian name</label>
            <input id="type-name-id" class="form-control mb-3" maxlength="80" value="${text('name_id')}" placeholder="Cuti Melahirkan">
            <label class="form-label" for="type-name-en">English name</label>
            <input id="type-name-en" class="form-control mb-3" maxlength="80" value="${text('name_en')}" placeholder="Maternity leave">
            <label class="form-label" for="type-quota">Days a year</label>
            <input id="type-quota" type="number" min="1" max="366" class="form-control" value="${text('default_quota_days')}">
            <div class="form-text mb-3">Leave empty for no limit. Changing this does not change balances already recorded.</div>
            ${check('type-paid', 'Paid leave', type ? type.is_paid : true)}
            ${check('type-attachment', 'An attachment is required', type?.requires_attachment)}
            ${check('type-active', 'Employees can request it', type ? type.active : true)}`,
        onSave: async (body, showError) => {
            const value = id => body.querySelector(id).value.trim();
            const checked = id => body.querySelector(id).checked;
            const quota = value('#type-quota') === '' ? null : Number(value('#type-quota'));
            const valid = validateFields(body, [
                ['#type-name-id', !value('#type-name-id'), 'Enter the Indonesian name.'],
                ['#type-name-en', !value('#type-name-en'), 'Enter the English name.'],
                ['#type-quota', quota !== null && !(Number.isInteger(quota) && quota >= 1 && quota <= 366), 'Enter 1 to 366, or leave it empty.'],
            ]);
            if (!valid) return false;
            try {
                await saveLeaveType({
                    id: type?.id, code: type?.code,
                    nameId: value('#type-name-id'), nameEn: value('#type-name-en'), quota,
                    isPaid: checked('#type-paid'), requiresAttachment: checked('#type-attachment'), active: checked('#type-active'),
                });
                return true;
            } catch (error) {
                debugError('[leave] save type:', error);
                showError(/duplicate|23505/i.test(`${error?.message} ${error?.code}`)
                    ? 'A leave type with this name already exists.'
                    : 'The leave type was not saved. Try again.');
                return false;
            }
        },
    });
    if (!saved) return;
    await loadLeaveAdmin();
    await notify.success('Leave type saved.');
}

async function exportBalances() {
    const rows = filteredRows();
    if (!rows.length) {
        await notify.warn('No balance matches these filters.');
        return;
    }
    try {
        await exportToExcel(rows.map(row => ({
            employee_id: row.employeeId, employee_name: row.name, department: row.department, leave_type: row.type,
            year: view.year, entitled: row.noLimit ? 'No limit' : row.entitled, carried_over: row.carried, used: row.used, remaining: row.noLimit ? 'No limit' : row.remaining,
        })), `leave-balances-${view.year}`, { sheetName: 'Balances' });
    } catch (error) {
        debugError('[leave] export balances:', error);
        await notify.error('The export failed. Try again.');
    }
}

export function bindLeaveAdmin(container) {
    if (container.dataset.adminBound) return;
    container.dataset.adminBound = 'true';
    container.addEventListener('click', async event => {
        const button = event.target.closest('[data-leave-admin]');
        if (!button) return;
        const { leaveAdmin, employee, type } = button.dataset;
        if (leaveAdmin === 'export') await exportBalances();
        else if (leaveAdmin === 'edit-balance') await editBalance(employee, type);
        else if (leaveAdmin === 'add-type') await editType(null);
        else await editType(view.types.find(item => item.id === type));
    });
    const onFilter = async event => {
        const key = event.target.dataset?.balanceFilter;
        if (!key) return;
        view[key] = key === 'year' ? Number(event.target.value) : event.target.value;
        if (key === 'year') await fetchBalances({ year: view.year });
        renderBalances();
    };
    container.addEventListener('input', event => { if (event.target.dataset?.balanceFilter === 'search') onFilter(event); });
    container.addEventListener('change', event => { if (event.target.dataset?.balanceFilter !== 'search') onFilter(event); });
}
