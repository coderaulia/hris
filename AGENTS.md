# Agents

This is a lean handoff log. Update it at the end of a work session or when the user asks, not after every commit.

## 2026-04-29 Codex

Summary: Fixed manpower recruitment-card deletion through the backend adapter and aligned process docs with `claude.md`.
Scope: Manpower planning, documentation process, HR payroll setup docs.
Outcome: `d37d1d9` fixed the adapter delete path; the docs checkpoint added the missing process docs and payroll schema references.
Verification: `node --check`, `php -l`, `npm run build`, and `npm run qa:hardening` passed during the session.
Open notes: `_legacy/*` deletions were pre-existing/unrelated and intentionally left uncommitted. Session/status docs should stay lean and be updated only at session end or on request.

## 2026-05-08 Codex

Summary: Executed the audit fix order through migration QA, Laravel scoping, archive file parity, targeted coverage, and PDF chunk splitting.
Scope: Migration QA/docs, Laravel API controllers/routes/migrations/tests, backend adapter, HR document archive, bundle config, audit docs.
Outcome: Hardening passes again; assessment/training reads use shared scope; performance-score save and role validation are fixed; Laravel archive PDFs can upload/download/delete; `pdf-vendor` is below the 500 KB warning threshold.
Verification: `npm run build`, `npm run qa:hardening`, and `npx playwright test tests/backend-adapter.spec.js` passed. Laravel PHP tests were added but not run because `php`/`composer` were unavailable on PATH.
Open notes: Superseded on 2026-05-09 for rollback companions. Remaining gaps are broader backend/Playwright workflow coverage, external e-signature, live notification-provider QA, and production-like payroll import QA.

## 2026-05-09 Codex

Summary: Added rollback companions for every active Supabase migration and refreshed the audit gap list.
Scope: Supabase migration rollback scripts, schema discipline docs, missing-features/code-audit/status docs.
Outcome: The active chain now has 12 forward migrations and 12 rollback companions; rollback coverage is no longer the next open audit item.
Verification: `npm run qa:hardening` passed.
Open notes: Rollback scripts should be dry-run newest-first against a disposable database before production recovery use. Next audit gaps are backend feature-test breadth, Playwright workflow coverage, e-signature, notification live QA, and production-like payroll import QA.

## 2026-05-21 Codex

Summary: Reconciled docs to the current project shape and removed redundant historical pages.
Scope: README, docs index, status/audit/handoff docs, setup/deployment links, migration docs.
Outcome: `docs/README.md` is now the docs map; obsolete context, Phase 1 runbook, and refactor-only docs were removed; stale absolute links and outdated `rtk` notes were corrected.
Verification: Markdown link/search checks and `git diff --check` were used for the doc-only cleanup.
Open notes: Keep future docs updates focused in the docs index, project status, missing-features, and code-audit surfaces instead of recreating duplicate context pages.

## 2026-12-26

Summary: Demo seed, Cloudflare support, People Operations modules, and access-rule fixes.
Scope: Migrations `20261226` to `20261228`, five new modules, leave, manpower, hosting config, QA audit.
Outcome: See `docs/commit-logs.md` and the People Operations section of `docs/db-schema.md`.
Verification: Build, hardening, and new specs passed locally; no real Supabase or Cloudflare run.
Open notes: See Open Gaps in `docs/project-status.md`.

Follow-up: `20261229_protect_own_performance.sql` blocks self-edits of KPI, score, assessment,
training, and related profile data. Pass `sync` to `saveEmployee()` so a user writes only what changed.

Second follow-up: `20261230_hr_edit_and_approval_rules.sql`. Leave balances are maintained by a
trigger on `leave_requests`; do not update them from the client on a decision.

## 2026-12-30

Summary: Completed blocks A to F of `docs/next-plan.md`.
Scope: UI, navigation, attendance, leave, documents, signatures, overtime, KPI access rules.
Outcome: Migrations `20261231` and `20270101` to `20270107`. New shared helpers: `lib/ui.js`
(loading, empty, error), `lib/format.js` (dates), `lib/sidePanel.js` (long forms),
`lib/responsive.js` (phone tables and filters), `modules/appNav.js` (title, Back, bottom bar).
Verification: Build, hardening, and Playwright passed on a local stack.
Open notes: See Open Gaps in `docs/project-status.md`.

