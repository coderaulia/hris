// Graceful Laravel stubs for Supabase-only domains: reads resolve empty,
// writes resolve with a clear error the UI can show.
export function createUnavailableDomain(label, { reads = [], writes = [] } = {}) {
    const domain = {};
    reads.forEach((name) => {
        domain[name] = async () => ({ data: [], error: null });
    });
    writes.forEach((name) => {
        domain[name] = async () => ({
            data: null,
            error: new Error(`${label} is not available in Laravel mode yet`),
        });
    });
    return domain;
}
