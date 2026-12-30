// ==================================================
// APPROVALS — notification bell + one inbox for pending requests
// ==================================================

import { emptyState, skeletonBlock } from '../lib/ui.js';
import { state } from '../lib/store.js';
import { escapeHTML, debugError } from '../lib/utils.js';
import * as notify from '../lib/notify.js';
import {
    canApproveAnything,
    loadApprovals,
    fetchNotifications,
    fetchUnreadCount,
    markNotificationRead,
    markAllNotificationsRead,
} from './data/approvals.js';

const CONTAINER_ID = 'records-approvals';
const BELL_SLOT_ID = 'notification-bell-slot';
const POLL_MS = 60_000;
const LIST_LIMIT = 15;

let view = { pending: [], mine: [], notifications: [], filter: 'all', failed: false };
let pollTimer = null;
let bellBound = false;
let busy = false;

function timeAgo(value) {
    const ms = Date.now() - new Date(value).getTime();
    if (!Number.isFinite(ms)) return '';
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
}

function notificationRows(items) {
    if (!items.length) {
        return '<div class="text-center text-muted small py-3"><i class="bi bi-bell-slash d-block fs-4 mb-1"></i>No notifications yet.</div>';
    }
    return items.map(n => `
        <button type="button" class="list-group-item list-group-item-action ${n.read_at ? '' : 'list-group-item-primary'}"
            data-notification-id="${escapeHTML(n.id)}">
            <span class="d-block fw-semibold small">${n.read_at ? '' : '<span class="visually-hidden">Unread: </span>'}${escapeHTML(n.title)}</span>
            <span class="d-block small">${escapeHTML(n.body)}</span>
            <span class="d-block small text-muted">${escapeHTML(timeAgo(n.created_at))}</span>
        </button>`).join('');
}

// link_view is 'records-x' or a full sidebar id. Items the user cannot see are not rendered,
// so a missing element means "not available".
async function openNotification(id, items) {
    const item = items.find(n => String(n.id) === id);
    if (!item) return;
    if (!item.read_at) {
        try {
            await markNotificationRead(item.id);
            item.read_at = new Date().toISOString();
        } catch (error) {
            debugError('[approvals] mark read failed:', error);
        }
    }
    const link = String(item.link_view || '');
    const navId = link.startsWith('nav-') ? link : `nav-${link}`;
    closeBell();
    if (link && document.getElementById(navId)) {
        await window.__app?.handleSidebarItemClick(navId);
    }
    await refreshBell();
}

async function markAll() {
    try {
        await markAllNotificationsRead();
    } catch (error) {
        debugError('[approvals] mark all read failed:', error);
        await notify.error('Could not mark notifications as read.');
    }
    await refreshBell();
    if (document.getElementById('approvals-notifications')) await renderApprovalsView();
}

// --- Bell ---

let bellItems = [];

function closeBell() {
    document.getElementById('approvals-bell-panel')?.classList.add('d-none');
    document.getElementById('approvals-bell-toggle')?.setAttribute('aria-expanded', 'false');
}

function renderBellPanel() {
    const list = document.getElementById('approvals-bell-list');
    if (list) list.innerHTML = notificationRows(bellItems);
}

async function refreshBell() {
    if (!state.currentUser) {
        stopPolling();
        return;
    }
    try {
        const [items, unread] = await Promise.all([fetchNotifications(LIST_LIMIT), fetchUnreadCount()]);
        bellItems = items;
        const badge = document.getElementById('approvals-bell-count');
        if (badge) {
            badge.textContent = unread > 99 ? '99+' : String(unread);
            badge.classList.toggle('d-none', unread === 0);
        }
        renderBellPanel();
    } catch (error) {
        debugError('[approvals] notification refresh failed:', error);
    }
}

function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
}

function startPolling() {
    stopPolling();
    if (document.visibilityState === 'visible') pollTimer = setInterval(refreshBell, POLL_MS);
}

function onVisibilityChange() {
    if (!state.currentUser || document.visibilityState !== 'visible') {
        stopPolling();
        return;
    }
    refreshBell();
    startPolling();
}

function bindBell(slot) {
    if (bellBound) return;
    bellBound = true;
    slot.addEventListener('click', async (event) => {
        if (event.target.closest('#approvals-bell-toggle')) {
            const panel = document.getElementById('approvals-bell-panel');
            const open = panel.classList.toggle('d-none') === false;
            document.getElementById('approvals-bell-toggle').setAttribute('aria-expanded', String(open));
            if (open) await refreshBell();
            return;
        }
        if (event.target.closest('#approvals-bell-mark-all')) {
            await markAll();
            return;
        }
        const row = event.target.closest('[data-notification-id]');
        if (row) await openNotification(row.dataset.notificationId, bellItems);
    });
    document.addEventListener('click', (event) => {
        // A row removed by a re-render is detached by now; that is not an outside click.
        if (event.target.isConnected && !slot.contains(event.target)) closeBell();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeBell();
    });
    document.addEventListener('visibilitychange', onVisibilityChange);
}

// Called once after login to mount the notification bell.
export async function initNotificationBell() {
    const slot = document.getElementById(BELL_SLOT_ID);
    if (!slot || !state.currentUser) return;
    slot.innerHTML = `
        <div class="mt-2">
            <button type="button" class="btn btn-sm btn-outline-secondary" id="approvals-bell-toggle"
                aria-expanded="false" aria-controls="approvals-bell-panel">
                <i class="bi bi-bell"></i> Notifications
                <span class="badge rounded-pill bg-danger ms-1 d-none" id="approvals-bell-count"></span>
            </button>
            <div class="border rounded mt-2 bg-body d-none" id="approvals-bell-panel">
                <div class="d-flex justify-content-end p-1 border-bottom">
                    <button type="button" class="btn btn-link btn-sm" id="approvals-bell-mark-all">Mark all as read</button>
                </div>
                <div class="list-group list-group-flush overflow-auto" id="approvals-bell-list" style="max-height: 50vh;"></div>
            </div>
        </div>`;
    bellItems = [];
    bindBell(slot);
    startPolling();
    await refreshBell();
}

// --- Inbox view ---

function itemRow(item, index, decidable) {
    const actions = decidable
        ? `<div class="d-flex gap-2 flex-shrink-0">
                <button type="button" class="btn btn-sm btn-outline-primary" data-decide="approve" data-index="${index}">
                    <i class="bi bi-check-lg"></i> Approve</button>
                <button type="button" class="btn btn-sm btn-outline-danger" data-decide="reject" data-index="${index}">
                    <i class="bi bi-x-lg"></i> Reject</button>
            </div>`
        : '<span class="badge bg-warning text-dark align-self-start">Pending</span>';
    return `
        <div class="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center">
            <div class="d-flex gap-3 flex-grow-1" style="min-width: 0;">
                <i class="bi ${escapeHTML(item.source.icon)} fs-4 text-primary"></i>
                <div style="min-width: 0; overflow-wrap: anywhere;">
                    <div class="fw-semibold">${escapeHTML(item.title)}</div>
                    <div class="small">${escapeHTML(item.detail)}</div>
                    <div class="small text-muted">${escapeHTML(item.source.label)}${decidable ? ` · ${escapeHTML(item.requesterName)}` : ''} · ${escapeHTML(timeAgo(item.requestedAt))}</div>
                </div>
            </div>
            ${actions}
        </div>`;
}

function card(title, body) {
    return `<div class="card border-0 shadow-sm mb-3"><div class="card-header bg-transparent fw-bold">${title}</div>${body}</div>`;
}

function inboxCard() {
    const counts = new Map();
    view.pending.forEach(item => {
        const entry = counts.get(item.source.type) || { label: item.source.label, count: 0 };
        entry.count += 1;
        counts.set(item.source.type, entry);
    });
    if (!counts.has(view.filter)) view.filter = 'all';
    const pill = (type, label, count) => `
        <button type="button" class="btn btn-sm ${view.filter === type ? 'btn-primary' : 'btn-outline-primary'}"
            data-filter="${escapeHTML(type)}" aria-pressed="${view.filter === type}">${escapeHTML(label)} (${count})</button>`;
    const rows = view.pending
        .map((item, index) => (view.filter === 'all' || view.filter === item.source.type ? itemRow(item, index, true) : ''))
        .join('');
    return card('Waiting for your decision', view.pending.length
        ? `<div class="d-flex flex-wrap gap-2 p-3">
                ${pill('all', 'All', view.pending.length)}
                ${[...counts].map(([type, entry]) => pill(type, entry.label, entry.count)).join('')}
            </div>
            <div class="list-group list-group-flush" id="approvals-inbox">${rows}</div>`
        : emptyState({ text: 'Nothing is waiting for your decision.' }));
}

function paint(container) {
    const approver = canApproveAnything();
    const mine = view.mine.length
        ? `<div class="list-group list-group-flush" id="approvals-mine">${view.mine.map(item => itemRow(item, -1, false)).join('')}</div>`
        : emptyState({ icon: 'bi-check2-circle', text: 'You have no pending requests.' });

    container.innerHTML = `
        ${view.failed ? '<div class="alert alert-warning d-flex align-items-center justify-content-between gap-2">Some requests did not load.<button type="button" class="btn btn-sm btn-outline-secondary" data-reload>Try again</button></div>' : ''}
        ${approver ? inboxCard() : card(`<div class="d-flex justify-content-between align-items-center">Notifications
                <button type="button" class="btn btn-link btn-sm p-0" data-mark-all>Mark all as read</button></div>`,
            `<div class="list-group list-group-flush" id="approvals-notifications">${notificationRows(view.notifications)}</div>`)}
        ${!approver || view.mine.length ? card('My pending requests', mine) : ''}`;
}

async function decide(container, index, action) {
    const item = view.pending[index];
    if (!item || busy) return;
    busy = true;
    try {
        const what = `${item.title} from ${item.requesterName}`;
        let reason = '';
        if (action === 'approve') {
            if (!await notify.confirm(`Requested by ${item.requesterName}.`, { title: `Approve ${item.title}?`, confirmButtonText: 'Approve' })) return;
        } else {
            const value = await notify.input({
                title: `Reject ${item.title}?`,
                    danger: true,
                text: what,
                input: 'textarea',
                inputPlaceholder: 'Reason for rejection',
                confirmButtonText: 'Reject',
                validate: (text) => (String(text || '').trim() ? '' : 'Please give a reason.'),
            });
            if (value === null) return;
            reason = String(value).trim();
        }

        try {
            await notify.withLoading(
                () => (action === 'approve' ? item.source.approve(item.row) : item.source.reject(item.row, reason)),
                action === 'approve' ? 'Approving…' : 'Rejecting…',
                'Updating request…'
            );
        } catch (error) {
            debugError(`[approvals] ${action} ${item.source.type} failed:`, error);
            await notify.error('The request could not be updated. It may already have been decided; the list was refreshed.');
            await renderApprovalsView();
            return;
        }
        await renderApprovalsView();
        await notify.success(action === 'approve' ? 'Request approved.' : 'Request rejected.');
    } finally {
        busy = false;
    }
}

function bindView(container) {
    if (container.dataset.bound) return;
    container.dataset.bound = 'true';
    container.addEventListener('click', async (event) => {
        const filter = event.target.closest('[data-filter]');
        if (filter) {
            view.filter = filter.dataset.filter;
            paint(container);
            return;
        }
        const button = event.target.closest('[data-decide]');
        if (button) {
            await decide(container, Number(button.dataset.index), button.dataset.decide);
            return;
        }
        if (event.target.closest('[data-reload]')) {
            await renderApprovalsView();
            return;
        }
        if (event.target.closest('[data-mark-all]')) {
            await markAll();
            return;
        }
        const row = event.target.closest('[data-notification-id]');
        if (row) {
            await openNotification(row.dataset.notificationId, view.notifications);
            if (!container.classList.contains('hidden')) await renderApprovalsView();
        }
    });
}

export async function renderApprovalsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    bindView(container);
    if (!container.innerHTML.trim()) {
        container.innerHTML = skeletonBlock(5);
    }

    let notifications = [];
    let notificationsFailed = false;
    if (!canApproveAnything()) {
        try {
            notifications = await fetchNotifications(LIST_LIMIT);
        } catch (error) {
            debugError('[approvals] load notifications failed:', error);
            notificationsFailed = true;
        }
    }
    const { pending, mine, failed } = await loadApprovals();
    view = { ...view, pending, mine, notifications, failed: failed || notificationsFailed };
    paint(container);
}
