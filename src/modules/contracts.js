const CONTAINER_ID = 'records-contracts';

export async function renderContractsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.innerHTML = '';
}
