import { createUnavailableDomain } from './unavailable.js';

export const contractsLaravel = createUnavailableDomain('Contract tracking', {
    reads: ['listContracts', 'listExpiringItems'],
    writes: ['createContract', 'updateContract', 'renewContract', 'generateExpiryReminders'],
});
