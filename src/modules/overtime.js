// ==================================================
// OVERTIME & SHIFTS — records tab view
// Tabs: Overtime, Shifts, Payroll export (HR/superadmin)
// ==================================================

import { debugError } from '../lib/utils.js';
import { isHrUser } from './data/overtime.js';
import { spinner } from './overtime/common.js';
import { renderRequests, onRequestsClick, onRequestsSubmit, onRequestsInput } from './overtime/requests.js';
import { renderShifts, onShiftsClick, onShiftsSubmit, onShiftsChange } from './overtime/shifts.js';
import { renderPayroll, onPayrollClick, onPayrollSubmit, onPayrollChange } from './overtime/payroll.js';

const CONTAINER_ID = 'records-overtime';
const boundContainers = new WeakSet();
let activeTab = 'requests';
let renderRun = 0;

const TABS = {
    requests: { label: 'Overtime', render: renderRequests },
    shifts: { label: 'Shifts', render: renderShifts },
    payroll: { label: 'Payroll export', render: renderPayroll, hrOnly: true },
};

const visibleTabs = () => Object.entries(TABS).filter(([, tab]) => !tab.hrOnly || isHrUser());

// Render into a detached element first so a slow, stale load cannot overwrite a newer tab.
async function renderActive(container) {
    const run = ++renderRun;
    const next = document.createElement('div');
    next.id = 'ot-panel';
    try {
        await TABS[activeTab].render(next);
    } catch (error) {
        debugError('[overtime] render failed:', error);
        next.innerHTML = '<div class="alert alert-danger small">Could not load this page. Please try again.</div>';
    }
    if (run === renderRun) container.querySelector('#ot-panel')?.replaceWith(next);
}

function bind(container) {
    if (boundContainers.has(container)) return;
    boundContainers.add(container);
    const panel = () => container.querySelector('#ot-panel');
    const refresh = () => renderActive(container);

    container.addEventListener('click', async (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.dataset.otTab) {
            activeTab = button.dataset.otTab;
            await renderOvertimeView();
        } else if (button.dataset.ot) await onRequestsClick(button, panel(), refresh);
        else if (button.dataset.shift) await onShiftsClick(button, panel(), refresh);
        else if (button.dataset.payroll) await onPayrollClick(button);
    });

    container.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.target;
        if (activeTab === 'requests') await onRequestsSubmit(form, panel(), refresh);
        else if (activeTab === 'shifts') await onShiftsSubmit(form, panel(), refresh);
        else await onPayrollSubmit(form, panel());
    });

    container.addEventListener('change', async (event) => {
        if (activeTab === 'requests') await onRequestsInput(event.target, panel());
        else if (activeTab === 'shifts') await onShiftsChange(event.target, panel(), refresh);
        else onPayrollChange(event.target, panel());
    });
}

export async function renderOvertimeView() {
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    if (!visibleTabs().some(([key]) => key === activeTab)) activeTab = 'requests';
    container.innerHTML = `
        <ul class="nav nav-pills nav-fill flex-nowrap small mb-3">
            ${visibleTabs().map(([key, tab]) => `<li class="nav-item">
                <button type="button" class="nav-link ${key === activeTab ? 'active' : ''}" data-ot-tab="${key}">${tab.label}</button>
            </li>`).join('')}
        </ul>
        <div id="ot-panel">${spinner}</div>`;
    bind(container);
    await renderActive(container);
}
