// Turns backend errors into plain words that say what to do next.
const RULES = [
    [/duplicate key|unique constraint|\b23505\b/i, 'That already exists. Use a different name or ID and try again.'],
    [/foreign key|\b23503\b/i, 'This is still used somewhere else, so it cannot be changed or removed.'],
    [/row-level security|permission denied|\b42501\b/i, 'You do not have permission to do this. Ask HR or an administrator.'],
    [/failed to fetch|networkerror|network request failed|load failed|timed? ?out|ECONN/i, 'Cannot reach the server. Check your connection and try again.'],
    [/\bjwt\b|token (is )?expired|session (has )?expired|refresh token/i, 'Your session has expired. Sign in again.'],
    [/violates|null value in column|relation ".*" does not exist|column .* does not exist|syntax error|PGRST\d+|invalid input (syntax|value)|schema cache|operator does not exist|out of range|value too long|JSON object requested/i,
        'This could not be saved. Check the values and try again, or ask an administrator.'],
];

export function friendlyMessage(input) {
    const text = String(input?.message ?? input ?? '').replace(/^(\s*Error:\s*)+/i, '').trim();
    if (!text) return 'Something went wrong. Try again.';
    const rule = RULES.find(([pattern]) => pattern.test(text));
    if (!rule) return text;
    // Keep a readable lead-in such as "Could not save the plan".
    const lead = /^([A-Z][^:."]{3,60}):\s/.exec(text)?.[1];
    return lead && !rule[0].test(lead) ? `${lead}. ${rule[1]}` : rule[1];
}
