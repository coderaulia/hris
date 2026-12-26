import { test, expect } from '@playwright/test';

// Contract register with a mocked REST API (no database needed).

const contracts = [
    { id: 'C1', employee_id: 'E1', contract_type: 'PKWT', contract_number: 'N/1', start_date: '2020-01-01', end_date: '2022-12-31', status: 'renewed', renewed_from_id: null, notes: '' },
    { id: 'C2', employee_id: 'E1', contract_type: 'PKWT', contract_number: 'N/2', start_date: '2023-01-01', end_date: '2025-12-31', status: 'active', renewed_from_id: 'C1', notes: '<img src=x onerror=alert(1)>' },
];

const items = [
    { item_type: 'contract', item_id: 'C2', employee_id: 'E1', employee_name: 'Ani', department: 'IT', contract_type: 'PKWT', end_date: '2025-12-31', days_remaining: -5 },
    { item_type: 'probation', item_id: 'P1', employee_id: 'E2', employee_name: 'Beni', department: 'IT', contract_type: null, end_date: '2026-01-20', days_remaining: 15 },
];

async function openView(page, role) {
    const calls = [];
    await page.route('**/rest/v1/**', async route => {
        const request = route.request();
        const url = request.url();
        calls.push({ url, method: request.method(), body: request.postData() });
        let body = [];
        if (url.includes('/rest/v1/expiring_employment_items')) body = items;
        else if (url.includes('/rest/v1/employment_contracts')) body = contracts;
        else if (url.includes('/rpc/generate_expiry_reminders')) body = 0;
        else if (url.includes('/rpc/renew_employment_contract')) body = { id: 'C3', employee_id: 'E1', contract_type: 'PKWTT' };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto('/');
    await page.evaluate(async userRole => {
        const { state } = await import('/src/lib/store.js');
        const { renderContractsView } = await import('/src/modules/contracts.js');
        state.currentUser = { id: 'HR1', role: userRole };
        state.db = { E1: { name: 'Ani', department: 'IT' }, E2: { name: 'Beni', department: 'IT' } };
        document.body.innerHTML = '<div id="records-contracts" class="container"></div>';
        await renderContractsView();
    }, role);
    return calls;
}

test('HR sees expiring items, missing contracts and the PKWT limit warning', async ({ page }) => {
    await openView(page, 'hr');
    await expect(page.locator('#contracts-expiring')).toContainText('5d overdue');
    await expect(page.locator('#contracts-expiring')).toContainText('15d left');
    await expect(page.locator('#contracts-missing')).toContainText('Beni');
    await expect(page.locator('#contracts-register-body')).toContainText('PKWT over 5 years');
    await page.locator('#contracts-register-body [data-action="history"]').click();
    await expect(page.locator('#contracts-panel')).toContainText('<img src=x');
    await expect(page.locator('#contracts-panel img')).toHaveCount(0);
});

test('HR converts a PKWT to PKWTT through the atomic RPC', async ({ page }) => {
    const calls = await openView(page, 'hr');
    await page.locator('#contracts-register-body [data-action="renew"]').click();
    await expect(page.locator('#contracts-limit-warning')).toBeHidden();
    await page.locator('[name="end_date"]').fill('2027-01-01');
    await expect(page.locator('#contracts-limit-warning')).toBeVisible();
    await page.locator('[name="contract_type"]').selectOption('PKWTT');
    await expect(page.locator('[name="end_date"]')).toBeDisabled();
    await page.locator('[name="contract_number"]').fill('N/3');
    await page.locator('#contracts-form [type="submit"]').click();

    await expect.poll(() => calls.some(c => c.url.includes('/rpc/renew_employment_contract'))).toBe(true);
    const sent = JSON.parse(calls.find(c => c.url.includes('/rpc/renew_employment_contract')).body);
    expect(sent).toMatchObject({ p_contract_id: 'C2', p_contract_type: 'PKWTT', p_start_date: '2026-01-01', p_end_date: null });
});

test('manager view is read-only and triggers reminders', async ({ page }) => {
    const calls = await openView(page, 'manager');
    await expect(page.locator('#contracts-register-body')).toContainText('N/2');
    await expect(page.locator('[data-action="add"], [data-action="edit"], [data-action="renew"], [data-action="end"]')).toHaveCount(0);
    await expect(page.locator('#contracts-missing')).toHaveCount(0);
    await expect.poll(() => calls.some(c => c.url.includes('/rpc/generate_expiry_reminders'))).toBe(true);
});
