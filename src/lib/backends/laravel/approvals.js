import { createUnavailableDomain } from './unavailable.js';

export const approvalsLaravel = createUnavailableDomain('Approvals and notifications', {
    reads: ['listNotifications', 'countUnread'],
    writes: ['markRead', 'markAllRead', 'decideHeadcountRequest'],
});
