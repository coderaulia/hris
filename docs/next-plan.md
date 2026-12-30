# Next Plan: Missing Features and UI/UX

Written 2026-12-28 against `main` at `4ddf0bd`.

## How to run it

Seven blocks, in order. For each, start a Claude Code session and paste the prompt under the block.
UI foundation comes before new screens, so new screens are built once.

| Block | What | Needs you first? |
|---|---|---|
| A | Green baseline | No |
| A2 | Remove unused packages and code | No |
| B | UI foundation: theme, dialogs, motion, states | No |
| C | Finish half-built features | No |
| D | Build promised features | No |
| E | Navigation, mobile, screen-by-screen polish | No |
| F | Final check | No |

To run everything in one go on a day off, use this:

```
Read CLAUDE.md, docs/project-status.md and docs/next-plan.md.
Run blocks A, A2, B, C, D, E and F in order, following each block's scope and "Done when".
Follow "Rules for every block". Commit after each numbered item.
If something needs a decision not listed under "Defaults", skip that item,
write why under "Blocked" at the end of docs/next-plan.md, and continue.
Finish with a short report: done, skipped, and how each was checked.
```

## Rules for every block

- Work on the current branch. Commit locally. Do not push, merge or open a pull request.
- Never touch a real Supabase or Cloudflare project. Test against a local database.
- Database changes: additive migration plus rollback, added to the canonical chain.
- Stay with vanilla JS, Bootstrap and CSS. No new UI framework or animation library.
- After each block: `npm run build`, `npm run qa:hardening`, and the Playwright specs.
- Screenshots are for checking only. Do not add them to the repo.

## Defaults (change here if you disagree)

- Brand: keep the teal from company branding as the main colour, orange as a small accent only.
- Language: English interface, Indonesian leave and letter names as they are.
- Light theme only.
- Dates shown as `28 Dec 2026`.

## What is wrong with the UI today

Checked on the running demo as superadmin, manager and employee, desktop and 390px wide.

| Problem | Where |
|---|---|
| Page title stays "Dashboard" or "Assessment Records" when you switch views with the pill buttons | `src/main.js:867` (`setContentHeader` is not called from the pills) |
| On a phone, the title card and 12 pills fill most of the first screen | records tab |
| Dialogs use the library's default purple, unrelated to the app colours | `src/lib/notify.js`, `src/lib/swal.js` |
| Theme variables are default indigo and cyan while the screens show teal and orange | `src/styles/main.css:18` |
| Long forms (probation review) are squeezed into a popup | `src/modules/records/probationCore.js` |
| Menu shows internal labels: "Phase 3", "Core", "Governance", "Live" | `src/config/module-navigation.js:16-406` |
| Leave cards read "∞ / ∞ remaining" | `src/modules/leave.js:78` |
| Employees see "by EMP-0004" instead of a name | records table |
| Export, CSV and Excel buttons are yellow, green and blue with no meaning | directory, records |
| Clock In and Clock Out look faded with no hint what to do next | attendance |
| Tables scroll sideways on phones | records, directory |
| No loading placeholders, no reduced-motion support, no visible keyboard focus style | whole app |
| 148 inline styles, 37 one-line "No ..." empty states | `src/components`, `src/modules` |

## Block A: green baseline

1. CI: run the browser job on `ubuntu-24.04`; make the Laravel job run `composer test`. If Laravel
   tests then fail, fix or report each failure.
2. With HR approval required, stop managers writing approved KPI targets or definitions through the
   API (`employee_kpi_target_versions`, `kpi_definition_versions`, `kpi_definitions`).
3. Fix two broken actions: deleting a competency config (`src/modules/data/config.js:31` calls
   functions it never imports) and picking a plan in the headcount request form
   (`syncHeadcountFormFromPlan` in `src/modules/employees.js` is not exported).

**Done when:** a manager's direct "approved" write is refused, the manager request flow still works,
and both CI fixes are committed (CI itself only runs after you push).

```
Read CLAUDE.md, docs/project-status.md and docs/next-plan.md.
Do Block A. Follow "Rules for every block".
Prove item 2 by trying the write as eng.manager before and after.
```

## Block A2: cleanup

1. Remove `tailwindcss`, `@tailwindcss/vite` and `vite-plugin-compression`, then
   `public/.assetsignore`. Tailwind only acts as a CSS reset here, so add rules to `main.css` for
   what it did: no list bullets; images, video, canvas and iframes stay block and fit their box.
2. Delete `src/modules/data.js`, `src/modules/data/index.js` and `migrations/archive/`.
3. Remove unused imports, column constants and functions nothing calls. Keep the data functions
   Block C needs. `KPI_STATUS_CLASSES` is used by the dashboard charts.

**Done when:** build, checks and all specs pass, and screens look the same as before.

```
Read CLAUDE.md and docs/next-plan.md.
Do Block A2. Follow "Rules for every block".
Verify each removal with a search before deleting. Compare computed styles on every screen
before and after removing Tailwind.
```

## Block B: UI foundation

1. One set of design tokens (colour, spacing, radius, shadow, type scale) driven by company
   branding. Remove the unused indigo defaults and hardcoded hex colours.
2. Button hierarchy: one filled primary per screen, outlined secondary, red only for destructive.
3. Feedback rules, all in `notify.js`:
   - Toast: something saved. Offer "Undo" only where it is truly reversible.
   - Confirm dialog: names the thing and the result ("Delete Raka's training record?"), button says
     the verb ("Delete"), never "Yes".
   - Field errors appear next to the field, not in a popup.
   - Errors say what to do next, in plain words, with no database text.
4. Side panel for long forms (full screen on phones), with unsaved-changes warning and Escape.
5. Shared loading skeleton, empty state (with the next action) and error state (with Retry).
6. Motion: 120 to 200ms, only when the user causes a change: panel slide, dialog fade, button press,
   row removal, progress fill. No page-load fade-ins. All off under `prefers-reduced-motion`.
7. Visible focus ring, label for every icon-only button, 44px touch targets on phones.
8. Type: Manrope for text, tighter tracking on large headings, tabular numbers in tables.

**Done when:** every dialog and toast uses the theme, and the shared pieces are used on at least one
screen each.

```
Read CLAUDE.md, docs/coding-standards.md and docs/next-plan.md.
Do Block B. Follow "Rules for every block" and "Defaults".
Build shared pieces in src/lib and src/styles first, then apply each to one screen.
Check keyboard use and reduced motion.
```

## Block C: finish half-built features

1. **Attendance correction:** HR edits a punch with a required reason; the change is logged.
2. **Office locations:** add, edit, deactivate work sites (name, coordinates, radius), with "use my
   current location".
3. **Leave settings:** HR edits leave types and each person's yearly entitlement and carry-over.
4. **Team leave balances:** table per person and type, with filters and Excel export.
5. **Required attachment:** sick and special leave cannot be submitted without one, checked in the
   app and in the database. Types without a quota show "No limit", not "∞".

**Done when:** each has a spec covering the allowed role and one refused role.

```
Read CLAUDE.md, docs/db-schema.md and docs/next-plan.md.
Do Block C using the Block B components. Follow "Rules for every block".
Data functions for items 1, 2 and 4 already exist in src/modules/data; reuse them.
Add one spec per item.
```

## Block D: build promised features

1. Late flag in attendance (configurable start time and grace minutes) and a map link per punch.
2. Payroll import preview: show rows, errors and overwrites before saving.
3. Pickers for legal basis and sanctions from `hr_document_reference_options`.
4. Template version history with compare and restore.
5. Page-break control for long Indonesian contracts.
6. Drawn or typed signature, next to image upload.

**Done when:** each works end to end and has a spec.

```
Read CLAUDE.md, docs/hr-documents-enhancement-plan.md and docs/next-plan.md.
Do Block D one item at a time. Follow "Rules for every block".
Check PDF output for items 5 and 6 with a long contract.
Add one spec per item.
```

## Block E: navigation, mobile, screens

1. One navigation: grouped sidebar on desktop; on phones a bottom bar (Home, Attendance, Leave,
   Approvals, More) that shows only what the role can use. Remove the pill row and internal labels.
2. Page title and browser Back follow the current view.
3. Employee home: today's clock in/out, leave left, requests waiting, documents to sign.
4. Phones: tables become cards; filters go into a panel.
5. Screen pass, one commit each: login, dashboard, staff directory, records, attendance, leave,
   approvals, KPI input, assessment, probation and PIP, contracts, overtime, reviews, onboarding,
   documents, settings. For each: title, one primary action, the three states, names instead of IDs,
   date format, button colours.
6. Move long popup forms to the side panel.

**Done when:** no screen scrolls sideways at 390px, and each role can finish its main task on a phone.

```
Read CLAUDE.md, docs/architecture.md and docs/next-plan.md.
Do Block E. Follow "Rules for every block" and "Defaults".
Do navigation first and run all specs before the screen pass.
Keep every existing action reachable for each role.
```

## Block F: final check

1. Walk every screen as superadmin, HR, director, manager and employee, desktop and 390px.
2. Run the whole Playwright suite; update specs only where the interface changed on purpose.
3. Check against "looks generated": no default library colours, no emoji as icons, no filler copy,
   no invented numbers, long names and empty lists handled.
4. Update `docs/project-status.md`, `docs/commit-logs.md`, `README.md` and the stale "Planned" and
   "Coming Soon" labels.

```
Read CLAUDE.md and docs/next-plan.md.
Do Block F. Follow "Rules for every block".
Fix what you find, then report what is left with file and line.
```

## Not in this plan

These need your decision or an account first:

- **Email:** a Resend key, then deploy the `approval-notifications` function.
- **Real Supabase:** apply migrations `20261226` onward to staging.
- **WhatsApp alerts:** needs a provider account.
- **Multi-company:** large data model change; wait for real customers.
- **Laravel parity and the sales case study.**

## Blocked

No item was skipped for a missing decision. Open for you to decide:

- Should a signed signature be stamped into the PDF? Today it is stored beside the document and the
  PDF keeps an empty box.
