const CONTAINER_ID = 'records-lifecycle';

export async function renderLifecycleView() {
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.innerHTML = '';
}
