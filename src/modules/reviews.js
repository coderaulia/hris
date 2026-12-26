const CONTAINER_ID = 'records-reviews';

export async function renderReviewsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.innerHTML = '';
}
