import { state, debugError, asArray, isMissingRelationError } from './runtime.js';
import { backend } from '../../lib/backend.js';
import { logActivity } from './activity.js';

const KINDS = ['onboarding', 'offboarding'];
const REASONS = {
    resignation: 'Resignation',
    contract_end: 'Contract end',
    termination: 'Termination',
    retirement: 'Retirement',
    other: 'Other',
};
const ASSIGNEE_TYPES = { hr: 'HR', manager: 'Manager', employee: 'Employee', it: 'IT' };
const RECENT_JOIN_DAYS = 60;

function myId() {
    return String(state.currentUser?.id || '').trim();
}

// Mirrors is_superadmin() OR is_hr_user() in the database.
function isHr() {
    const role = String(state.currentUser?.role || '').toLowerCase();
    const department = String(state.currentUser?.department || '').toLowerCase();
    return role === 'superadmin' || role === 'hr' || department === 'hr' || department.includes('human resource');
}

// Local calendar date as YYYY-MM-DD.
function today() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function daysFromToday(date) {
    return Math.round((Date.parse(String(date).slice(0, 10)) - Date.parse(today())) / 86400000);
}

function isOverdue(task) {
    return task.status === 'todo' && daysFromToday(task.due_date) < 0;
}

function progress(tasks) {
    const total = tasks.length;
    const closed = tasks.filter(t => t.status !== 'todo').length;
    return {
        total,
        closed,
        percent: total ? Math.round((closed / total) * 100) : 0,
        overdue: tasks.filter(isOverdue).length,
    };
}

async function read(label, call) {
    try {
        const { data, error } = await call();
        if (error) throw error;
        return asArray(data);
    } catch (error) {
        if (!isMissingRelationError(error)) debugError(`[lifecycle] ${label}:`, error);
        throw new Error('Could not load checklists. Please try again.');
    }
}

// Database messages are never shown; known ones map to friendly text.
function friendly(error) {
    const code = error?.code;
    const message = String(error?.message || '');
    if (code === '23505') return 'This employee already has an active checklist of this type.';
    if (message.includes('template has no tasks')) return 'The template has no tasks yet.';
    if (message.includes('template not found')) return 'The template is missing or inactive.';
    if (message.includes('your own checklist')) return 'Another HR user has to handle your own checklist.';
    if (message.includes('not available in Laravel')) return message;
    if (code === '42501' || code === 'PGRST116') return 'You are not allowed to make this change.';
    return 'Could not save the change. Please try again.';
}

async function write(label, call) {
    const { data, error } = await call();
    if (error) {
        debugError(`[lifecycle] ${label}:`, error);
        throw new Error(friendly(error));
    }
    return data;
}

async function loadBoard() {
    const [processes, tasks] = await Promise.all([
        read('listProcesses', () => backend.lifecycle.listProcesses()),
        read('listTasks', () => backend.lifecycle.listTasks()),
    ]);
    const privates = isHr() ? await read('listPrivate', () => backend.lifecycle.listPrivate()) : [];
    return {
        processes,
        tasks,
        privateById: Object.fromEntries(privates.map(p => [p.process_id, p])),
    };
}

async function loadTemplates() {
    const templates = await read('listTemplates', () => backend.lifecycle.listTemplates());
    return templates.map(t => ({
        ...t,
        tasks: [...asArray(t.lifecycle_template_tasks)].sort((a, b) => a.sort_order - b.sort_order),
    }));
}

async function loadProbationReview(employeeId) {
    try {
        const { data, error } = await backend.lifecycle.getProbationReview(employeeId);
        if (error) throw error;
        return asArray(data)[0] || null;
    } catch (error) {
        debugError('[lifecycle] probation review:', error);
        return null;
    }
}

// Joined in the last 60 days (or about to join) with no onboarding yet.
function suggestJoiners(employees, processes) {
    const onboarded = new Set(processes
        .filter(p => p.kind === 'onboarding' && p.status !== 'cancelled')
        .map(p => p.employee_id));
    return Object.values(employees || {})
        .filter(e => e.id && e.id !== myId() && e.join_date && !onboarded.has(e.id)
            && daysFromToday(e.join_date) >= -RECENT_JOIN_DAYS)
        .sort((a, b) => String(b.join_date).localeCompare(String(a.join_date)));
}

async function startProcess({ employeeId, kind, templateId, anchorDate, reason, visible }) {
    if (!employeeId) throw new Error('Choose an employee.');
    if (!KINDS.includes(kind)) throw new Error('Choose onboarding or offboarding.');
    if (!templateId) throw new Error('Choose a template.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorDate || '')) throw new Error('Enter a valid date.');
    if (kind === 'offboarding' && !REASONS[reason]) throw new Error('Choose a reason.');

    const id = await write('start', () => backend.lifecycle.startProcess({
        p_employee_id: employeeId,
        p_kind: kind,
        p_template_id: templateId,
        p_anchor_date: anchorDate,
        p_reason: kind === 'offboarding' ? reason : null,
        p_visible: Boolean(visible),
    }));
    // No employee or reason here: activity logs have a wider audience than the checklist.
    await logActivity({ action: 'start_lifecycle_process', entityType: 'lifecycle_process', entityId: id, details: { kind } });
    return id;
}

async function setTaskStatus(task, status, note) {
    const patch = { status };
    if (note !== undefined) patch.note = String(note).trim();
    if (status === 'skipped' && !patch.note) throw new Error('Enter a reason for skipping.');
    await write('task status', () => backend.lifecycle.updateTask(task.id, patch));
    await logActivity({ action: 'update_lifecycle_task', entityType: 'lifecycle_task', entityId: task.id, details: { status } });
}

async function saveTaskNote(taskId, note) {
    await write('task note', () => backend.lifecycle.updateTask(taskId, { note: String(note || '').trim() }));
}

async function reassignTask(taskId, employeeId) {
    if (!employeeId) throw new Error('Choose a person.');
    await write('reassign', () => backend.lifecycle.updateTask(taskId, { assignee_employee_id: employeeId }));
    await logActivity({ action: 'reassign_lifecycle_task', entityType: 'lifecycle_task', entityId: taskId });
}

async function addTask({ processId, title, assigneeType, assigneeId, dueDate, sortOrder }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Enter a task title.');
    if (!ASSIGNEE_TYPES[assigneeType]) throw new Error('Choose an assignee type.');
    if (!assigneeId) throw new Error('Choose a person.');
    if (!dueDate) throw new Error('Enter a due date.');
    const row = await write('add task', () => backend.lifecycle.addTask({
        process_id: processId,
        title: cleanTitle,
        assignee_type: assigneeType,
        assignee_employee_id: assigneeId,
        due_date: dueDate,
        sort_order: sortOrder,
    }));
    await logActivity({ action: 'add_lifecycle_task', entityType: 'lifecycle_task', entityId: row?.id });
}

async function cancelProcess(processId) {
    await write('cancel', () => backend.lifecycle.updateProcess(processId, { status: 'cancelled' }));
    await logActivity({ action: 'cancel_lifecycle_process', entityType: 'lifecycle_process', entityId: processId });
}

async function setVisibility(processId, visible) {
    await write('visibility', () => backend.lifecycle.updateProcess(processId, { visible_to_employee: Boolean(visible) }));
    await logActivity({ action: 'share_lifecycle_process', entityType: 'lifecycle_process', entityId: processId, details: { visible: Boolean(visible) } });
}

async function saveHrNote(processId, reason, hrNote) {
    await write('hr note', () => backend.lifecycle.savePrivate({
        process_id: processId,
        reason: REASONS[reason] ? reason : null,
        hr_note: String(hrNote || '').trim(),
    }));
}

async function saveTemplate({ id, kind, name, department, active }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Enter a template name.');
    const row = { name: cleanName, department: String(department || '').trim() || null, active: Boolean(active) };
    if (id) {
        await write('template', () => backend.lifecycle.updateTemplate(id, row));
        return id;
    }
    if (!KINDS.includes(kind)) throw new Error('Choose onboarding or offboarding.');
    const created = await write('template', () => backend.lifecycle.createTemplate({ ...row, kind }));
    return created?.id;
}

async function saveTemplateTask({ id, templateId, title, description, assigneeType, offset, sortOrder }) {
    const cleanTitle = String(title || '').trim();
    const days = Number(offset);
    if (!cleanTitle) throw new Error('Enter a task title.');
    if (!ASSIGNEE_TYPES[assigneeType]) throw new Error('Choose an assignee type.');
    if (offset === '' || !Number.isInteger(days) || Math.abs(days) > 365) {
        throw new Error('Due day must be a whole number between -365 and 365.');
    }
    const row = {
        title: cleanTitle,
        description: String(description || '').trim(),
        assignee_type: assigneeType,
        due_offset_days: days,
        sort_order: Number(sortOrder) || 0,
    };
    await write('template task', () => (id
        ? backend.lifecycle.updateTemplateTask(id, row)
        : backend.lifecycle.createTemplateTask({ ...row, template_id: templateId })));
}

async function deleteTemplateTask(id) {
    await write('delete template task', () => backend.lifecycle.deleteTemplateTask(id));
}

export {
    KINDS,
    REASONS,
    ASSIGNEE_TYPES,
    myId,
    isHr,
    today,
    daysFromToday,
    isOverdue,
    progress,
    loadBoard,
    loadTemplates,
    loadProbationReview,
    suggestJoiners,
    startProcess,
    setTaskStatus,
    saveTaskNote,
    reassignTask,
    addTask,
    cancelProcess,
    setVisibility,
    saveHrNote,
    saveTemplate,
    saveTemplateTask,
    deleteTemplateTask,
};
