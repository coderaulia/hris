// Keeps the page title, browser history, sidebar and phone bottom bar in step
// with whatever view is on screen.
import { state } from '../lib/store.js';
import { escapeHTML } from '../lib/utils.js';
import { getAllowedNavigationGroups } from '../config/module-navigation.js';
import { closeSidePanels } from '../lib/sidePanel.js';

// Order on the phone bar. The first allowed id of each entry is used.
const BOTTOM_ITEMS = [
    { label: 'Home', icon: 'bi-house', ids: ['nav-home', 'nav-dashboard-overview'] },
    { label: 'Attendance', icon: 'bi-camera', ids: ['nav-records-attendance'] },
    { label: 'Leave', icon: 'bi-calendar-check', ids: ['nav-records-leave'] },
    { label: 'Approvals', icon: 'bi-inbox', ids: ['nav-records-approvals'] },
];

let historyStarted = false;
let openItem = async () => {};
let highlight = () => {};

const allowedItems = () => getAllowedNavigationGroups(state.currentUser?.role || 'employee')
    .flatMap(group => group.children);

function itemOnScreen() {
    const tabId = document.querySelector('.content-section.active')?.id;
    return allowedItems().find(item => {
        if (item.tabId !== tabId) return false;
        const viewId = Object.values(item.tabOptions || {})[0];
        if (!viewId) return true;
        const view = document.getElementById(viewId);
        return Boolean(view) && !view.classList.contains('hidden') && !view.classList.contains('d-none');
    });
}

function syncView() {
    const item = state.currentUser && itemOnScreen();
    if (!item) return;
    const title = document.getElementById('content-title');
    const description = document.getElementById('content-description');
    if (title) title.innerText = item.contentTitle;
    if (description) description.innerText = item.contentDescription || '';
    document.title = `${item.contentTitle} - ${state.appSettings?.app_name || 'HR Performance Suite'}`;
    highlight(item);
    document.querySelectorAll('#bottom-nav [data-nav]').forEach(button => {
        const current = button.dataset.nav === item.id;
        button.classList.toggle('active', current);
        if (current) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    if (history.state?.view !== item.id) {
        history[historyStarted ? 'pushState' : 'replaceState']({ view: item.id }, '');
    }
    historyStarted = true;
}

function renderBottomNav() {
    const bar = document.getElementById('bottom-nav');
    if (!bar) return;
    const allowed = new Set(allowedItems().map(item => item.id));
    const employee = state.currentUser?.role === 'employee';
    const buttons = BOTTOM_ITEMS.map(entry => {
        const id = entry.ids.find(candidate => allowed.has(candidate));
        if (!id) return '';
        // Employees cannot approve anything; the same page lists their requests.
        const label = entry.label === 'Approvals' && employee ? 'Requests' : entry.label;
        return `<button type="button" data-nav="${id}"><i class="bi ${entry.icon}" aria-hidden="true"></i><span>${escapeHTML(label)}</span></button>`;
    });
    bar.innerHTML = `${buttons.join('')}
        <button type="button" data-more><i class="bi bi-list" aria-hidden="true"></i><span>More</span></button>`;
}

/** Call once. `open(itemId)` shows a view; `toggleMore(open?)` opens or closes the drawer. */
function initNavigation({ open, onHighlight, toggleMore }) {
    openItem = open;
    highlight = onHighlight;
    document.getElementById('bottom-nav')?.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-more')) toggleMore();
        else openItem(button.dataset.nav);
    });
    document.getElementById('sidebar-backdrop')?.addEventListener('click', () => toggleMore(false));
    window.addEventListener('popstate', event => {
        const view = event.state?.view;
        if (!state.currentUser || !allowedItems().some(item => item.id === view)) return;
        closeSidePanels();
        toggleMore(false);
        openItem(view);
    });
}

export { initNavigation, renderBottomNav, syncView };
