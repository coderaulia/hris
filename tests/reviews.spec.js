import { test, expect } from '@playwright/test';

// Performance review view with a mocked Supabase REST API (no database).
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const questions = [{ key: 'q1', text: 'Delivers quality work' }, { key: 'q2', text: 'Communicates clearly' }];
const task = {
    assignment_id: 'A1', relationship: 'peer', status: 'pending', subject_name: '<img src=x>Nia',
    cycle_name: 'Q4 Review', cycle_status: 'open', due_date: '2030-01-01', questions,
};

async function openView(page, user, handlers) {
    const calls = [];
    await page.route('**/rest/v1/**', route => {
        const name = new URL(route.request().url()).pathname.split('/rest/v1/')[1];
        calls.push({ name, body: route.request().postDataJSON() });
        const handler = handlers[name];
        return handler ? handler(route) : json(route, []);
    });
    await page.goto('/');
    await page.evaluate(async currentUser => {
        const { state } = await import('./src/lib/store.js');
        const { renderReviewsView } = await import('./src/modules/reviews.js');
        document.body.innerHTML = '<div id="records-reviews"></div>';
        state.currentUser = currentUser;
        await renderReviewsView();
    }, user);
    return calls;
}

const employee = { id: 'EMP-1', role: 'employee', department: 'IT' };

test('reviewer must rate every question, then submits answers', async ({ page }) => {
    const calls = await openView(page, employee, {
        'rpc/my_review_tasks': route => json(route, [task]),
        'rpc/save_review': route => json(route, null),
    });
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByText('Your name is not shown')).toBeVisible();
    await expect(page.locator('#records-reviews img')).toHaveCount(0);

    await page.locator('label[for="rv-q0-4"]').click();
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.locator('.swal2-confirm').click();
    await expect(page.getByText('Rate every question before submitting.')).toBeVisible();
    expect(calls.some(c => c.name === 'rpc/save_review')).toBe(false);

    await page.locator('label[for="rv-q1-5"]').click();
    await page.locator('[data-rv="submit"]').click();
    await page.locator('.swal2-confirm').click();
    await expect.poll(() => calls.find(c => c.name === 'rpc/save_review')?.body).toEqual({
        p_assignment: 'A1',
        p_submit: true,
        p_answers: [{ question_key: 'q1', rating: 4, comment: '' }, { question_key: 'q2', rating: 5, comment: '' }],
    });
});

test('released result shows hidden groups and can be acknowledged', async ({ page }) => {
    const calls = await openView(page, employee, {
        review_participants: route => json(route, [{ id: 'P1', released_at: '2030-02-01', acknowledged_at: null, review_cycles: { name: 'Q4 Review' } }]),
        'rpc/get_review_results': route => json(route, {
            cycle_name: 'Q4 Review', cycle_status: 'released', questions, min_responses: 3,
            groups: { self: { count: 1, answers: { q1: { average: 4, comments: [] } } } },
            hidden_groups: ['peer'], kpi_average: 92.5, final_rating: 4, final_summary: 'Good year',
        }),
    });
    await page.getByRole('button', { name: /My results/ }).click();
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await expect(page.getByText('Peer feedback is hidden until at least 3 responses')).toBeVisible();
    await expect(page.getByText('92.5%')).toBeVisible();
    await expect(page.locator('#rv-final')).toHaveCount(0);
    await page.getByRole('button', { name: 'Acknowledge' }).click();
    await expect.poll(() => calls.find(c => c.name === 'rpc/acknowledge_review')?.body).toEqual({ p_participant: 'P1' });
});

test('manager does not see peer status and raw errors stay hidden', async ({ page }) => {
    await openView(page, { id: 'EMP-4', role: 'manager', department: 'IT' }, {
        review_cycles: route => json(route, [{ id: 'C1', name: 'Q4 Review', status: 'draft', min_responses: 3 }]),
        'rpc/review_overview': route => json(route, [{ participant_id: 'P1', cycle_id: 'C1', employee_id: 'EMP-6', employee_name: 'Raka', is_my_report: true, peer_invited: 1, report_invited: 0 }]),
        'rpc/list_review_reviewers': route => json(route, [{ reviewer_employee_id: 'EMP-7', reviewer_name: 'Nia', relationship: 'peer', status: null }]),
        'rpc/list_review_candidates': route => json(route, []),
        'rpc/set_review_reviewer': route => json(route, { code: '42501', message: 'permission denied for table secret' }, 403),
    });
    await expect(page.getByRole('button', { name: 'Cycles' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Team' }).click();
    await page.getByRole('button', { name: 'Reviewers' }).click();
    await expect(page.getByText('Nia')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Nia' }).click();
    await expect(page.getByText('The request could not be completed.')).toBeVisible();
    await expect(page.getByText('permission denied')).toHaveCount(0);
});
