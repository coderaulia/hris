import { formatDate } from '../../lib/format.js';
import { validateFields } from '../../lib/fieldErrors.js';
import { escapeHTML } from '../../lib/utils.js';
import * as notify from '../../lib/notify.js';
import {
    currentEmployeeId,
    isHrUser,
    assignableEmployees,
    fetchOvertime,
    fetchOvertimeWarnings,
    previewOvertimeWarnings,
    fetchPendingOvertimeForApproval,
    submitOvertimeRequest,
    cancelOvertimeRequest,
    decideOvertimeRequest,
    correctOvertimeRequest,
} from '../data/overtime.js';
import { act, card, table, employeeName, hhmm } from './common.js';

let history = [];

const BADGES = {
    pending: 'bg-warning text-dark',
    approved: 'bg-success',
    rejected: 'bg-danger',
    cancelled: 'bg-secondary',
};

const badge = (status) => `<span class="badge text-capitalize ${BADGES[status] || 'bg-light text-dark'}">${escapeHTML(status)}</span>`;
const hours = (minutes) => `${Math.round((minutes / 60) * 100) / 100} h`;
const when = (r) => `<td class="text-nowrap">${escapeHTML(formatDate(r.work_date))}</td>
    <td class="text-nowrap">${escapeHTML(hhmm(r.start_time))}–${escapeHTML(hhmm(r.end_time))}${r.end_time <= r.start_time ? ' <span class="text-muted small">+1</span>' : ''}</td>
    <td class="text-nowrap">${hours(r.planned_minutes)}</td>`;
const reasonCell = (r) => `<td class="small" style="min-width:160px;">${escapeHTML(r.reason)}${r.decision_note ? `<div class="text-muted">Note: ${escapeHTML(r.decision_note)}</div>` : ''}</td>`;
const warningLines = (list) => (list || []).map((w) => `<div class="small text-danger"><i class="bi bi-exclamation-triangle me-1"></i>${escapeHTML(w)}</div>`).join('');

function formHtml() {
    return card('Request Overtime (Lembur)', 'plus-circle', `<div class="card-body">
        <form id="ot-form" novalidate>
            <div class="row g-2">
                <div class="col-12 col-md-3"><label class="form-label small fw-semibold" for="ot-date">Date</label>
                    <input type="date" class="form-control form-control-sm" id="ot-date" required></div>
                <div class="col-6 col-md-2"><label class="form-label small fw-semibold" for="ot-start">Start</label>
                    <input type="time" class="form-control form-control-sm" id="ot-start" required></div>
                <div class="col-6 col-md-2"><label class="form-label small fw-semibold" for="ot-end">End</label>
                    <input type="time" class="form-control form-control-sm" id="ot-end" required></div>
                <div class="col-12 col-md-5"><label class="form-label small fw-semibold" for="ot-reason">Reason</label>
                    <input type="text" class="form-control form-control-sm" id="ot-reason" maxlength="500" required></div>
            </div>
            <div class="form-text">An end time earlier than the start means the next day.</div>
            <div id="ot-warnings" role="status"></div>
            <button type="submit" class="btn btn-sm btn-primary mt-2"><i class="bi bi-send me-1"></i>Submit</button>
        </form>
    </div>`);
}

export async function renderRequests(panel) {
    const me = currentEmployeeId();
    const canDecide = isHrUser() || assignableEmployees().length > 0;
    const [mine, pending, all] = await Promise.all([
        fetchOvertime({ employeeId: me }),
        canDecide ? fetchPendingOvertimeForApproval() : [],
        isHrUser() ? fetchOvertime() : [],
    ]);
    const warnings = await fetchOvertimeWarnings(pending);
    history = all;

    let html = formHtml();
    if (canDecide) {
        html += card('Pending Approvals', 'check2-circle', table(
            ['Employee', 'Date', 'Time', 'Planned', 'Reason', ''],
            pending.map((r) => `<tr><td>${escapeHTML(r.employee_name)}</td>${when(r)}
                <td class="small" style="min-width:160px;">${escapeHTML(r.reason)}${warningLines(warnings.get(r.id))}</td>
                <td class="text-end text-nowrap">
                    <button type="button" class="btn btn-sm btn-outline-primary" data-ot="approve" data-id="${escapeHTML(r.id)}" aria-label="Approve"><i class="bi bi-check-lg"></i></button>
                    <button type="button" class="btn btn-sm btn-outline-danger" data-ot="reject" data-id="${escapeHTML(r.id)}" aria-label="Reject"><i class="bi bi-x-lg"></i></button>
                </td></tr>`),
            'No pending approvals.',
        ), `<span class="badge bg-warning text-dark">${pending.length}</span>`);
    }
    html += card('My Overtime', 'list-check', table(
        ['Date', 'Time', 'Planned', 'Reason', 'Status', ''],
        mine.map((r) => `<tr>${when(r)}${reasonCell(r)}<td>${badge(r.status)}</td>
            <td class="text-end">${r.status === 'pending' ? `<button type="button" class="btn btn-sm btn-outline-danger" data-ot="cancel" data-id="${escapeHTML(r.id)}">Cancel</button>` : ''}</td></tr>`),
        'You have no overtime requests yet.',
    ));
    if (isHrUser()) {
        html += `<div id="ot-correct"></div>` + card('All Overtime', 'table', table(
            ['Employee', 'Date', 'Time', 'Planned', 'Reason', 'Status', 'Decided by', ''],
            history.map((r) => `<tr><td>${escapeHTML(employeeName(r.employee_id))}</td>${when(r)}${reasonCell(r)}
                <td>${badge(r.status)}</td>
                <td class="small">${escapeHTML(r.approver_id ? employeeName(r.approver_id) : '-')}</td>
                <td class="text-end">${r.status !== 'pending' && r.employee_id !== me ? `<button type="button" class="btn btn-sm btn-outline-secondary" data-ot="correct" data-id="${escapeHTML(r.id)}">Correct</button>` : ''}</td></tr>`),
            'No overtime requests.',
        ));
    }
    panel.innerHTML = html;
}

function showCorrection(panel, id) {
    const r = history.find((row) => row.id === id);
    const slot = panel.querySelector('#ot-correct');
    if (!r || !slot) return;
    const option = (v) => `<option value="${v}" ${r.status === v ? 'selected' : ''}>${v}</option>`;
    slot.innerHTML = card(`Correct: ${employeeName(r.employee_id)}, ${formatDate(r.work_date)}`, 'pencil', `<div class="card-body">
        <form id="ot-correct-form" data-id="${escapeHTML(r.id)}" data-date="${escapeHTML(r.work_date)}" novalidate>
            <div class="row g-2">
                <div class="col-12 col-md-3"><label class="form-label small" for="otc-status">Status</label>
                    <select id="otc-status" class="form-select form-select-sm">${['approved', 'rejected', 'cancelled'].map(option).join('')}</select></div>
                <div class="col-6 col-md-2"><label class="form-label small" for="otc-start">Start</label>
                    <input type="time" id="otc-start" class="form-control form-control-sm" value="${escapeHTML(hhmm(r.start_time))}"></div>
                <div class="col-6 col-md-2"><label class="form-label small" for="otc-end">End</label>
                    <input type="time" id="otc-end" class="form-control form-control-sm" value="${escapeHTML(hhmm(r.end_time))}"></div>
                <div class="col-12 col-md-5"><label class="form-label small" for="otc-note">Note</label>
                    <input type="text" id="otc-note" class="form-control form-control-sm" maxlength="500" value="${escapeHTML(r.decision_note || '')}"></div>
            </div>
            <button type="submit" class="btn btn-sm btn-primary mt-2">Save correction</button>
            <button type="button" class="btn btn-sm btn-link mt-2" data-ot="close-correct">Close</button>
        </form>
    </div>`);
    slot.scrollIntoView({ block: 'nearest' });
}

const formValues = (panel) => ({
    workDate: panel.querySelector('#ot-date').value,
    startTime: panel.querySelector('#ot-start').value,
    endTime: panel.querySelector('#ot-end').value,
});

export async function onRequestsClick(button, panel, refresh) {
    const { ot, id } = button.dataset;
    if (ot === 'approve') {
        if (await act(() => decideOvertimeRequest(id, 'approved'), 'Overtime approved.')) await refresh();
    } else if (ot === 'reject') {
        const note = await notify.input({ title: 'Reject overtime', inputPlaceholder: 'Reason (optional)', confirmButtonText: 'Reject' });
        if (note === null) return;
        if (await act(() => decideOvertimeRequest(id, 'rejected', note), 'Overtime rejected.')) await refresh();
    } else if (ot === 'cancel') {
        if (!await notify.confirm('Your approver will no longer see it.', { title: 'Cancel this overtime request?', confirmButtonText: 'Cancel request' })) return;
        if (await act(() => cancelOvertimeRequest(id), 'Request cancelled.')) await refresh();
    } else if (ot === 'correct') {
        showCorrection(panel, id);
    } else if (ot === 'close-correct') {
        panel.querySelector('#ot-correct').innerHTML = '';
    }
}

export async function onRequestsSubmit(form, panel, refresh) {
    if (form.id === 'ot-form') {
        const values = { ...formValues(panel), reason: panel.querySelector('#ot-reason').value };
        const valid = validateFields(form, [
            ['#ot-date', !values.workDate, 'Choose the date you worked.'],
            ['#ot-start', !values.startTime, 'Enter the start time.'],
            ['#ot-end', !values.endTime, 'Enter the end time.'],
            ['#ot-reason', !values.reason.trim(), 'Say what the overtime was for.'],
        ]);
        if (!valid) return;
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        if (await act(() => submitOvertimeRequest(values), 'Overtime request submitted.')) await refresh();
        else submit.disabled = false;
    } else if (form.id === 'ot-correct-form') {
        const value = (sel) => form.querySelector(sel).value;
        const patch = {
            workDate: form.dataset.date,
            status: value('#otc-status'),
            startTime: value('#otc-start'),
            endTime: value('#otc-end'),
            note: value('#otc-note'),
        };
        if (await act(() => correctOvertimeRequest(form.dataset.id, patch), 'Correction saved.')) await refresh();
    }
}

let previewRun = 0;

export async function onRequestsInput(target, panel) {
    if (!['ot-date', 'ot-start', 'ot-end'].includes(target.id)) return;
    const run = ++previewRun;
    let warnings = [];
    try {
        warnings = await previewOvertimeWarnings(formValues(panel));
    } catch {
        // The warning is advisory; submitting still works.
    }
    const slot = panel.querySelector('#ot-warnings');
    if (slot && run === previewRun) slot.innerHTML = warningLines(warnings);
}
