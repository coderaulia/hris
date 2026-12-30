// ==================================================
// PERFORMANCE REVIEWS — 360 feedback cycles (records tab view)
// Everyone: reviews to complete + own released results
// Managers: team progress, reviewers, final rating
// HR/superadmin: cycles, participants, open/close/release, export
// ==================================================

import { state } from '../lib/store.js';
import { debugError } from '../lib/utils.js';
import * as notify from '../lib/notify.js';
import { exportToExcel } from '../lib/exportUtils.js';
import * as data from './data/reviews.js';
import * as html from './reviews/html.js';

const CONTAINER_ID = 'records-reviews';

let view = { tab: 'tasks', panel: null };
let model = { tasks: [], results: [], cycles: [], overview: [] };
let viewUser = null;
let renderToken = 0;
let busy = false;

const myId = () => String(state.currentUser?.id || '');

// Mirrors the database is_hr_user()/is_superadmin(); the database still decides.
function isAdmin() {
    const role = String(state.currentUser?.role || '').toLowerCase();
    const department = String(state.currentUser?.department || '').toLowerCase();
    return role === 'superadmin' || role === 'hr' || department === 'hr' || department.includes('human resource');
}

const cycleById = id => model.cycles.find(c => c.id === id);
const memberById = id => model.overview.find(m => m.participant_id === id);

async function loadModel() {
    const [tasks, results, cycles, overview] = await Promise.all([
        data.fetchMyTasks(), data.fetchMyResults(), data.fetchCycles(), data.fetchOverview(),
    ]);
    model = { tasks, results, cycles, overview };
}

async function panelHtml(panel) {
    if (panel.type === 'form') {
        const task = model.tasks.find(t => t.assignment_id === panel.id);
        return task ? html.formHtml(task, await data.fetchMyAnswers(task.assignment_id)) : null;
    }
    if (panel.type === 'results') {
        const member = memberById(panel.id);
        const own = model.results.find(r => r.id === panel.id);
        const results = await data.fetchResults(panel.id);
        return html.resultsHtml(results, {
            title: own ? `My result · ${results.cycle_name}` : `${member?.employee_name || 'Result'} · ${results.cycle_name}`,
            participantId: panel.id,
            canFinalise: !own && results.cycle_status === 'closed',
            canAcknowledge: Boolean(own) && !results.acknowledged_at,
        });
    }
    if (panel.type === 'reviewers') {
        const member = memberById(panel.id);
        const cycle = cycleById(member?.cycle_id);
        if (!cycle) return null;
        const canAdd = cycle.status === 'draft' || (cycle.status === 'open' && isAdmin());
        const [reviewers, candidates] = await Promise.all([
            data.fetchReviewers(panel.id), canAdd ? data.fetchCandidates(panel.id) : [],
        ]);
        return html.reviewersHtml(member, cycle, reviewers, candidates, { canAdd, canRemove: canAdd, isAdmin: isAdmin() });
    }
    if (panel.type === 'cycle-form') return html.cycleFormHtml(cycleById(panel.id), data.DEFAULT_QUESTIONS);
    if (panel.type === 'cycle') {
        const cycle = cycleById(panel.id);
        if (!cycle) return null;
        const members = model.overview.filter(m => m.cycle_id === cycle.id);
        const taken = new Set(members.map(m => m.employee_id));
        const all = Object.values(state.db || {}).filter(e => e?.id);
        const employees = all.filter(e => !taken.has(e.id)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        const departments = [...new Set(all.map(e => e.department).filter(Boolean))].sort();
        return html.cycleDetailHtml(cycle, members, employees, departments, myId());
    }
    return null;
}

async function paint({ reload = false } = {}) {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    const token = ++renderToken;
    try {
        if (reload) await loadModel();
        const team = model.overview.filter(m => m.is_my_report);
        const open = model.tasks.filter(t => t.cycle_status === 'open' && t.status !== 'submitted').length;
        const tabs = [['tasks', 'My reviews', open], ['results', 'My results', model.results.filter(r => !r.acknowledged_at).length]];
        if (team.length) tabs.push(['team', 'Team']);
        if (isAdmin()) tabs.push(['cycles', 'Cycles']);
        if (!tabs.some(([key]) => key === view.tab)) view = { tab: 'tasks', panel: null };

        let body = view.panel ? await panelHtml(view.panel) : null;
        if (!body) {
            view.panel = null;
            if (view.tab === 'tasks') body = html.tasksHtml(model.tasks);
            else if (view.tab === 'results') body = html.myResultsHtml(model.results);
            else if (view.tab === 'team') body = html.teamHtml(model.cycles, team);
            else body = html.cyclesHtml(model.cycles, model.overview);
        }
        if (token === renderToken) container.innerHTML = html.tabsHtml(tabs, view.tab) + body;
    } catch (error) {
        debugError('[reviews] render:', error);
        if (token === renderToken) container.innerHTML = html.errorHtml();
    }
}

function collectAnswers(container) {
    return [...container.querySelectorAll('#rv-form fieldset')].map(field => {
        const checked = field.querySelector('input[type="radio"]:checked');
        return {
            question_key: field.dataset.question,
            rating: checked ? Number(checked.value) : null,
            comment: field.querySelector('textarea').value,
        };
    });
}

function selectedEmployeeIds(container) {
    const taken = new Set(model.overview.filter(m => m.cycle_id === view.panel.id).map(m => m.employee_id));
    const mode = container.querySelector('#rv-mode').value;
    if (mode === 'individual') return [...container.querySelectorAll('input[name="rv-person"]:checked')].map(el => el.value);
    const department = container.querySelector('#rv-dept').value;
    return Object.values(state.db || {})
        .filter(e => e?.id && !taken.has(e.id) && (mode === 'all' || e.department === department))
        .map(e => e.id);
}

async function exportCycle(cycleId) {
    const cycle = cycleById(cycleId);
    const rows = model.overview.filter(m => m.cycle_id === cycleId).map(m => ({
        employee_id: m.employee_id,
        employee: m.employee_name,
        department: m.department,
        cycle_status: cycle.status,
        reviews_submitted: m.submitted ?? '',
        reviews_total: m.total ?? '',
        final_rating: m.final_rating ?? '',
        final_summary: m.final_summary ?? '',
        released: m.released_at ? String(m.released_at).slice(0, 10) : '',
        acknowledged: m.acknowledged_at ? String(m.acknowledged_at).slice(0, 10) : '',
    }));
    // Spreadsheet apps must not treat typed text as a formula.
    rows.forEach(r => Object.keys(r).forEach(k => {
        if (typeof r[k] === 'string' && /^[=+\-@]/.test(r[k])) r[k] = `'${r[k]}`;
    }));
    await exportToExcel(rows, `review-${cycle.name.replace(/[^\w-]+/g, '-')}`, { sheetName: 'Review' });
}

const CONFIRMATIONS = {
    submit: ['Submit this review?', 'You cannot edit it afterwards.', 'Submit'],
    open: ['Open this cycle?', 'Questions and participants can no longer change, and reviewers are notified.', 'Open cycle'],
    close: ['Close this cycle?', 'Reviewers can no longer submit.', 'Close cycle'],
    release: ['Release results to everyone?', 'Final reviews can no longer be edited.', 'Release'],
    'delete-cycle': ['Delete this draft cycle?', 'Its questions and participants go with it.', 'Delete cycle'],
    'remove-participant': ['Remove this participant?', 'They leave this draft cycle.', 'Remove'],
};

// Returns the success message for actions that change data.
async function runAction(action, id, target, container) {
    switch (action) {
        case 'save-draft':
        case 'submit':
            await data.saveReview(id, collectAnswers(container), action === 'submit');
            if (action === 'submit') view.panel = null;
            return action === 'submit' ? 'Review submitted.' : 'Draft saved.';
        case 'save-final':
            await data.saveFinal(id, container.querySelector('#rv-final-rating').value, container.querySelector('#rv-final-summary').value);
            return 'Final review saved.';
        case 'ack':
            await data.acknowledgeResult(id);
            return 'Result acknowledged.';
        case 'save-cycle': {
            const value = key => container.querySelector(`#rv-${key}`).value;
            const cycleId = await data.saveCycle(id, {
                name: value('name'), periodStart: value('start'), periodEnd: value('end'),
                dueDate: value('due'), minResponses: value('min'), questionText: value('questions'),
            });
            view.panel = { type: 'cycle', id: cycleId };
            return 'Cycle saved.';
        }
        case 'delete-cycle':
            await data.deleteCycle(id);
            view.panel = null;
            return 'Cycle deleted.';
        case 'add-participants': {
            const count = await data.addParticipants(view.panel.id, selectedEmployeeIds(container));
            return `${count} participant(s) added.`;
        }
        case 'remove-participant':
            await data.removeParticipant(id);
            return 'Participant removed.';
        case 'open':
        case 'close':
        case 'release':
            await data.changeCycleStatus(id, action);
            return { open: 'Cycle opened.', close: 'Cycle closed.', release: 'Results released.' }[action];
        case 'remind': {
            const count = await data.sendReminders(id);
            return count ? `Reminded ${count} reviewer(s).` : 'No new reminders: nothing is pending, or everyone was already reminded today.';
        }
        case 'add-reviewer': {
            const option = container.querySelector('#rv-candidate').selectedOptions[0];
            await data.setReviewer(view.panel.id, option?.value, option?.dataset.rel, true);
            return 'Reviewer added.';
        }
        case 'remove-reviewer':
            await data.setReviewer(view.panel.id, id, target.dataset.rel, false);
            return 'Reviewer removed.';
        default:
            return '';
    }
}

async function handleClick(event) {
    const target = event.target.closest('[data-rv]');
    if (!target || busy) return;
    const container = event.currentTarget;
    const { rv: action, id } = target.dataset;

    const PANELS = { fill: 'form', results: 'results', reviewers: 'reviewers', cycle: 'cycle', 'edit-cycle': 'cycle-form', 'new-cycle': 'cycle-form' };
    if (PANELS[action]) {
        view.panel = { type: PANELS[action], id, from: view.panel };
        return paint();
    }
    if (action === 'tab') { view = { tab: id, panel: null }; return paint({ reload: true }); }
    if (action === 'back') { view.panel = view.panel?.from || null; return paint({ reload: true }); }
    if (action === 'reload') return paint({ reload: true });

    busy = true;
    try {
        if (action === 'export') {
            await exportCycle(id);
            return;
        }
        if (CONFIRMATIONS[action]) {
            const [title, message, confirmButtonText] = CONFIRMATIONS[action];
            if (!(await notify.confirm(message, { title, confirmButtonText }))) return;
        }
        target.disabled = true;
        const message = await runAction(action, id, target, container);
        // Saving a draft keeps the form as it is, so nothing typed is lost.
        if (action === 'save-draft') await loadModel();
        else await paint({ reload: true });
        if (message) notify.success(message);
    } catch (error) {
        debugError('[reviews] action:', action, error);
        notify.error(error instanceof data.ReviewError ? error.message : 'Something went wrong. Please try again.');
    } finally {
        busy = false;
        target.disabled = false;
    }
}

function bind(container) {
    if (container.dataset.rvBound) return;
    container.dataset.rvBound = 'true';
    container.addEventListener('click', handleClick);
    container.addEventListener('submit', event => event.preventDefault());
    container.addEventListener('change', event => {
        if (event.target.id !== 'rv-mode') return;
        container.querySelector('#rv-dept-wrap').classList.toggle('d-none', event.target.value !== 'department');
        container.querySelector('#rv-people').classList.toggle('d-none', event.target.value !== 'individual');
    });
}

export async function renderReviewsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    bind(container);
    if (viewUser !== myId()) {
        viewUser = myId();
        view = { tab: 'tasks', panel: null };
        model = { tasks: [], results: [], cycles: [], overview: [] };
    }
    view.panel = null;
    container.innerHTML = html.loadingHtml();
    await paint({ reload: true });
}
