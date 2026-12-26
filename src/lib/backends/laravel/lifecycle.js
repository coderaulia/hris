import { createUnavailableDomain } from './unavailable.js';

export const lifecycleLaravel = createUnavailableDomain('Onboarding and offboarding', {
    reads: ['listProcesses', 'listTasks', 'listPrivate', 'listTemplates', 'getProbationReview'],
    writes: [
        'startProcess', 'updateProcess', 'savePrivate', 'addTask', 'updateTask',
        'createTemplate', 'updateTemplate', 'createTemplateTask', 'updateTemplateTask', 'deleteTemplateTask',
    ],
});
