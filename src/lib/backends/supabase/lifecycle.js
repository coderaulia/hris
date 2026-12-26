import { supabase } from '../../supabase.js';

const PAGE_SIZE = 1000;

export const lifecycleSupabase = {
    async listProcesses() {
        return await supabase.from('lifecycle_processes').select('*').order('anchor_date', { ascending: false });
    },
    async listTasks() {
        // Paged: tasks accumulate past PostgREST's row cap.
        const rows = [];
        for (let from = 0; ; from += PAGE_SIZE) {
            const { data, error } = await supabase.from('lifecycle_tasks').select('*')
                .order('due_date').order('sort_order').order('id')
                .range(from, from + PAGE_SIZE - 1);
            if (error) return { data: null, error };
            rows.push(...data);
            if (data.length < PAGE_SIZE) return { data: rows, error: null };
        }
    },
    async listPrivate() {
        return await supabase.from('lifecycle_process_private').select('*');
    },
    async listTemplates() {
        return await supabase.from('lifecycle_templates')
            .select('*, lifecycle_template_tasks(*)').order('kind').order('name');
    },
    async getProbationReview(employeeId) {
        return await supabase.from('probation_reviews')
            .select('decision, review_period_start, review_period_end')
            .eq('employee_id', employeeId)
            .order('created_at', { ascending: false }).limit(1);
    },
    async startProcess(args) {
        return await supabase.rpc('start_lifecycle_process', args);
    },
    // .single() turns an update that RLS filtered to zero rows into an error.
    async updateProcess(id, patch) {
        return await supabase.from('lifecycle_processes').update(patch).eq('id', id).select().single();
    },
    async savePrivate(row) {
        return await supabase.from('lifecycle_process_private').upsert(row).select().single();
    },
    async addTask(row) {
        return await supabase.from('lifecycle_tasks').insert(row).select().single();
    },
    async updateTask(id, patch) {
        return await supabase.from('lifecycle_tasks').update(patch).eq('id', id).select().single();
    },
    async createTemplate(row) {
        return await supabase.from('lifecycle_templates').insert(row).select().single();
    },
    async updateTemplate(id, patch) {
        return await supabase.from('lifecycle_templates').update(patch).eq('id', id).select().single();
    },
    async createTemplateTask(row) {
        return await supabase.from('lifecycle_template_tasks').insert(row).select().single();
    },
    async updateTemplateTask(id, patch) {
        return await supabase.from('lifecycle_template_tasks').update(patch).eq('id', id).select().single();
    },
    async deleteTemplateTask(id) {
        return await supabase.from('lifecycle_template_tasks').delete().eq('id', id);
    },
};
