const CONTAINER_ID = 'records-overtime';

export async function renderOvertimeView() {
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.innerHTML = '';
}
