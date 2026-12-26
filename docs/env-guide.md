# Environment Guide

Updated: 2026-04-29

Use `.env.example` as the source template. Never commit real `.env` secrets.

## Frontend Runtime Variables

| Variable | Required | Purpose |
|---|---:|---|
| `VITE_SUPABASE_URL` | Supabase mode | Supabase project URL for browser client |
| `VITE_SUPABASE_ANON_KEY` | Supabase mode | Supabase anon key for browser client |
| `VITE_AUTH_REDIRECT_URL` | Recommended | Auth redirect base URL |
| `VITE_SESSION_TIMEOUT_MINUTES` | Optional | Session timeout, defaults to 30 |
| `VITE_MONITOR_WEBHOOK_URL` | Optional | Client-side monitoring webhook |
| `VITE_SENTRY_DSN` | Optional | Client-side Sentry DSN |
| `VITE_ENABLED_MODULES` | Optional | Optional module toggle list |
| `VITE_BACKEND_TYPE` | Optional | `supabase` by default; set `laravel` for API mode |
| `VITE_BACKEND_MODE` | Optional | Backward-compatible backend mode alias |
| `VITE_LARAVEL_API_URL` | Laravel mode | Laravel API base URL, for example `http://localhost:8000/api/v1` |

`VITE_ENABLED_MODULES` is a comma-separated list. Known optional modules: `assessment`, `tna`,
`manpower`, `recruitment`, `probation`, `pip`, `attendance`, `leave`, `approvals`, `contracts`,
`overtime` (needs `attendance`), `reviews`, `lifecycle`. `core`, `dashboard`, `employees`, and `kpi`
are always on. Enable Live Attendance with `attendance` (it also needs the `attendance-photos`
storage bucket created by `migrations/20260615_live_attendance.sql`).

## Supabase Edge Function Secrets

Set these as Supabase function secrets, not frontend hosting variables:

| Secret | Purpose |
|---|---|
| `URL` | Supabase project URL used inside Edge Functions |
| `ANON_KEY` | Caller-scoped Supabase anon key |
| `SERVICE_ROLE_KEY` | Service-role key for privileged operations |
| `EMAIL_PROVIDER` | Use `resend` in production; `generic` is available for compatible JSON email APIs |
| `EMAIL_API_URL` | Provider API URL; optional for Resend because the function defaults to `https://api.resend.com/emails` |
| `EMAIL_API_KEY` | Provider API key |
| `EMAIL_FROM` | Sender address |
| `EMAIL_REPLY_TO` | Optional reply-to address |
| `APPROVAL_NOTIFICATION_WEBHOOK_SECRET` | Shared secret for scripted notification smoke checks and webhook automation |

## Local QA Variables

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase URL for QA scripts |
| `SUPABASE_ANON_KEY` | Anon key for QA scripts |
| `SUPABASE_SERVICE_ROLE_KEY` | Service key for bootstrap/stress scripts |
| `SUPABASE_DB_URL` | Postgres URL for local bootstrap scripts |
| `E2E_BASE_URL` | Playwright base URL |
| `KPI_DEFINITION_VERSION_ID` | Optional fixture for `npm run qa:notifications` |
| `KPI_TARGET_VERSION_ID` | Optional fixture for `npm run qa:notifications` |
| `PROBATION_REVIEW_ID` | Optional fixture for `npm run qa:notifications` |
| `PIP_PLAN_ID` | Optional fixture for `npm run qa:notifications` |
| `APPROVAL_NOTIFICATION_ACCESS_TOKEN` | Optional authenticated user JWT for `npm run qa:notifications` when no webhook secret is used |

## Laravel Backend Variables

Laravel variables live in `backend/.env` and follow Laravel conventions:

- `APP_URL`
- `APP_KEY`
- `DB_CONNECTION`
- `DB_HOST`
- `DB_PORT`
- `DB_DATABASE`
- `DB_USERNAME`
- `DB_PASSWORD`

## Safety Notes

- Do not expose `SERVICE_ROLE_KEY` or `SUPABASE_SERVICE_ROLE_KEY` to browser builds.
- Do not paste real `.env` values into docs, commits, issues, or PR text.
- After changing frontend env values, restart Vite.
- After changing Supabase Edge Function secrets, redeploy or verify the function runtime picks up the new secret set.
