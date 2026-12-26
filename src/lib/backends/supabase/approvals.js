import { supabase } from '../../supabase.js';

// RLS limits every notification query to the signed-in employee.
export const approvalsSupabase = {
    listNotifications: async (limit = 15) => supabase
        .from('notifications')
        .select('id, kind, title, body, link_view, link_id, read_at, created_at')
        .order('created_at', { ascending: false })
        .limit(limit),
    countUnread: async () => supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .is('read_at', null),
    markRead: async (id) => supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('id', id)
        .is('read_at', null),
    markAllRead: async () => supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .is('read_at', null),
    // A plain UPDATE: manpower.saveRequest upserts, and RLS rejects the insert half of that upsert.
    decideHeadcountRequest: async (id, patch) => supabase
        .from('headcount_requests')
        .update(patch)
        .eq('id', id)
        .eq('approval_status', 'pending')
        .select('id')
        .single(),
};
