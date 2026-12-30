// ==================================================
// ONBOARDING & OFFBOARDING — checklists (records tab view)
// Everyone: my tasks. Employee/manager: own and team checklists.
// HR: all checklists, start wizard, templates, export.
// ==================================================

import { formatDate } from '../lib/format.js';
import { friendlyMessage } from '../lib/errors.js';
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import * as notify from '../lib/notify.js';
import { exportToExcel } from '../lib/exportUtils.js';
import * as data from './data/lifecycle.js';

const CONTAINER_ID = 'records-lifecycle';
const KIND_LABEL = { onboarding: 'Onboarding', offboarding: 'Offboarding' };
const STATUS_BADGE = {
    active: 'bg-primary',
    completed: 'bg-success',
    cancelled: 'bg-secondary',
};
const PROBATION_LABEL = { pending: 'Pending', pass: 'Passed', extend: 'Extended', fail: 'Not passed' };

const view = {
    screen: 'home',
    processId: null,
    templateId: null,
    statusFilter: 'active',
    kindFilter: '',
    showClosed: false,
};
let board = { processes: [], tasks: [], privateById: {} };
let templates = [];
let probation = null;

// --- Small helpers ---

const esc = value => escapeHTML(String(value ?? ''));
const byId = id => document.getElementById(id);
const personName = id => state.db?.[id]?.name || id || '-';
const tasksOf = processId => board.tasks.filter(t => t.process_id === processId);
const findProcess = id => board.processes.find(p => p.id === id);
const findTask = id => board.tasks.find(t => t.id === id);

const canManage = p => data.isHr() && (p.employee_id !== data.myId() || p.visible_to_employee);
const onBoard = p => data.isHr() || p.employee_id === data.myId()
    || state.db?.[p.employee_id]?.manager_id === data.myId();
const canSeeProbation = p => data.isHr() || state.db?.[p.employee_id]?.manager_id === data.myId();

function options(map, selected) {
    return Object.entries(map)
        .map(([value, label]) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`)
        .join('');
}

function peopleOptions(excludeId) {
    return Object.fromEntries(Object.values(state.db || {})
        .filter(e => e.id && e.id !== excludeId)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map(e => [e.id, `${e.name} (${e.id})`]));
}

function relativeDay(date) {
    const days = data.daysFromToday(date);
    if (days === 0) return 'today';
    return days > 0 ? `in ${days} day${days === 1 ? '' : 's'}` : `${-days} day${days === -1 ? '' : 's'} ago`;
}

function anchorLabel(p) {
    return p.kind === 'onboarding' ? 'Join date' : 'Last working day';
}

function progressBar(stats) {
    return `<div class="progress" style="height:6px" role="progressbar" aria-label="Progress" aria-valuenow="${stats.percent}" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-bar ${stats.percent === 100 ? 'bg-success' : ''}" style="width:${stats.percent}%"></div>
    </div>`;
}

function card(title, icon, body, extra = '') {
    return `<div class="card shadow-sm border-0 mb-3">
        <div class="card-header bg-white border-bottom py-2 d-flex justify-content-between align-items-center flex-wrap gap-2">
            <h6 class="m-0 fw-bold"><i class="bi ${icon} me-1"></i>${title}</h6>${extra}
        </div>
        ${body}
    </div>`;
}

const empty = text => `<div class="card-body text-muted small">${text}</div>`;

function button(action, label, { id = '', style = 'btn-outline-secondary', icon = '' } = {}) {
    return `<button type="button" class="btn btn-sm ${style}" data-action="${action}" data-id="${esc(id)}">${icon ? `<i class="bi ${icon} me-1"></i>` : ''}${label}</button>`;
}

// --- Task row (shared by "My tasks" and process detail) ---

function taskRow(task, process, { showAssignee }) {
    const manages = canManage(process);
    const mine = task.assignee_employee_id === data.myId();
    const canAct = process.status !== 'cancelled' && (manages || mine);
    // The database refuses non-HR skips on one's own checklist.
    const canSkip = manages || process.employee_id !== data.myId();
    const overdue = process.status === 'active' && data.isOverdue(task);
    const statusBadge = {
        todo: overdue ? '<span class="badge bg-danger">Overdue</span>' : '',
        done: '<span class="badge bg-success">Done</span>',
        skipped: '<span class="badge bg-secondary">Skipped</span>',
    }[task.status];

    let actions = '';
    if (canAct) {
        if (task.status === 'todo') {
            actions += button('done', 'Done', { id: task.id, style: 'btn-primary', icon: 'bi-check-lg' });
            if (canSkip) actions += button('skip', 'Skip', { id: task.id });
        } else {
            actions += button('reopen', 'Reopen', { id: task.id });
        }
        actions += button('note', 'Note', { id: task.id, icon: 'bi-chat-left-text' });
        if (manages) actions += button('reassign', 'Reassign', { id: task.id, icon: 'bi-person' });
    }

    return `<li class="list-group-item" data-task="${esc(task.id)}">
        <div class="d-flex justify-content-between align-items-start gap-2 flex-wrap">
            <div class="flex-grow-1" style="min-width:200px">
                <div class="fw-semibold small ${task.status === 'todo' ? '' : 'text-muted'}">${esc(task.title)} ${statusBadge}</div>
                ${task.description ? `<div class="small text-muted">${esc(task.description)}</div>` : ''}
                <div class="small ${overdue ? 'text-danger' : 'text-muted'}">
                    Due ${esc(formatDate(task.due_date))}
                    ${showAssignee ? ` · ${esc(task.assignee_name || 'Unassigned')} (${esc(data.ASSIGNEE_TYPES[task.assignee_type])})` : ''}
                </div>
                ${task.note ? `<div class="small fst-italic text-break"><i class="bi bi-chat-left-text me-1"></i>${esc(task.note)}</div>` : ''}
            </div>
            <div class="d-flex gap-1 flex-wrap">${actions}</div>
        </div>
    </li>`;
}

// --- Home ---

function myTasksHtml() {
    const me = data.myId();
    const mine = board.tasks.filter(t => {
        const p = findProcess(t.process_id);
        return t.assignee_employee_id === me && p && p.status !== 'cancelled'
            && (view.showClosed || t.status === 'todo');
    });
    const groups = new Map();
    mine.forEach(t => {
        if (!groups.has(t.process_id)) groups.set(t.process_id, []);
        groups.get(t.process_id).push(t);
    });

    const body = groups.size === 0
        ? empty('No open tasks for you.')
        : [...groups].map(([processId, tasks]) => {
            const p = findProcess(processId);
            return `<div class="px-3 py-2 bg-light border-top small fw-bold">
                    ${esc(p.employee_id === me ? 'My' : p.employee_name)} ${esc(KIND_LABEL[p.kind].toLowerCase())}
                    <span class="fw-normal text-muted">· ${esc(anchorLabel(p).toLowerCase())} ${esc(formatDate(p.anchor_date))}</span>
                </div>
                <ul class="list-group list-group-flush">${tasks.map(t => taskRow(t, p, { showAssignee: false })).join('')}</ul>`;
        }).join('');

    const toggle = `<div class="form-check form-switch m-0">
        <input class="form-check-input" type="checkbox" id="lc-show-closed"${view.showClosed ? ' checked' : ''}>
        <label class="form-check-label small" for="lc-show-closed">Show completed</label>
    </div>`;
    return card('My Tasks', 'bi-list-check', body, toggle);
}

function filteredProcesses() {
    return board.processes.filter(p => onBoard(p)
        && (!view.statusFilter || p.status === view.statusFilter)
        && (!view.kindFilter || p.kind === view.kindFilter))
        .sort((a, b) => Math.abs(data.daysFromToday(a.anchor_date)) - Math.abs(data.daysFromToday(b.anchor_date)));
}

function processListHtml() {
    const rows = filteredProcesses();
    const filters = `<div class="d-flex gap-2 flex-wrap" data-filters>
        <select class="form-select form-select-sm w-auto" id="lc-filter-status" aria-label="Status">
            ${options({ active: 'Active', completed: 'Completed', cancelled: 'Cancelled', '': 'All statuses' }, view.statusFilter)}
        </select>
        <select class="form-select form-select-sm w-auto" id="lc-filter-kind" aria-label="Type">
            ${options({ '': 'All types', ...KIND_LABEL }, view.kindFilter)}
        </select>
        ${data.isHr() ? button('export', 'Export', { style: 'btn-outline-secondary', icon: 'bi-file-earmark-excel' }) : ''}
    </div>`;

    const body = rows.length === 0
        ? empty('No checklists to show.')
        : `<div class="list-group list-group-flush">${rows.map(p => {
            const stats = data.progress(tasksOf(p.id));
            return `<button type="button" class="list-group-item list-group-item-action" data-action="open" data-id="${esc(p.id)}">
                <div class="d-flex justify-content-between flex-wrap gap-2">
                    <div>
                        <span class="fw-semibold">${esc(p.employee_name)}</span>
                        <span class="badge bg-light text-dark border">${esc(KIND_LABEL[p.kind])}</span>
                        <span class="badge ${STATUS_BADGE[p.status]}">${esc(p.status)}</span>
                        ${p.status === 'active' && stats.overdue ? `<span class="badge bg-danger">${stats.overdue} overdue</span>` : ''}
                    </div>
                    <div class="small text-muted">${esc(anchorLabel(p))} ${esc(formatDate(p.anchor_date))} (${esc(relativeDay(p.anchor_date))})</div>
                </div>
                <div class="d-flex align-items-center gap-2 mt-2">
                    <div class="flex-grow-1">${progressBar(stats)}</div>
                    <span class="small text-muted text-nowrap">${stats.closed}/${stats.total}</span>
                </div>
            </button>`;
        }).join('')}</div>`;
    return card('Checklists', 'bi-people', body, filters);
}

function homeHtml() {
    const actions = `<div class="d-flex gap-2 flex-wrap justify-content-end mb-2">
        ${data.isHr() ? button('start-screen', 'Start checklist', { style: 'btn-primary', icon: 'bi-plus-lg' }) : ''}
        ${data.isHr() ? button('templates-screen', 'Templates', { icon: 'bi-card-checklist' }) : ''}
        ${button('refresh', 'Refresh', { icon: 'bi-arrow-clockwise' })}
    </div>`;
    const showList = data.isHr() || board.processes.some(onBoard);
    return actions + myTasksHtml() + (showList ? processListHtml() : '');
}

// --- Process detail ---

function hrPanelHtml(p) {
    const secret = board.privateById[p.id] || {};
    const body = `<div class="card-body">
        <form id="lc-hr-form" class="row g-2" novalidate>
            ${p.kind === 'offboarding' ? `<div class="col-12 col-md-4">
                <label class="form-label small fw-semibold" for="lc-hr-reason">Reason</label>
                <select class="form-select form-select-sm" id="lc-hr-reason">${options(data.REASONS, secret.reason)}</select>
            </div>` : ''}
            <div class="col-12 col-md">
                <label class="form-label small fw-semibold" for="lc-hr-note">HR-only note</label>
                <textarea class="form-control form-control-sm" id="lc-hr-note" rows="2" maxlength="1000">${esc(secret.hr_note)}</textarea>
            </div>
            <div class="col-12"><button type="submit" class="btn btn-sm btn-outline-primary">Save HR details</button></div>
        </form>
        <hr>
        <div class="d-flex justify-content-between flex-wrap gap-2 align-items-center">
            <div class="form-check form-switch">
                <input class="form-check-input" type="checkbox" id="lc-visible"${p.visible_to_employee ? ' checked' : ''}>
                <label class="form-check-label small" for="lc-visible">Shared with the employee</label>
            </div>
            ${p.status === 'active' ? button('cancel-process', 'Cancel checklist', { id: p.id, style: 'btn-outline-danger' }) : ''}
        </div>
    </div>`;
    return card('HR Only', 'bi-lock', body);
}

function addTaskHtml(p) {
    const body = `<div class="card-body">
        <form id="lc-add-form" class="row g-2" novalidate>
            <div class="col-12 col-md-4"><input class="form-control form-control-sm" id="lc-add-title" placeholder="Task title" aria-label="Task title" maxlength="200"></div>
            <div class="col-6 col-md-2"><select class="form-select form-select-sm" id="lc-add-type" aria-label="Assignee type">${options(data.ASSIGNEE_TYPES, 'hr')}</select></div>
            <div class="col-6 col-md-3"><select class="form-select form-select-sm" id="lc-add-person" aria-label="Assignee">${options(peopleOptions(), data.myId())}</select></div>
            <div class="col-6 col-md-2"><input type="date" class="form-control form-control-sm" id="lc-add-due" aria-label="Due date" value="${data.today()}"></div>
            <div class="col-6 col-md-1"><button type="submit" class="btn btn-sm btn-primary w-100" data-id="${esc(p.id)}">Add</button></div>
        </form>
    </div>`;
    return card('Add Task', 'bi-plus-circle', body);
}

function probationHtml(p) {
    if (p.kind !== 'onboarding' || !canSeeProbation(p)) return '';
    const text = probation
        ? `${PROBATION_LABEL[probation.decision] || probation.decision}${probation.review_period_end ? ` · period ends ${formatDate(probation.review_period_end)}` : ''}`
        : 'No probation review yet';
    return `<div class="small text-muted mt-2"><i class="bi bi-shield-check me-1"></i>Probation: ${esc(text)} (see Probation &amp; PIP)</div>`;
}

function detailHtml() {
    const p = findProcess(view.processId);
    if (!p) return button('home', 'Back', { icon: 'bi-arrow-left' }) + '<p class="text-muted small mt-2">Checklist not found.</p>';
    const tasks = tasksOf(p.id);
    const stats = data.progress(tasks);
    const header = `<div class="card shadow-sm border-0 mb-3"><div class="card-body">
        <h5 class="fw-bold mb-1">${esc(p.employee_name)}</h5>
        <div class="mb-2"><span class="badge bg-light text-dark border">${esc(KIND_LABEL[p.kind])}</span>
            <span class="badge ${STATUS_BADGE[p.status]}">${esc(p.status)}</span></div>
        <div class="small text-muted mb-2">${esc(anchorLabel(p))} ${esc(formatDate(p.anchor_date))} (${esc(relativeDay(p.anchor_date))}) · ${stats.closed}/${stats.total} done${stats.overdue && p.status === 'active' ? ` · <span class="text-danger">${stats.overdue} overdue</span>` : ''}</div>
        ${progressBar(stats)}
        ${probationHtml(p)}
    </div></div>`;
    const reminder = p.kind === 'offboarding' && p.status !== 'cancelled' && data.isHr()
        ? `<div class="alert alert-warning small"><i class="bi bi-exclamation-triangle me-1"></i>This checklist does not disable the account. Remove login access under <strong>Users &amp; Roles</strong> after the last working day.</div>`
        : '';
    const list = tasks.length
        ? `<ul class="list-group list-group-flush">${tasks.map(t => taskRow(t, p, { showAssignee: true })).join('')}</ul>`
        : empty('No tasks visible to you.');

    return `<div class="mb-2">${button('home', 'Back', { icon: 'bi-arrow-left' })}</div>
        ${header}${reminder}
        ${card('Tasks', 'bi-list-check', list, '<span class="small text-muted">Notes are visible to everyone who can see the task.</span>')}
        ${canManage(p) && p.status !== 'cancelled' ? addTaskHtml(p) : ''}
        ${canManage(p) ? hrPanelHtml(p) : ''}`;
}

// --- Start wizard ---

function startHtml() {
    const joiners = data.suggestJoiners(state.db, board.processes);
    const suggestions = joiners.length
        ? `<div class="list-group list-group-flush">${joiners.map(e => `<button type="button" class="list-group-item list-group-item-action small" data-action="pick-joiner" data-id="${esc(e.id)}">
                <span class="fw-semibold">${esc(e.name)}</span> · ${esc(e.department || '-')} · joins/joined ${esc(formatDate(String(e.join_date).slice(0, 10)))}
            </button>`).join('')}</div>`
        : empty('Every recent joiner already has an onboarding checklist.');

    const form = `<div class="card-body">
        <form id="lc-start-form" class="row g-2" novalidate>
            <div class="col-12 col-md-6">
                <label class="form-label small fw-semibold" for="lc-employee">Employee</label>
                <select class="form-select form-select-sm" id="lc-employee">${options({ '': 'Choose…', ...peopleOptions(data.myId()) }, '')}</select>
            </div>
            <div class="col-6 col-md-3">
                <label class="form-label small fw-semibold" for="lc-kind">Type</label>
                <select class="form-select form-select-sm" id="lc-kind">${options(KIND_LABEL, 'onboarding')}</select>
            </div>
            <div class="col-6 col-md-3">
                <label class="form-label small fw-semibold" for="lc-date" id="lc-date-label">Join date</label>
                <input type="date" class="form-control form-control-sm" id="lc-date">
            </div>
            <div class="col-12 col-md-6">
                <label class="form-label small fw-semibold" for="lc-template">Template</label>
                <select class="form-select form-select-sm" id="lc-template"></select>
            </div>
            <div class="col-12 col-md-6 d-none" id="lc-reason-wrap">
                <label class="form-label small fw-semibold" for="lc-reason">Reason (HR only)</label>
                <select class="form-select form-select-sm" id="lc-reason">${options({ '': 'Choose…', ...data.REASONS }, '')}</select>
            </div>
            <div class="col-12">
                <div class="form-check">
                    <input class="form-check-input" type="checkbox" id="lc-share" checked>
                    <label class="form-check-label small" for="lc-share">Share with the employee now</label>
                </div>
            </div>
            <div class="col-12"><button type="submit" class="btn btn-sm btn-primary"><i class="bi bi-play-fill me-1"></i>Start checklist</button></div>
        </form>
    </div>`;

    return `<div class="mb-2">${button('home', 'Back', { icon: 'bi-arrow-left' })}</div>
        ${card('Recent joiners without onboarding', 'bi-person-plus', suggestions)}
        ${card('Start a Checklist', 'bi-play-circle', form)}`;
}

function syncStartForm({ kindChanged = false } = {}) {
    const kind = byId('lc-kind')?.value;
    if (!kind) return;
    const employee = state.db?.[byId('lc-employee').value];
    const usable = templates.filter(t => t.kind === kind && t.active);
    const match = usable.find(t => t.department && t.department === employee?.department)
        || usable.find(t => !t.department) || usable[0];
    byId('lc-template').innerHTML = options(
        Object.fromEntries(usable.map(t => [t.id, t.department ? `${t.name} (${t.department})` : t.name])), match?.id);
    byId('lc-date-label').textContent = kind === 'onboarding' ? 'Join date' : 'Last working day';
    byId('lc-reason-wrap').classList.toggle('d-none', kind !== 'offboarding');
    if (kindChanged) byId('lc-share').checked = kind === 'onboarding';
    byId('lc-date').value = kind === 'onboarding' && employee?.join_date ? String(employee.join_date).slice(0, 10) : '';
}

// --- Template editor ---

function templateTaskForm(templateId, task) {
    const t = task || { title: '', description: '', assignee_type: 'hr', due_offset_days: 0 };
    const current = templates.find(x => x.id === templateId);
    const order = task ? task.sort_order : Math.max(0, ...current.tasks.map(x => x.sort_order)) + 10;
    return `<li class="list-group-item">
        <form class="row g-2 lc-ttask-form" data-template="${esc(templateId)}" data-id="${esc(task?.id || '')}" novalidate>
            <div class="col-3 col-md-1"><input type="number" class="form-control form-control-sm" name="sortOrder" value="${esc(order)}" aria-label="Order" title="Order"></div>
            <div class="col-9 col-md-4"><input class="form-control form-control-sm" name="title" value="${esc(t.title)}" placeholder="New task title" aria-label="Title" maxlength="200"></div>
            <div class="col-6 col-md-2"><select class="form-select form-select-sm" name="assigneeType" aria-label="Assignee">${options(data.ASSIGNEE_TYPES, t.assignee_type)}</select></div>
            <div class="col-6 col-md-2"><input type="number" class="form-control form-control-sm" name="offset" value="${esc(t.due_offset_days)}" aria-label="Due day relative to date" title="Days after the join date / last working day (negative = before)"></div>
            <div class="col-12 col-md-3 d-flex gap-1">
                <button type="submit" class="btn btn-sm ${task ? 'btn-outline-primary' : 'btn-primary'}">${task ? 'Save' : 'Add'}</button>
                ${task ? button('delete-ttask', 'Delete', { id: task.id, style: 'btn-outline-danger' }) : ''}
            </div>
            <div class="col-12"><input class="form-control form-control-sm" name="description" value="${esc(t.description)}" placeholder="Description (optional)" aria-label="Description" maxlength="500"></div>
        </form>
    </li>`;
}

function templateMetaForm(t) {
    return `<form id="lc-template-form" class="row g-2 align-items-end" data-id="${esc(t?.id || '')}" novalidate>
        <div class="col-12 col-md-4"><label class="form-label small fw-semibold">Name</label><input class="form-control form-control-sm" name="name" value="${esc(t?.name)}" maxlength="120"></div>
        ${t ? '' : `<div class="col-6 col-md-2"><label class="form-label small fw-semibold">Type</label><select class="form-select form-select-sm" name="kind">${options(KIND_LABEL, 'onboarding')}</select></div>`}
        <div class="col-6 col-md-3"><label class="form-label small fw-semibold">Department (optional)</label><input class="form-control form-control-sm" name="department" value="${esc(t?.department)}" maxlength="80"></div>
        <div class="col-6 col-md-1"><div class="form-check mb-1"><input class="form-check-input" type="checkbox" name="active" id="lc-tpl-active"${!t || t.active ? ' checked' : ''}><label class="form-check-label small" for="lc-tpl-active">Active</label></div></div>
        <div class="col-6 col-md-2"><button type="submit" class="btn btn-sm btn-primary w-100">${t ? 'Save' : 'Create'}</button></div>
    </form>`;
}

function templatesHtml() {
    const selected = templates.find(t => t.id === view.templateId);
    const list = templates.length
        ? `<div class="list-group list-group-flush">${templates.map(t => `<button type="button" class="list-group-item list-group-item-action small ${t.id === view.templateId ? 'active' : ''}" data-action="edit-template" data-id="${esc(t.id)}">
                ${esc(t.name)} · ${esc(KIND_LABEL[t.kind])}${t.department ? ` · ${esc(t.department)}` : ''} · ${t.tasks.length} tasks${t.active ? '' : ' · inactive'}
            </button>`).join('')}</div>`
        : empty('No templates yet.');
    const editor = selected
        ? card(`Edit: ${esc(selected.name)}`, 'bi-pencil', `<div class="card-body">${templateMetaForm(selected)}
                <div class="small text-muted mt-2">Due day counts from the join date or last working day. Running checklists are not affected by edits.</div></div>
            <ul class="list-group list-group-flush">${selected.tasks.map(t => templateTaskForm(selected.id, t)).join('')}${templateTaskForm(selected.id, null)}</ul>`)
        : card('New Template', 'bi-plus-circle', `<div class="card-body">${templateMetaForm(null)}</div>`);
    return `<div class="mb-2 d-flex gap-2">${button('home', 'Back', { icon: 'bi-arrow-left' })}${selected ? button('new-template', 'New template', { icon: 'bi-plus-lg' }) : ''}</div>
        ${card('Templates', 'bi-card-checklist', list)}${editor}`;
}

// --- Rendering ---

function paint() {
    const container = byId(CONTAINER_ID);
    if (!container) return;
    const screens = { home: homeHtml, detail: detailHtml, start: startHtml, templates: templatesHtml };
    container.innerHTML = screens[view.screen]();
    if (view.screen === 'start') syncStartForm();
}

async function reload() {
    board = await data.loadBoard();
    if (data.isHr()) templates = await data.loadTemplates();
}

export async function renderLifecycleView() {
    const container = byId(CONTAINER_ID);
    if (!container) return;
    Object.assign(view, { screen: 'home', processId: null, templateId: null });
    bindHandlers(container);
    container.innerHTML = '<div class="text-muted small p-3"><span class="spinner-border spinner-border-sm me-2"></span>Loading checklists…</div>';
    try {
        await reload();
        paint();
    } catch (error) {
        debugError('[lifecycle] render:', error);
        container.innerHTML = `<div class="alert alert-danger small">${esc(friendlyMessage(error))}</div>`;
    }
}

// --- Actions ---

// Run a write, then reload and repaint. Errors from the data layer are already user-friendly.
async function run(task, successMessage) {
    try {
        await task();
        await reload();
        paint();
        if (successMessage) await notify.success(successMessage);
    } catch (error) {
        debugError('[lifecycle] action:', error);
        await notify.error(error.message);
    }
}

async function openProcess(id) {
    const p = findProcess(id);
    probation = p?.kind === 'onboarding' && canSeeProbation(p)
        ? await data.loadProbationReview(p.employee_id)
        : null;
    Object.assign(view, { screen: 'detail', processId: id });
    paint();
}

async function exportList() {
    const rows = filteredProcesses().map(p => {
        const stats = data.progress(tasksOf(p.id));
        return {
            employee_id: p.employee_id,
            employee_name: p.employee_name,
            department: state.db?.[p.employee_id]?.department || '',
            type: KIND_LABEL[p.kind],
            status: p.status,
            date: p.anchor_date,
            days_to_date: data.daysFromToday(p.anchor_date),
            progress_percent: stats.percent,
            tasks_closed: stats.closed,
            tasks_total: stats.total,
            tasks_overdue: p.status === 'active' ? stats.overdue : 0,
            started_by: p.started_by ? personName(p.started_by) : '',
        };
    });
    if (!rows.length) {
        await notify.warn('No checklists to export.');
        return;
    }
    try {
        await exportToExcel(rows, `checklists-${data.today()}`, { sheetName: 'Checklists' });
    } catch (error) {
        debugError('[lifecycle] export:', error);
        await notify.error('Export failed. Please try again.');
    }
}

const actions = {
    home: () => { view.screen = 'home'; paint(); },
    refresh: () => run(async () => {}),
    'start-screen': () => { view.screen = 'start'; paint(); },
    'templates-screen': () => { Object.assign(view, { screen: 'templates', templateId: null }); paint(); },
    'new-template': () => { view.templateId = null; paint(); },
    'edit-template': id => { view.templateId = id; paint(); },
    open: openProcess,
    export: exportList,
    'pick-joiner': id => {
        byId('lc-employee').value = id;
        byId('lc-kind').value = 'onboarding';
        syncStartForm({ kindChanged: true });
        byId('lc-start-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    done: id => run(() => data.setTaskStatus(findTask(id), 'done')),
    reopen: id => run(() => data.setTaskStatus(findTask(id), 'todo')),
    skip: async id => {
        const reason = await notify.input({
            title: 'Skip task', input: 'textarea', inputPlaceholder: 'Why is this task not needed?',
            confirmButtonText: 'Skip task',
            validate: value => (String(value || '').trim() ? '' : 'A reason is required.'),
        });
        if (reason !== null) await run(() => data.setTaskStatus(findTask(id), 'skipped', reason));
    },
    note: async id => {
        const note = await notify.input({ title: 'Task note', input: 'textarea', inputValue: findTask(id)?.note || '' });
        if (note !== null) await run(() => data.saveTaskNote(id, note));
    },
    reassign: async id => {
        const person = await notify.input({
            title: 'Reassign task', input: 'select', inputOptions: peopleOptions(),
            inputValue: findTask(id)?.assignee_employee_id || '',
        });
        if (person !== null) await run(() => data.reassignTask(id, person), 'Task reassigned.');
    },
    'cancel-process': async id => {
        if (await notify.confirm('Its tasks can no longer be completed.', { title: 'Cancel this checklist?', confirmButtonText: 'Cancel checklist' })) {
            await run(() => data.cancelProcess(id), 'Checklist cancelled.');
        }
    },
    'delete-ttask': async id => {
        if (await notify.confirm('Checklists already started keep it.', { title: 'Delete this template task?', confirmButtonText: 'Delete task' })) await run(() => data.deleteTemplateTask(id));
    },
};

function bindHandlers(container) {
    if (container.dataset.bound) return;
    container.dataset.bound = 'true';

    container.addEventListener('click', event => {
        const target = event.target.closest('[data-action]');
        if (target) actions[target.dataset.action]?.(target.dataset.id);
    });

    container.addEventListener('change', event => {
        const { id, value, checked } = event.target;
        if (id === 'lc-filter-status') { view.statusFilter = value; paint(); }
        else if (id === 'lc-filter-kind') { view.kindFilter = value; paint(); }
        else if (id === 'lc-show-closed') { view.showClosed = checked; paint(); }
        else if (id === 'lc-kind') syncStartForm({ kindChanged: true });
        else if (id === 'lc-employee') syncStartForm();
        else if (id === 'lc-visible') {
            run(() => data.setVisibility(view.processId, checked), checked ? 'Shared with the employee.' : 'Hidden from the employee.');
        }
    });

    container.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.target;
        if (form.id === 'lc-start-form') {
            let id;
            try {
                id = await data.startProcess({
                    employeeId: byId('lc-employee').value,
                    kind: byId('lc-kind').value,
                    templateId: byId('lc-template').value,
                    anchorDate: byId('lc-date').value,
                    reason: byId('lc-reason').value,
                    visible: byId('lc-share').checked,
                });
                await reload();
                await openProcess(id);
                await notify.success('Checklist started.');
            } catch (error) {
                debugError('[lifecycle] start:', error);
                await notify.error(error.message);
            }
        } else if (form.id === 'lc-hr-form') {
            await run(() => data.saveHrNote(view.processId, byId('lc-hr-reason')?.value, byId('lc-hr-note').value), 'HR details saved.');
        } else if (form.id === 'lc-add-form') {
            await run(() => data.addTask({
                processId: view.processId,
                title: byId('lc-add-title').value,
                assigneeType: byId('lc-add-type').value,
                assigneeId: byId('lc-add-person').value,
                dueDate: byId('lc-add-due').value,
                sortOrder: tasksOf(view.processId).length * 10 + 10,
            }), 'Task added.');
        } else if (form.id === 'lc-template-form') {
            const fields = Object.fromEntries(new FormData(form));
            await run(async () => {
                view.templateId = await data.saveTemplate({ ...fields, id: form.dataset.id, active: fields.active === 'on' });
            }, 'Template saved.');
        } else if (form.classList.contains('lc-ttask-form')) {
            const fields = Object.fromEntries(new FormData(form));
            await run(() => data.saveTemplateTask({ ...fields, id: form.dataset.id, templateId: form.dataset.template }), 'Template task saved.');
        }
    });
}
