import { supabase } from '../../supabase.js';

export const contractsSupabase = {
    listContracts({ employeeId } = {}) {
        let query = supabase.from('employment_contracts').select('*').order('start_date', { ascending: false });
        if (employeeId) query = query.eq('employee_id', employeeId);
        return query;
    },
    listExpiringItems({ employeeId } = {}) {
        let query = supabase.from('expiring_employment_items').select('*').order('days_remaining', { ascending: true });
        if (employeeId) query = query.eq('employee_id', employeeId);
        return query;
    },
    createContract(row) {
        return supabase.from('employment_contracts').insert(row).select().single();
    },
    updateContract(id, patch, { onlyActive = false } = {}) {
        let query = supabase.from('employment_contracts').update(patch).eq('id', id);
        if (onlyActive) query = query.eq('status', 'active');
        return query.select().single();
    },
    renewContract(id, row) {
        return supabase.rpc('renew_employment_contract', {
            p_contract_id: id,
            p_contract_type: row.contract_type,
            p_contract_number: row.contract_number,
            p_start_date: row.start_date,
            p_end_date: row.end_date,
            p_notes: row.notes,
        });
    },
    generateExpiryReminders() {
        return supabase.rpc('generate_expiry_reminders');
    },
};
