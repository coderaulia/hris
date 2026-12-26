import { createUnavailableDomain } from './unavailable.js';

export const overtimeLaravel = createUnavailableDomain('Overtime and shifts', {
    reads: [
        'listOvertime',
        'listShifts',
        'listAssignments',
        'listPayrollPunches',
        'listPayrollLeave',
        'listHolidays',
    ],
    writes: [
        'createOvertime',
        'cancelOvertime',
        'decideOvertime',
        'correctOvertime',
        'saveShift',
        'upsertAssignments',
        'deleteAssignment',
    ],
});
