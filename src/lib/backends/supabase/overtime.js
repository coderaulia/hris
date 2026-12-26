import { supabase } from '../../supabase.js';

const PAGE_SIZE = 1000;

// Supabase caps each response (1000 rows by default), so read in pages.
// Every query passed in must have a unique, stable ordering.
async function fetchAll(buildQuery) {
    const rows = [];
    for (;;) {
        const { data, error } = await buildQuery().range(rows.length, rows.length + PAGE_SIZE - 1);
        if (error) return { data: null, error };
        rows.push(...(data || []));
        if (!data || data.length < PAGE_SIZE) return { data: rows, error: null };
    }
}

export const overtimeSupabase = {
    listOvertime({ employeeId, status, from, to } = {}) {
        return fetchAll(() => {
            let query = supabase.from('overtime_requests').select('*')
                .order('work_date', { ascending: false }).order('id');
            if (employeeId) query = query.eq('employee_id', employeeId);
            if (status) query = query.eq('status', status);
            if (from) query = query.gte('work_date', from);
            if (to) query = query.lte('work_date', to);
            return query;
        });
    },
    createOvertime(row) {
        return supabase.from('overtime_requests').insert(row).select().single();
    },
    cancelOvertime(id) {
        return supabase.from('overtime_requests').update({ status: 'cancelled' })
            .eq('id', id).eq('status', 'pending').select();
    },
    // Only pending rows, so a stale screen cannot overwrite an earlier decision.
    decideOvertime(id, patch) {
        return supabase.from('overtime_requests').update(patch)
            .eq('id', id).eq('status', 'pending').select();
    },
    correctOvertime(id, patch) {
        return supabase.from('overtime_requests').update(patch).eq('id', id).select();
    },

    listShifts() {
        return supabase.from('work_shifts').select('*').order('start_time').order('id');
    },
    saveShift({ id, ...row }) {
        const table = supabase.from('work_shifts');
        return id
            ? table.update({ ...row, updated_at: new Date().toISOString() }).eq('id', id).select()
            : table.insert(row).select();
    },
    listAssignments({ from, to, employeeId } = {}) {
        return fetchAll(() => {
            let query = supabase.from('shift_assignments').select('*')
                .order('work_date').order('employee_id');
            if (employeeId) query = query.eq('employee_id', employeeId);
            if (from) query = query.gte('work_date', from);
            if (to) query = query.lte('work_date', to);
            return query;
        });
    },
    upsertAssignments(rows) {
        return supabase.from('shift_assignments')
            .upsert(rows, { onConflict: 'employee_id,work_date' }).select();
    },
    deleteAssignment(employeeId, workDate) {
        return supabase.from('shift_assignments').delete()
            .eq('employee_id', employeeId).eq('work_date', workDate).select();
    },

    // Payroll export reads. from/to are instants (ISO strings).
    listPayrollPunches(from, to) {
        return fetchAll(() => supabase.from('attendance_records')
            .select('id,employee_id,event_type,event_time')
            .gte('event_time', from).lt('event_time', to)
            .order('event_time').order('id'));
    },
    listPayrollLeave(from, to) {
        return fetchAll(() => supabase.from('leave_requests')
            .select('id,employee_id,start_date,end_date,days_count,half_day,leave_types(code,is_paid)')
            .eq('status', 'approved')
            .lte('start_date', to).gte('end_date', from)
            .order('start_date').order('id'));
    },
    listHolidays(from, to) {
        return supabase.from('public_holidays').select('holiday_date,name')
            .gte('holiday_date', from).lte('holiday_date', to).order('holiday_date');
    },
};
