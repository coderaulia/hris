// HTML builders for the performance review view. All dynamic text is escaped here.
import { escapeHTML as esc } from '../../lib/utils.js';

const RELATIONSHIPS = { self: 'Self', manager: 'Manager', peer: 'Peer', report: 'Direct report' };
const RATING_LABELS = ['', 'Needs improvement', 'Below expectations', 'Meets expectations', 'Exceeds expectations', 'Outstanding'];
const CYCLE_BADGES = { draft: 'bg-secondary', open: 'bg-primary', closed: 'bg-warning text-dark', released: 'bg-success' };
const TASK_BADGES = { pending: 'bg-warning text-dark', draft: 'bg-info text-dark', submitted: 'bg-success' };

const date = value => (value ? String(value).slice(0, 10) : '-');
const badge = (map, value) => `<span class="badge ${map[value] || 'bg-light text-dark'} text-capitalize">${esc(value || '-')}</span>`;
const empty = (icon, text) => `<div class="text-center text-muted py-4"><i class="bi ${icon} fs-2 d-block mb-2"></i>${esc(text)}</div>`;
const card = (title, body, actions = '') => `
    <div class="card shadow-sm border-0 mb-3">
        <div class="card-header bg-white border-bottom py-2 d-flex flex-wrap gap-2 justify-content-between align-items-center">
            <h6 class="m-0 fw-bold">${title}</h6><div class="d-flex flex-wrap gap-1">${actions}</div>
        </div>
        <div class="card-body">${body}</div>
    </div>`;
const button = (action, label, { id = '', style = 'outline-primary', icon = '' } = {}) =>
    `<button type="button" class="btn btn-sm btn-${style}" data-rv="${action}" data-id="${esc(id)}">${icon ? `<i class="bi ${icon} me-1"></i>` : ''}${esc(label)}</button>`;
const backButton = () => button('back', 'Back', { style: 'outline-secondary', icon: 'bi-arrow-left' });
const row = (main, side) => `
    <div class="list-group-item px-0 d-flex flex-wrap gap-2 justify-content-between align-items-center">
        <div class="me-auto">${main}</div><div class="d-flex flex-wrap gap-1 align-items-center">${side}</div>
    </div>`;
const list = items => `<div class="list-group list-group-flush">${items.join('')}</div>`;

function progressBar(submitted, total) {
    const pct = total ? Math.round((submitted / total) * 100) : 0;
    return `<div class="progress" style="height:8px" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Reviews submitted">
            <div class="progress-bar bg-success" style="width:${pct}%"></div></div>
        <div class="small text-muted">${Number(submitted) || 0} of ${Number(total) || 0} reviews submitted</div>`;
}

export function tabsHtml(tabs, active) {
    return `<ul class="nav nav-pills mb-3 gap-1">${tabs.map(([key, label, count]) => `
        <li class="nav-item"><button type="button" class="nav-link py-1 px-3 ${key === active ? 'active' : ''}" data-rv="tab" data-id="${key}">
            ${label}${count ? ` <span class="badge bg-warning text-dark">${Number(count)}</span>` : ''}</button></li>`).join('')}</ul>`;
}

export function tasksHtml(tasks) {
    if (!tasks.length) return card('My reviews to complete', empty('bi-clipboard-check', 'You have no reviews to complete.'));
    return card('My reviews to complete', list(tasks.map(t => {
        const editable = t.cycle_status === 'open' && t.status !== 'submitted';
        const who = t.relationship === 'self' ? 'Self review' : `${esc(t.subject_name)} <span class="text-muted">(as ${RELATIONSHIPS[t.relationship].toLowerCase()})</span>`;
        return row(`<div class="fw-semibold">${who}</div><div class="small text-muted">${esc(t.cycle_name)} · due ${date(t.due_date)}</div>`,
            `${badge(TASK_BADGES, t.status)}${button('fill', editable ? (t.status === 'draft' ? 'Continue' : 'Start') : 'View', { id: t.assignment_id, style: editable ? 'primary' : 'outline-secondary' })}`);
    })));
}

export function formHtml(task, answers) {
    const editable = task.cycle_status === 'open' && task.status !== 'submitted';
    const byKey = Object.fromEntries(answers.map(a => [a.question_key, a]));
    const anonymous = task.relationship === 'peer' || task.relationship === 'report';
    const questions = (task.questions || []).map((q, i) => {
        const answer = byKey[q.key] || {};
        const name = `rv-q${i}`;
        return `<fieldset class="mb-4" data-question="${esc(q.key)}" ${editable ? '' : 'disabled'}>
            <legend class="fs-6 fw-semibold">${i + 1}. ${esc(q.text)}</legend>
            <div class="btn-group mb-2" role="group">${[1, 2, 3, 4, 5].map(n => `
                <input type="radio" class="btn-check" name="${name}" id="${name}-${n}" value="${n}" ${answer.rating === n ? 'checked' : ''}>
                <label class="btn btn-outline-primary px-3" for="${name}-${n}" title="${RATING_LABELS[n]}">${n}</label>`).join('')}
            </div>
            <textarea class="form-control form-control-sm" rows="2" maxlength="2000" aria-label="Comment on question ${i + 1}" placeholder="Comment (optional)">${esc(answer.comment || '')}</textarea>
        </fieldset>`;
    }).join('');
    const subject = task.relationship === 'self' ? 'Self review' : `Review of ${task.subject_name}`;
    return card(esc(subject), `
        <p class="small text-muted mb-3">${esc(task.cycle_name)} · due ${date(task.due_date)} · 1 = ${RATING_LABELS[1]}, 5 = ${RATING_LABELS[5]}
        ${anonymous ? '<br><i class="bi bi-incognito me-1"></i>Your name is not shown with your ratings or comments. Avoid details that identify you.' : ''}</p>
        <form id="rv-form" novalidate>${questions}</form>
        ${editable ? `<div class="d-flex gap-2">${button('save-draft', 'Save draft', { id: task.assignment_id, style: 'outline-secondary' })}
            ${button('submit', 'Submit', { id: task.assignment_id, style: 'primary', icon: 'bi-send' })}</div>` : ''}`, backButton());
}

export function myResultsHtml(results) {
    const body = results.length
        ? list(results.map(r => row(
            `<div class="fw-semibold">${esc(r.review_cycles?.name)}</div><div class="small text-muted">${date(r.review_cycles?.period_start)} to ${date(r.review_cycles?.period_end)} · released ${date(r.released_at)}</div>`,
            `${r.acknowledged_at ? '<span class="badge bg-success">Acknowledged</span>' : '<span class="badge bg-warning text-dark">New</span>'}${button('results', 'View', { id: r.id })}`)))
        : empty('bi-award', 'No released results yet.');
    return card('My results', body);
}

export function resultsHtml(data, { title, participantId, canFinalise, canAcknowledge }) {
    const groups = Object.keys(RELATIONSHIPS).filter(g => data.groups?.[g]);
    const tile = (label, value) => `<div class="col-6 col-md-3"><div class="border rounded p-2 h-100"><div class="small text-muted">${label}</div><div class="fs-4 fw-bold">${value}</div></div></div>`;
    const kpi = data.kpi_average === null || data.kpi_average === undefined ? '-' : `${Number(data.kpi_average).toFixed(1)}%`;
    const hidden = (data.hidden_groups || []).map(g => (g === 'peer' || g === 'report'
        ? `${RELATIONSHIPS[g]} feedback is hidden until ${data.cycle_status === 'open' ? 'the cycle is closed and ' : ''}at least ${Number(data.min_responses)} responses are submitted.`
        : `${RELATIONSHIPS[g]} review not submitted.`));
    const table = groups.length ? `
        <div class="table-responsive"><table class="table table-sm align-middle">
            <thead class="table-light"><tr><th>Question</th>${groups.map(g => `<th class="text-center">${RELATIONSHIPS[g]}<div class="small fw-normal text-muted">${Number(data.groups[g].count)}</div></th>`).join('')}</tr></thead>
            <tbody>${data.questions.map(q => `<tr><td>${esc(q.text)}</td>${groups.map(g => {
                const avg = data.groups[g].answers?.[q.key]?.average;
                return `<td class="text-center fw-semibold">${avg === undefined || avg === null ? '-' : Number(avg).toFixed(1)}</td>`;
            }).join('')}</tr>`).join('')}</tbody>
        </table></div>` : empty('bi-hourglass', 'No ratings to show yet.');
    const comments = data.questions.map(q => {
        const items = groups.flatMap(g => (data.groups[g].answers?.[q.key]?.comments || []).map(c =>
            `<li class="mb-1"><span class="badge bg-light text-dark border me-1">${RELATIONSHIPS[g]}</span>${esc(c)}</li>`));
        return items.length ? `<div class="mb-2"><div class="small fw-semibold">${esc(q.text)}</div><ul class="list-unstyled small mb-0">${items.join('')}</ul></div>` : '';
    }).join('');
    const final = canFinalise ? `
        <form id="rv-final" class="border-top pt-3 mt-3" novalidate>
            <h6 class="fw-bold">Final review</h6>
            <label class="form-label small fw-semibold" for="rv-final-rating">Final rating</label>
            <select class="form-select form-select-sm mb-2" id="rv-final-rating">
                <option value="">Choose…</option>${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${data.final_rating === n ? 'selected' : ''}>${n} - ${RATING_LABELS[n]}</option>`).join('')}
            </select>
            <label class="form-label small fw-semibold" for="rv-final-summary">Summary (the employee sees this after release)</label>
            <textarea class="form-control form-control-sm mb-2" id="rv-final-summary" rows="4" maxlength="4000">${esc(data.final_summary || '')}</textarea>
            ${button('save-final', 'Save final review', { id: participantId, style: 'primary' })}
        </form>`
        : data.final_summary ? `<div class="border-top pt-3 mt-3"><h6 class="fw-bold">Manager summary</h6><p class="mb-0" style="white-space:pre-line">${esc(data.final_summary)}</p></div>` : '';
    return card(esc(title), `
        <div class="row g-2 mb-3">
            ${tile('Final rating', data.final_rating ? `${Number(data.final_rating)} / 5` : '-')}
            ${tile('Average KPI score in period', kpi)}
        </div>
        ${hidden.length ? `<div class="alert alert-light border small py-2"><i class="bi bi-eye-slash me-1"></i>${hidden.map(esc).join('<br>')}</div>` : ''}
        ${table}
        ${comments ? `<h6 class="fw-bold mt-3">Comments</h6>${comments}` : ''}
        ${final}
        ${canAcknowledge ? `<div class="mt-3">${button('ack', 'Acknowledge', { id: participantId, style: 'success', icon: 'bi-check2' })}</div>` : ''}
        ${data.acknowledged_at ? `<div class="small text-muted mt-3">Acknowledged ${date(data.acknowledged_at)}</div>` : ''}`, backButton());
}

export function teamHtml(cycles, rows) {
    if (!rows.length) return card('My team', empty('bi-people', 'None of your direct reports are in a review cycle.'));
    return cycles.map(cycle => {
        const members = rows.filter(r => r.cycle_id === cycle.id);
        if (!members.length) return '';
        const resultsReady = cycle.status === 'closed' || cycle.status === 'released';
        return card(`${esc(cycle.name)} ${badge(CYCLE_BADGES, cycle.status)}`, list(members.map(m => row(
            `<div class="fw-semibold">${esc(m.employee_name)}</div>
             <div class="small text-muted">Self: ${esc(m.self_status || '-')} · Manager: ${esc(m.manager_status || '-')} · ${Number(m.peer_invited)} peers, ${Number(m.report_invited)} reports invited${m.final_rating ? ` · Final ${Number(m.final_rating)}/5` : ''}</div>`,
            `${cycle.status === 'draft' || cycle.status === 'open' ? button('reviewers', 'Reviewers', { id: m.participant_id }) : ''}
             ${resultsReady ? button('results', cycle.status === 'closed' ? 'Results & final' : 'Results', { id: m.participant_id }) : ''}`))));
    }).join('');
}

export function reviewersHtml(member, cycle, reviewers, candidates, { canAdd, canRemove, isAdmin }) {
    const items = reviewers.map(r => row(
        `<div>${esc(r.reviewer_name)}</div><div class="small text-muted">${RELATIONSHIPS[r.relationship]}</div>`,
        `${cycle.status === 'draft' ? '' : r.status ? badge(TASK_BADGES, r.status) : '<span class="small text-muted">Status hidden</span>'}
         ${canRemove && (r.relationship === 'peer' || r.relationship === 'report') && r.status !== 'submitted'
        ? `<button type="button" class="btn btn-sm btn-outline-danger" data-rv="remove-reviewer" data-id="${esc(r.reviewer_employee_id)}" data-rel="${r.relationship}" aria-label="Remove ${esc(r.reviewer_name)}"><i class="bi bi-x-lg"></i></button>` : ''}`));
    const add = canAdd ? `
        <div class="input-group input-group-sm mt-3">
            <select class="form-select" id="rv-candidate" aria-label="Person to add">
                <option value="">Add a peer or direct report…</option>
                ${candidates.map(c => `<option value="${esc(c.employee_id)}" data-rel="${c.relationship}">${esc(c.name)} · ${RELATIONSHIPS[c.relationship]} · ${esc(c.department)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-primary" data-rv="add-reviewer">Add</button>
        </div>
        <div class="form-text">Peer and direct-report feedback is shown only when at least ${Number(cycle.min_responses)} in that group submit.</div>` : '';
    const note = !isAdmin && cycle.status === 'open' ? '<p class="small text-muted mt-2 mb-0">The cycle is open. Ask HR to change reviewers.</p>' : '';
    return card(`Reviewers for ${esc(member.employee_name)}`, list(items) + add + note, backButton());
}

export function cyclesHtml(cycles, rows) {
    const body = cycles.length ? list(cycles.map(c => {
        const members = rows.filter(r => r.cycle_id === c.id);
        const sum = key => members.reduce((n, r) => n + (Number(r[key]) || 0), 0);
        return `<div class="list-group-item px-0">
            <div class="d-flex flex-wrap gap-2 justify-content-between align-items-center mb-1">
                <div><span class="fw-semibold">${esc(c.name)}</span> ${badge(CYCLE_BADGES, c.status)}
                    <div class="small text-muted">${date(c.period_start)} to ${date(c.period_end)} · due ${date(c.due_date)} · ${members.length} participants</div></div>
                ${button('cycle', 'Manage', { id: c.id })}
            </div>${c.status === 'draft' ? '' : progressBar(sum('submitted'), sum('total'))}</div>`;
    })) : empty('bi-arrow-repeat', 'No review cycles yet. Create the first one.');
    return card('Review cycles', body, button('new-cycle', 'New cycle', { style: 'primary', icon: 'bi-plus-lg' }));
}

export function cycleFormHtml(cycle, defaultQuestions) {
    const field = (id, label, type, value, col, extra = '') => `<div class="${col}">
        <label class="form-label small fw-semibold" for="${id}">${label}</label>
        <input type="${type}" class="form-control form-control-sm" id="${id}" value="${esc(value)}" ${extra} required></div>`;
    const questions = cycle?.questions ? cycle.questions.map(q => q.text) : defaultQuestions;
    return card(cycle ? 'Edit draft cycle' : 'New review cycle', `
        <form id="rv-cycle" novalidate><div class="row g-2">
            ${field('rv-name', 'Name', 'text', cycle?.name || '', 'col-12', 'maxlength="120"')}
            ${field('rv-start', 'Period start', 'date', cycle?.period_start || '', 'col-6 col-md-3')}
            ${field('rv-end', 'Period end', 'date', cycle?.period_end || '', 'col-6 col-md-3')}
            ${field('rv-due', 'Due date', 'date', cycle?.due_date || '', 'col-6 col-md-3')}
            ${field('rv-min', 'Min. anonymous responses', 'number', String(cycle?.min_responses || 3), 'col-6 col-md-3', 'min="2" max="20"')}
            <div class="col-12"><label class="form-label small fw-semibold" for="rv-questions">Questions (one per line, fixed once the cycle opens)</label>
                <textarea class="form-control form-control-sm" id="rv-questions" rows="7">${esc(questions.join('\n'))}</textarea></div>
        </div></form>
        <div class="mt-2">${button('save-cycle', cycle ? 'Save changes' : 'Create draft', { id: cycle?.id || '', style: 'primary' })}</div>`, backButton());
}

function participantPickerHtml(employees, departments) {
    return `<div class="border rounded p-2 mb-3">
        <div class="row g-2 align-items-end">
            <div class="col-12 col-md-4"><label class="form-label small fw-semibold" for="rv-mode">Add participants</label>
                <select class="form-select form-select-sm" id="rv-mode">
                    <option value="all">All employees</option><option value="department">By department</option><option value="individual">Individually</option>
                </select></div>
            <div class="col-12 col-md-4 d-none" id="rv-dept-wrap"><label class="form-label small fw-semibold" for="rv-dept">Department</label>
                <select class="form-select form-select-sm" id="rv-dept">${departments.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('')}</select></div>
            <div class="col-12 col-md-4">${button('add-participants', 'Add', { style: 'primary', icon: 'bi-person-plus' })}</div>
        </div>
        <div class="d-none mt-2 overflow-auto" id="rv-people" style="max-height:220px">${employees.map(e => `
            <label class="form-check small"><input class="form-check-input" type="checkbox" name="rv-person" value="${esc(e.id)}">
            <span class="form-check-label">${esc(e.name)} <span class="text-muted">· ${esc(e.department)}</span></span></label>`).join('') || '<span class="small text-muted">Everyone is already in this cycle.</span>'}</div>
    </div>`;
}

export function cycleDetailHtml(cycle, members, employees, departments, myId) {
    const s = cycle.status;
    const actions = [
        s === 'draft' ? button('edit-cycle', 'Edit', { id: cycle.id, style: 'outline-secondary' }) + button('delete-cycle', 'Delete', { id: cycle.id, style: 'outline-danger' }) + button('open', 'Open cycle', { id: cycle.id, style: 'primary' }) : '',
        s === 'open' ? button('remind', 'Remind', { id: cycle.id, icon: 'bi-bell' }) + button('close', 'Close cycle', { id: cycle.id, style: 'warning' }) : '',
        s === 'closed' ? button('release', 'Release results', { id: cycle.id, style: 'success' }) : '',
        members.length ? button('export', 'Export', { id: cycle.id, style: 'outline-secondary', icon: 'bi-file-earmark-excel' }) : '',
        backButton(),
    ].join('');
    const people = members.length ? list(members.map(m => {
        const own = m.employee_id === myId;
        return row(`<div class="fw-semibold">${esc(m.employee_name)}</div>
            <div class="small text-muted">${esc(m.department)}${m.final_rating ? ` · Final ${Number(m.final_rating)}/5` : ''}${m.acknowledged_at ? ' · Acknowledged' : ''}</div>
            ${s !== 'draft' && !own ? `<div style="min-width:200px">${progressBar(m.submitted, m.total)}</div>` : ''}`,
        own ? '<span class="small text-muted">Your own record</span>' : `
            ${s === 'draft' || s === 'open' ? button('reviewers', 'Reviewers', { id: m.participant_id }) : ''}
            ${s === 'draft' ? button('remove-participant', 'Remove', { id: m.participant_id, style: 'outline-danger' }) : button('results', s === 'closed' ? 'Results & final' : 'Results', { id: m.participant_id })}`);
    })) : empty('bi-people', 'No participants yet.');
    return card(`${esc(cycle.name)} ${badge(CYCLE_BADGES, s)}`, `
        <p class="small text-muted">${date(cycle.period_start)} to ${date(cycle.period_end)} · due ${date(cycle.due_date)} · minimum ${Number(cycle.min_responses)} anonymous responses</p>
        ${s === 'draft' ? participantPickerHtml(employees, departments) : ''}${people}`, actions);
}

export function loadingHtml() {
    return '<div class="text-center text-muted py-5"><div class="spinner-border spinner-border-sm me-2"></div>Loading…</div>';
}

export function errorHtml() {
    return `<div class="alert alert-light border">Reviews could not be loaded. ${button('reload', 'Try again')}</div>`;
}
