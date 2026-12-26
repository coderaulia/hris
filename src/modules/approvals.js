const CONTAINER_ID = 'records-approvals';

export async function renderApprovalsView() {
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.innerHTML = '';
}

// Called once after login to mount the notification bell.
export async function initNotificationBell() {}
