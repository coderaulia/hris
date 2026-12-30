// ==================================================
// HOME — the employee's day: clock, leave, requests, documents
// ==================================================

import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import { isModuleEnabled } from '../config/app-modules.js';
import { emptyState, errorState, skeletonBlock } from '../lib/ui.js';
import { formatDate, formatDateTime } from '../lib/format.js';
import { jakartaDate, jakartaInstant } from './data/overtime-payroll.js';
import { fetchMyAttendance } from './data/attendance.js';
import { fetchLeaveTypes, fetchMyBalances } from './data/leave.js';
import { loadApprovals } from './data/approvals.js';
import { fetchMySignatureRequests } from './data/signatures.js';

const CONTAINER_ID = 'records-home';
const LIST_LIMIT = 3;

const days = value => `${Number(value)} ${Number(value) === 1 ? 'day' : 'days'}`;

const card = (id, title, view, linkLabel) => `
    <section class="card shadow-sm border-0 home-card" aria-labelledby="home-${id}-title">
        <div class="card-body">
            <h3 class="home-card-title" id="home-${id}-title">${title}</h3>
            <div id="home-${id}">${skeletonBlock(2)}</div>
        </div>
        <div class="card-footer bg-white">
            <button type="button" class="btn btn-sm ${id === 'clock' ? 'btn-primary' : 'btn-outline-primary'}" data-home-view="${view}">${linkLabel}</button>
        </div>
    </section>`;

const lines = rows => `<ul class="list-unstyled mb-0">${rows.map(([main, side]) =>
    `<li class="d-flex justify-content-between gap-3 py-1"><span>${escapeHTML(main)}</span><span class="text-muted text-nowrap">${escapeHTML(side)}</span></li>`).join('')}</ul>`;

function fill(id, html) {
    const slot = document.getElementById(`home-${id}`);
    if (slot) slot.innerHTML = html;
}

const failed = () => errorState({ text: 'Could not load this.', attr: 'home-retry' });

async function loadClock() {
    await fetchMyAttendance({ from: jakartaInstant(jakartaDate()).toISOString() });
    if (state.myAttendanceFailed) return fill('clock', failed());
    const last = state.myAttendance[0];
    if (!last) return fill('clock', '<p class="home-figure">Not clocked in</p>');
    const label = last.event_type === 'clock_out' ? 'Clocked out' : 'Clocked in';
    return fill('clock', `<p class="home-figure">${label}</p><p class="text-muted mb-0">${escapeHTML(formatDateTime(last.event_time))}</p>`);
}

async function loadLeave() {
    await Promise.all([fetchLeaveTypes(), fetchMyBalances()]);
    if (state.leaveLoadErrors?.types || state.leaveLoadErrors?.balances) return fill('leave', failed());
    const rows = state.leaveTypes.flatMap(type => {
        const balance = state.myLeaveBalances.find(row => row.leave_type_id === type.id);
        if (type.default_quota_days === null && !Number(balance?.total_entitled)) return [];
        return [[type.name_id || type.name_en, days(balance ? balance.remaining_days : type.default_quota_days)]];
    });
    return fill('leave', rows.length ? lines(rows) : emptyState({ icon: 'bi-calendar', text: 'No leave quota set up yet.' }));
}

async function loadRequests() {
    const { mine, failed: broken } = await loadApprovals();
    if (broken) return fill('requests', failed());
    if (!mine.length) return fill('requests', emptyState({ icon: 'bi-check2-circle', text: 'Nothing waiting for a decision.' }));
    const rows = mine.slice(-LIST_LIMIT).reverse().map(item => [item.title, `Sent ${formatDate(item.requestedAt)}`]);
    const more = mine.length > LIST_LIMIT ? `<p class="small text-muted mb-0">and ${mine.length - LIST_LIMIT} more</p>` : '';
    return fill('requests', lines(rows) + more);
}

async function loadDocuments() {
    const requests = await fetchMySignatureRequests();
    if (state.mySignatureRequestsFailed) return fill('documents', failed());
    const waiting = requests.filter(row => String(row.status).toLowerCase() === 'pending');
    if (!waiting.length) return fill('documents', emptyState({ icon: 'bi-pen', text: 'No documents to sign.' }));
    return fill('documents', lines(waiting.slice(0, LIST_LIMIT).map(row =>
        [String(row.document_filename || row.document_type || 'HR document'), formatDate(row.created_at)])));
}

export async function renderHomeView() {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;

    if (!container.dataset.bound) {
        container.dataset.bound = 'true';
        container.addEventListener('click', event => {
            const link = event.target.closest('[data-home-view]');
            if (link) window.__app.switchTab('tab-records', { recordsView: link.dataset.homeView });
            else if (event.target.closest('[data-home-retry]')) renderHomeView();
        });
    }

    const sections = [
        isModuleEnabled('attendance') && ['clock', 'Today', 'records-attendance', 'Clock in or out', loadClock],
        isModuleEnabled('leave') && ['leave', 'Leave left', 'records-leave', 'Request leave', loadLeave],
        isModuleEnabled('approvals') && ['requests', 'Waiting for approval', 'records-approvals', 'See my requests', loadRequests],
        ['documents', 'Documents to sign', 'records-signatures', 'Open my signatures', loadDocuments],
    ].filter(Boolean);

    const name = String(state.currentUser?.name || '').split(' ')[0];
    container.innerHTML = `
        <p class="home-greeting">${escapeHTML(name ? `Hello, ${name}. Today is ${formatDate(new Date())}.` : formatDate(new Date()))}</p>
        <div class="home-grid">${sections.map(([id, title, view, linkLabel]) => card(id, title, view, linkLabel)).join('')}</div>`;

    await Promise.all(sections.map(async ([id, , , , load]) => {
        try {
            await load();
        } catch (error) {
            debugError(`[home] ${id}:`, error);
            fill(id, failed());
        }
    }));
}
