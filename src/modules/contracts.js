// ==================================================
// CONTRACTS — employment contract register (records tab view)
// HR: add / edit / renew / end, missing-contract flags, export
// Manager/Director: read-only team view. Employee: own contracts.
// ==================================================

import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import * as notify from '../lib/notify.js';
import {
    CONTRACT_TYPES,
    addDays,
    todayIso,
    exceedsPkwtLimit,
    fetchContracts,
    fetchExpiringItems,
    triggerExpiryReminders,
    createContract,
    updateContract,
    renewContract,
    endContract,
} from './data/contracts.js';

const CONTAINER_ID = 'records-contracts';
const PKWT_WARNING = 'Total PKWT duration in this contract chain exceeds 5 years (PP 35/2021).';

const view = {
    contracts: [],
    items: [],
    filters: { search: '', type: '', status: 'active', department: '' },
    form: null, // { mode, contract }
};

function role() {
    return String(state.currentUser?.role || '').toLowerCase();
}

function isHr() {
    return role() === 'superadmin' || role() === 'hr';
}

function isTeamViewer() {
    return isHr() || role() === 'manager' || role() === 'director';
}

// HR cannot change their own contract (enforced by RLS too).
function canManage(employeeId) {
    return role() === 'superadmin' || (role() === 'hr' && employeeId !== state.currentUser?.id);
}

function employee(id) {
    return state.db?.[id] || {};
}

function employeeName(id) {
    return employee(id).name || id || '-';
}

function fmtDate(value) {
    if (!value) return '-';
    return new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function contractsOf(employeeId) {
    return view.contracts.filter(c => c.employee_id === employeeId);
}

function overLimit(contract) {
    return exceedsPkwtLimit(contractsOf(contract.employee_id), contract);
}

function statusBadge(status) {
    const cls = { active: 'bg-success', renewed: 'bg-info text-dark', ended: 'bg-secondary' }[status] || 'bg-light text-dark';
    return `<span class="badge ${cls}">${escapeHTML(status)}</span>`;
}

function daysBadge(days) {
    if (days < 0) return `<span class="badge bg-danger">${-days}d overdue</span>`;
    const cls = days <= 30 ? 'bg-warning text-dark' : days <= 60 ? 'bg-info text-dark' : 'bg-secondary';
    return `<span class="badge ${cls}">${days === 0 ? 'Ends today' : `${days}d left`}</span>`;
}

function limitBadge(contract) {
    return isTeamViewer() && overLimit(contract)
        ? `<span class="badge bg-danger ms-1" title="${escapeHTML(PKWT_WARNING)}"><i class="bi bi-exclamation-triangle me-1"></i>PKWT over 5 years</span>`
        : '';
}

function actionButtons(c) {
    const btn = (action, label, cls = 'btn-outline-secondary') =>
        `<button type="button" class="btn btn-sm ${cls}" data-action="${action}" data-id="${escapeHTML(c.id)}">${label}</button>`;
    let html = btn('history', 'History');
    if (canManage(c.employee_id)) {
        html += btn('edit', 'Edit');
        if (c.status === 'active') {
            if (c.contract_type !== 'PKWTT') html += btn('renew', 'Renew', 'btn-outline-primary');
            html += btn('end', 'End', 'btn-outline-danger');
        }
    }
    return `<div class="d-flex gap-1 flex-wrap justify-content-end">${html}</div>`;
}

// --- Sections ---

function summaryHtml() {
    const active = type => view.contracts.filter(c => c.status === 'active' && c.contract_type === type).length;
    const due = max => view.items.filter(i => i.days_remaining >= 0 && i.days_remaining <= max).length;
    const cards = [
        ['Overdue', view.items.filter(i => i.days_remaining < 0).length, 'text-danger'],
        ['Due within 30 days', due(30), 'text-warning'],
        ['Due within 60 days', due(60), 'text-info'],
        ['Active PKWT', active('PKWT'), ''],
        ['Active PKWTT', active('PKWTT'), ''],
    ];
    return `<div class="row g-2 mb-3">${cards.map(([label, value, cls]) => `
        <div class="col-6 col-md">
            <div class="card border-0 shadow-sm h-100"><div class="card-body py-2 px-3">
                <div class="small text-muted">${label}</div>
                <div class="fs-4 fw-bold ${value ? cls : ''}" data-summary="${label}">${value}</div>
            </div></div>
        </div>`).join('')}</div>`;
}

function card(title, icon, body, extra = '') {
    return `<div class="card shadow-sm border-0 mb-3">
        <div class="card-header bg-white d-flex justify-content-between align-items-center flex-wrap gap-2">
            <h6 class="m-0 fw-bold"><i class="bi ${icon} me-1"></i>${title}</h6>${extra}
        </div>${body}
    </div>`;
}

function missingHtml() {
    if (!isHr()) return '';
    const have = new Set(view.contracts.map(c => c.employee_id));
    const missing = Object.keys(state.db || {}).filter(id => !have.has(id))
        .sort((a, b) => employeeName(a).localeCompare(employeeName(b)));
    if (!missing.length) return '';
    return `<div class="alert alert-warning" id="contracts-missing">
        <div class="fw-semibold mb-2"><i class="bi bi-exclamation-triangle me-1"></i>${missing.length} employee(s) without any contract</div>
        <div class="d-flex flex-wrap gap-2">${missing.map(id => canManage(id)
            ? `<button type="button" class="btn btn-sm btn-outline-secondary" data-action="add" data-employee="${escapeHTML(id)}"><i class="bi bi-plus-lg me-1"></i>${escapeHTML(employeeName(id))}</button>`
            : `<span class="badge bg-light text-dark border">${escapeHTML(employeeName(id))}</span>`).join('')}</div>
    </div>`;
}

function expiringHtml() {
    const rows = view.items.map(i => {
        const kind = i.item_type === 'probation' ? 'Probation' : i.contract_type;
        const renew = i.item_type === 'contract' && canManage(i.employee_id)
            ? `<button type="button" class="btn btn-sm btn-outline-primary" data-action="renew" data-id="${escapeHTML(i.item_id)}">Renew</button>` : '';
        return `<li class="list-group-item d-flex justify-content-between align-items-center gap-2 flex-wrap">
            <div>
                <div class="fw-semibold">${escapeHTML(i.employee_name)}</div>
                <div class="small text-muted">${escapeHTML(kind)} · ${escapeHTML(i.department || '-')} · ends ${escapeHTML(fmtDate(i.end_date))}</div>
            </div>
            <div class="d-flex align-items-center gap-2">${daysBadge(i.days_remaining)}${renew}</div>
        </li>`;
    }).join('');
    return card('Expiring soon', 'bi-alarm', rows
        ? `<ul class="list-group list-group-flush" id="contracts-expiring" style="max-height:360px;overflow-y:auto">${rows}</ul>`
        : '<div class="card-body text-muted small" id="contracts-expiring">No contract or probation period ends in the next 90 days.</div>');
}

function filteredContracts() {
    const { search, type, status, department } = view.filters;
    const needle = search.trim().toLowerCase();
    return view.contracts.filter(c => (!type || c.contract_type === type)
        && (!status || c.status === status)
        && (!department || employee(c.employee_id).department === department)
        && (!needle || `${employeeName(c.employee_id)} ${c.employee_id} ${c.contract_number}`.toLowerCase().includes(needle)))
        .sort((a, b) => employeeName(a.employee_id).localeCompare(employeeName(b.employee_id)) || b.start_date.localeCompare(a.start_date));
}

function registerRowsHtml() {
    const rows = filteredContracts();
    if (!rows.length) {
        return `<tr><td colspan="7" class="text-muted small">${view.contracts.length ? 'No contracts match these filters.' : 'No contracts recorded yet.'}</td></tr>`;
    }
    return rows.map(c => `<tr>
        <td><div class="fw-semibold">${escapeHTML(employeeName(c.employee_id))}</div><div class="small text-muted">${escapeHTML(employee(c.employee_id).department || '-')}</div></td>
        <td>${escapeHTML(c.contract_type)}${limitBadge(c)}</td>
        <td class="small">${escapeHTML(c.contract_number)}</td>
        <td class="small text-nowrap">${escapeHTML(fmtDate(c.start_date))}</td>
        <td class="small text-nowrap">${escapeHTML(fmtDate(c.end_date))}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${actionButtons(c)}</td>
    </tr>`).join('');
}

function select(name, label, options) {
    return `<div class="col-4 col-md-2"><select class="form-select form-select-sm" data-filter="${name}" aria-label="${label}">
        <option value="">${label}: all</option>
        ${options.map(o => `<option value="${escapeHTML(o)}" ${view.filters[name] === o ? 'selected' : ''}>${escapeHTML(o)}</option>`).join('')}
    </select></div>`;
}

function registerHtml() {
    const departments = [...new Set(view.contracts.map(c => employee(c.employee_id).department).filter(Boolean))].sort();
    const buttons = `<div class="d-flex gap-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" data-action="export"><i class="bi bi-file-earmark-excel me-1"></i>Export</button>
        ${isHr() ? '<button type="button" class="btn btn-sm btn-primary" data-action="add"><i class="bi bi-plus-lg me-1"></i>Add contract</button>' : ''}
    </div>`;
    return card(isHr() ? 'Contract register' : 'Team contracts', 'bi-file-earmark-text', `
        <div class="card-body">
            <div class="row g-2 mb-2">
                <div class="col-12 col-md-6"><input type="search" class="form-control form-control-sm" data-filter="search" placeholder="Search name or contract number" value="${escapeHTML(view.filters.search)}" aria-label="Search contracts"></div>
                ${select('type', 'Type', CONTRACT_TYPES)}
                ${select('status', 'Status', ['active', 'renewed', 'ended'])}
                ${select('department', 'Dept', departments)}
            </div>
            <div class="table-responsive">
                <table class="table table-sm table-hover align-middle mb-0">
                    <thead><tr><th>Employee</th><th>Type</th><th>Number</th><th>Start</th><th>End</th><th>Status</th><th></th></tr></thead>
                    <tbody id="contracts-register-body">${registerRowsHtml()}</tbody>
                </table>
            </div>
        </div>`, buttons);
}

function historyHtml(employeeId) {
    const rows = contractsOf(employeeId).sort((a, b) => b.start_date.localeCompare(a.start_date));
    return rows.length ? `<ul class="list-group list-group-flush">${rows.map(c => `
        <li class="list-group-item">
            <div class="d-flex justify-content-between gap-2 flex-wrap">
                <div><strong>${escapeHTML(c.contract_type)}</strong> <span class="small">${escapeHTML(c.contract_number)}</span>${limitBadge(c)}</div>
                ${statusBadge(c.status)}
            </div>
            <div class="small text-muted">${escapeHTML(fmtDate(c.start_date))} – ${c.end_date ? escapeHTML(fmtDate(c.end_date)) : 'no end date'}</div>
            ${c.notes ? `<div class="small">${escapeHTML(c.notes)}</div>` : ''}
        </li>`).join('')}</ul>`
        : '<div class="card-body text-muted small">No contract on record yet. Please contact HR.</div>';
}

// --- Forms ---

function field(label, control, width = 'col-12 col-md-4') {
    return `<div class="${width}"><label class="form-label small fw-semibold w-100 mb-0">${label}${control}</label></div>`;
}

function input(name, type, value = '', extra = '') {
    return `<input type="${type}" class="form-control form-control-sm mt-1" name="${name}" value="${escapeHTML(value || '')}" ${extra}>`;
}

function formHtml({ mode, contract, employeeId }) {
    const c = contract || {};
    const title = { add: 'Add contract', edit: 'Edit contract', renew: 'Renew or convert contract', end: 'End contract' }[mode];
    const subject = contract ? `${employeeName(c.employee_id)} · ${c.contract_type} ${c.contract_number}` : '';
    const fields = [];

    if (mode === 'add') {
        const busy = new Set(view.contracts.filter(x => x.status === 'active').map(x => x.employee_id));
        const options = Object.keys(state.db || {}).filter(canManage)
            .sort((a, b) => employeeName(a).localeCompare(employeeName(b)))
            .map(id => `<option value="${escapeHTML(id)}" ${busy.has(id) ? 'disabled' : ''} ${id === employeeId ? 'selected' : ''}>${escapeHTML(employeeName(id))}${busy.has(id) ? ' (has active contract)' : ''}</option>`).join('');
        fields.push(field('Employee', `<select class="form-select form-select-sm mt-1" name="employee_id" required><option value="">Choose…</option>${options}</select>`));
    }

    if (mode === 'end') {
        if (c.contract_type !== 'PKWTT') {
            const today = todayIso();
            const suggested = c.end_date && c.end_date < today ? c.end_date : today;
            fields.push(field('Last day of contract', input('end_date', 'date', suggested < c.start_date ? c.start_date : suggested, 'required')));
        }
    } else {
        let defaults = c;
        if (mode === 'renew') {
            const start = c.end_date ? addDays(c.end_date, 1) : todayIso();
            defaults = { contract_type: c.contract_type, start_date: start };
        }
        const type = defaults.contract_type || 'PKWT';
        fields.push(
            field('Type', `<select class="form-select form-select-sm mt-1" name="contract_type">${CONTRACT_TYPES.map(t => `<option ${t === type ? 'selected' : ''}>${t}</option>`).join('')}</select>`),
            field('Contract number', input('contract_number', 'text', defaults.contract_number, 'required maxlength="100"')),
            field('Start date', input('start_date', 'date', defaults.start_date, 'required')),
            field('End date', input('end_date', 'date', defaults.end_date)),
        );
    }
    fields.push(field('Notes', `<textarea class="form-control form-control-sm mt-1" name="notes" rows="2" maxlength="2000">${escapeHTML(mode === 'renew' ? '' : c.notes || '')}</textarea>`, 'col-12'));

    return card(title, 'bi-pencil-square', `<div class="card-body">
        ${subject ? `<div class="small text-muted mb-2">${escapeHTML(subject)}</div>` : ''}
        <form id="contracts-form" novalidate>
            <div class="row g-2">${fields.join('')}</div>
            <div class="alert alert-danger small py-2 mt-2 mb-0 d-none" id="contracts-limit-warning">${escapeHTML(PKWT_WARNING)} You can still save, but please review with Legal.</div>
            <div class="mt-3 d-flex gap-2 justify-content-end">
                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="close">Cancel</button>
                <button type="submit" class="btn btn-sm ${mode === 'end' ? 'btn-danger' : 'btn-primary'}">${mode === 'end' ? 'End contract' : 'Save'}</button>
            </div>
        </form>
    </div>`);
}

function formValues(form) {
    return Object.fromEntries(new FormData(form));
}

function syncForm() {
    const form = document.getElementById('contracts-form');
    if (!form || !view.form || view.form.mode === 'end') return;
    const endInput = form.elements.end_date;
    endInput.disabled = form.elements.contract_type.value === 'PKWTT';
    if (endInput.disabled) endInput.value = '';

    const { mode, contract } = view.form;
    const values = formValues(form);
    const owner = contract?.employee_id || values.employee_id;
    const draft = { ...values, id: mode === 'edit' ? contract.id : undefined };
    const previousId = mode === 'edit' ? contract.renewed_from_id : mode === 'renew' ? contract.id : null;
    document.getElementById('contracts-limit-warning')
        ?.classList.toggle('d-none', !exceedsPkwtLimit(contractsOf(owner), draft, previousId));
}

function showPanel(html) {
    const slot = document.getElementById('contracts-panel');
    if (!slot) return;
    slot.innerHTML = html;
    if (html) slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function openForm(mode, contract = null, employeeId = '') {
    view.form = { mode, contract };
    showPanel(formHtml({ mode, contract, employeeId }));
    syncForm();
}

function openHistory(employeeId) {
    view.form = null;
    showPanel(card(`Contract history · ${escapeHTML(employeeName(employeeId))}`, 'bi-clock-history',
        historyHtml(employeeId), '<button type="button" class="btn-close" data-action="close" aria-label="Close"></button>'));
}

// --- Main render ---

export async function renderContractsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    bindHandlers(container);
    view.form = null;
    container.innerHTML = '<div class="text-center text-muted py-5"><div class="spinner-border spinner-border-sm me-2"></div>Loading contracts…</div>';
    // Not awaited: the view must not wait for reminders.
    if (isHr() || role() === 'manager') triggerExpiryReminders();
    await refresh(container);
}

async function refresh(container = document.getElementById(CONTAINER_ID)) {
    if (!container) return;
    const own = isTeamViewer() ? {} : { employeeId: state.currentUser?.id };
    try {
        [view.contracts, view.items] = await Promise.all([fetchContracts(own), fetchExpiringItems(own)]);
    } catch {
        container.innerHTML = `<div class="alert alert-danger d-flex justify-content-between align-items-center">
            Contracts could not be loaded.<button type="button" class="btn btn-sm btn-outline-secondary" data-action="retry">Retry</button></div>`;
        return;
    }
    view.form = null;
    container.innerHTML = isTeamViewer()
        ? `${summaryHtml()}<div id="contracts-panel"></div>${missingHtml()}${expiringHtml()}${registerHtml()}`
        : `${view.items.length ? expiringHtml() : ''}${card('My contracts', 'bi-file-earmark-text', historyHtml(state.currentUser?.id))}`;
}

// --- Handlers ---

async function exportRegister() {
    const rows = filteredContracts();
    if (!rows.length) {
        await notify.warn('No contracts to export.');
        return;
    }
    try {
        const { exportToExcel } = await import('../lib/exportUtils.js');
        await exportToExcel(rows.map(c => ({
            employee_id: c.employee_id,
            employee_name: employeeName(c.employee_id),
            department: employee(c.employee_id).department || '',
            contract_type: c.contract_type,
            contract_number: c.contract_number,
            start_date: c.start_date,
            end_date: c.end_date || '',
            status: c.status,
            over_5_year_pkwt: overLimit(c) ? 'Yes' : 'No',
            notes: c.notes || '',
        })), `contracts-${todayIso()}`, { sheetName: 'Contracts' });
    } catch (error) {
        debugError('[contracts] export:', error);
        await notify.error('Export failed. Please try again.');
    }
}

async function submitForm(form) {
    const { mode, contract } = view.form;
    const values = formValues(form);
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
        if (mode === 'add') await createContract(values.employee_id, values);
        else if (mode === 'edit') await updateContract(contract.id, values);
        else if (mode === 'renew') await renewContract(contract, values);
        else await endContract(contract, { endDate: values.end_date, notes: values.notes });
    } catch (error) {
        button.disabled = false;
        debugError('[contracts] save:', error);
        await notify.error(error.userFacing ? error.message : 'Could not save the contract.');
        return;
    }
    await refresh();
    await notify.success(mode === 'end' ? 'Contract ended.' : 'Contract saved.');
}

function bindHandlers(container) {
    if (container.dataset.bound) return;
    container.dataset.bound = '1';

    container.addEventListener('click', async event => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        const { action, id, employee: employeeId } = button.dataset;
        const contract = view.contracts.find(c => c.id === id);
        if (action === 'add') openForm('add', null, employeeId);
        else if (action === 'close') { view.form = null; showPanel(''); }
        else if (action === 'export') await exportRegister();
        else if (action === 'retry') await renderContractsView();
        else if (contract && action === 'history') openHistory(contract.employee_id);
        else if (contract) openForm(action, contract);
    });

    const onFilterOrForm = event => {
        const filter = event.target.dataset.filter;
        if (filter) {
            view.filters[filter] = event.target.value;
            const body = document.getElementById('contracts-register-body');
            if (body) body.innerHTML = registerRowsHtml();
        } else if (event.target.closest('#contracts-form')) {
            syncForm();
        }
    };
    container.addEventListener('input', onFilterOrForm);
    container.addEventListener('change', onFilterOrForm);

    container.addEventListener('submit', async event => {
        if (event.target.id !== 'contracts-form') return;
        event.preventDefault();
        await submitForm(event.target);
    });
}
