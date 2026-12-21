# Local development

[Project overview](../README.md) · [Architecture](architecture.md) · [Database](database.md) · [Security](security.md)

Run commands from the repository root; file paths below are relative to that
root unless explicitly stated otherwise.

## 1. Install and run

Use Node.js 26.10.0 (pinned in `.nvmrc`) and npm 12.2.0, matching Docker and CI.
Node.js 26 is currently the Current release, not LTS.

```sh
nvm install
nvm use
npm install --global npm@12.2.0
npm ci
cp .env.example .env.local
npm run dev
```

Open <http://localhost:3000>. Without Supabase configuration, the app shows setup
guidance and safe previews; authenticated group features require configuration.
Restart the dev server after changing environment variables.
If you do not use nvm, install the same Node.js version directly.

Type checking uses the native TypeScript 7 compiler. The `typescript` package
is temporarily aliased to the TypeScript 6 compatibility API because
typescript-eslint does not yet support TypeScript 7. Next.js also uses this
compatibility package for its own build check, so the build first runs the
TypeScript 7 type check separately. Remove the compatibility alias once its
tools support the TypeScript 7 API.

Available commands:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the local development server |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Check TypeScript without building |
| `npm run build` | Type-check and create a production build |
| `npm start` | Serve the production build |
| `npm run test:unit` | Run browserless unit tests in seconds, each within its 10 ms budget |
| `npm run test:e2e` | Run desktop Chromium, Android Chromium, and iPhone WebKit tests |
| `npm run test:smoke` | Run the deployment smoke subset |

For local browser tests, run `npx playwright install --with-deps chromium webkit` first.

Unit tests (`tests/unit/`) need no browser or server. They use a migrated PGlite
database that is built once and cached in `node_modules/.cache/openjury-test-db`,
with every test rolled back. A reporter prints the slowest tests and fails any
that take more than 10 ms × `UNIT_BUDGET_FACTOR` (3 by default, 5 in CI). Use
virtual clocks and in-memory stubs instead of waiting; the rules are in
[AGENTS.md](../AGENTS.md#testing-and-ci-speed). To see which CI jobs your branch
will run, use `node .github/scripts/ci-select.mjs origin/main`.
Playwright builds and starts the production server automatically.
Set `PLAYWRIGHT_BASE_URL` to test an already running container or deployment.
Tests cover navigation, health checks, and mocked authentication/group journeys.
They do not replace database policy tests or a real Supabase magic-link check.

## 2. Configure Supabase

Create a Supabase project and copy its project URL and **public anon key** into
`.env.local`:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-public-anon-key
```

These values are exposed to the browser. Never use a service-role key or secret
key in a `NEXT_PUBLIC_*` variable, and never commit `.env.local`.

`lib/supabase.ts` exports `getSupabase()`, a lazily initialized browser client.
Calling it without configuration produces a clear error; rendering public
shells does not require credentials. Authentication is browser-session based;
no private server-rendered data or server-side cookie session is implemented.

Enable the email provider in Supabase Auth. Set the Site URL to the deployed
origin and add exact allowed redirect URLs for each trusted environment, such
as `http://localhost:3000/dashboard` locally and your production
`https://<host>/dashboard`. The sign-in form sends a magic link returning to
`/dashboard`. For preview-safe links, set the **Magic Link**, **Confirm signup**,
and **Invite user** email templates in Supabase Auth to the contents of
`public/auth-email.html`. Set Site URL to the app origin without a trailing slash.
The template includes the Supabase sign-in code (`{{ .Token }}`) so recipients can
open the installed Home Screen app and enter it with the same email address.
The login view detects standalone display mode (including iOS's
`navigator.standalone`): installed apps show code entry and **Send sign-in code**
without the browser's introductory text; browser tabs show **Send sign-in link**
and no code entry. This is an authentication code, not a group invitation code.
The shared Supabase email template retains both the code and the preview-safe link:
email rendering cannot detect whether the recipient is using the installed app.
Updating the file in this repository does not update a hosted Supabase project:
copy it into all three hosted Auth email templates and configure Site URL,
allowed redirects, and production SMTP delivery there.
The template also links directly to the app with `{{ .TokenHash }}` in the URL fragment,
not to `{{ .ConfirmationURL }}` (which consumes the token on a GET).
The app calls `verifyOtp` only after the recipient selects **Continue to OpenJury**.
Fragments are not sent in HTTP requests or referrer headers. Gmail long-press
previews and email scanners can load the page without spending the token, even
when they execute JavaScript. The recipient can reopen the original email link.
Codes and links use the same Supabase Auth verification flow. Keep them single-use
and retain Supabase's normal expiration (one hour by default) and rate limits;
extending expiration alone does not fix premature consumption.
Previously sent links still use the old flow; request a fresh link after updating
the templates.
Configure production email delivery and rate limits in Supabase. Do not allow
untrusted preview origins against a production Auth project.

Google, Facebook, and GitHub login are optional. Set the runtime
`AUTH_*_ENABLED` flags in `.env.local` and configure the corresponding Supabase
providers, manual identity linking, and `/profile` redirect in addition to
`/dashboard`. Follow the [social login setup and account-linking checks](deployment.md#optional-google-facebook-and-github-login).
Use the same verified email to reuse an account automatically; for a different
provider email, sign in to the existing account and link it from Profile first.

Group invitation emails retain their dashboard links. With the server-only
`SUPABASE_SERVICE_ROLE_KEY` and the invitation SMTP settings configured, the API
also includes Supabase's generated `email_otp` in the plain-text email, addressed
only to the recipient. Both the code and token hash must be generated successfully
before sending; neither is returned to the inviting administrator or logged.
Use the invitation's email address when entering its code in the Home Screen app.
Without the service-role key, the invitation instead explains how to request a
sign-in code inside OpenJury with that address; the resulting Auth email requires
the configured templates above. Do not bypass Supabase's normal verification,
expiration, single-use protections, or sign-in email rate limits.

## 3. Apply the schema

In the Supabase dashboard SQL Editor, run
`supabase/migrations/01_initial_schema.sql` and then
`supabase/migrations/02_group_access.sql` and
`supabase/migrations/03_competition_setup.sql`,
`supabase/migrations/04_secure_submissions.sql`,
`supabase/migrations/05_transactional_lifecycle.sql`, and
`supabase/migrations/06_secure_ballots.sql` and
`supabase/migrations/07_admin_review_and_publication.sql`,
`supabase/migrations/08_realtime_notifications.sql`,
`supabase/migrations/09_group_management.sql`,
`supabase/migrations/10_competition_attendees.sql`,
`supabase/migrations/11_review_enhancements.sql`,
`supabase/migrations/12_roles_and_invites.sql`,
`supabase/migrations/13_disqualified_result_vote_count.sql`,
`supabase/migrations/14_published_result_media.sql`, and
`supabase/migrations/15_competition_details.sql`,
`supabase/migrations/16_competition_deletion.sql`,
`supabase/migrations/17_participant_voting.sql`,
`supabase/migrations/18_heic_submission_media.sql`,
`supabase/migrations/19_group_overview.sql`,
`supabase/migrations/20_member_display_names.sql`,
`supabase/migrations/21_competition_start_notifications.sql`,
`supabase/migrations/22_submission_upload_preflight.sql`, and
`supabase/migrations/23_my_overview.sql`,
`supabase/migrations/24_registered_email_invites.sql`, and
`supabase/migrations/25_prevent_self_voting.sql`,
`supabase/migrations/25_submission_photo_limit.sql`,
`supabase/migrations/26_own_entry_voting_gallery.sql`,
`supabase/migrations/27_absolute_point_scoring.sql`,
`supabase/migrations/27_text_submissions.sql`,
`supabase/migrations/28_draft_publication_schedule.sql`,
`supabase/migrations/28_reopen_competition_phases.sql`, and
`supabase/migrations/29_unconfirmed_email_invites.sql`, and
`supabase/migrations/30_admin_participation_progress.sql`, and
`supabase/migrations/31_platform_group_summary.sql`, and
`supabase/migrations/31_web_push.sql`, and
`supabase/migrations/32_android_web_push.sql`, and
`supabase/migrations/33_published_creator_email_fallback.sql`, and
`supabase/migrations/34_competition_reminders.sql`, once each, in
that order.
Self-hosted deployments apply them automatically and record each one.
They expect Supabase's `auth.users` table and API roles and are not intended
for a plain PostgreSQL database without that infrastructure. For existing
projects, apply only migrations not already applied, in sequence. Apply
migrations as the database owner, as in the SQL Editor: security-definer
functions run with their owner's permissions to perform the otherwise-denied
writes.
Migration 15 adds competition description/rules and admin-only metadata editing
in every phase; existing draft-save calls may omit the two new optional arguments.
Migration 16 adds an admin-only competition deletion RPC that preserves
disqualification audit records.
Migration 17 adds default-disabled participant voting, configurable by admins
while a competition is a draft. Participants still cannot vote on their own entry.
Migration 28 lets admins configure or clear the future results-publication time
while a competition is still a draft.
Migration 28 also lets admins reopen the previous competition phase; the affected
publication schedule is cleared when voting or review restarts.
Migration 18 adds HEIC/HEIF support for private submission media.
Migration 19 adds a read-only group overview RPC with member and competition counts.
Without it, groups still list but show no counts.
Migration 20 adds metadata names to the admin-only group member list.
Migration 31 extends the platform-admin group list with creator name/email,
creation time, and competition totals by lifecycle state. These details are
available without joining the group and remain restricted to platform admins.
Signed-in users can set or clear their optional name in the account menu.
The form updates only their own Supabase Auth `display_name` metadata; names
also appear in existing attendee and published-result projections.
Migration 21 adds optional competition-start emails. Notifications are skipped
by default; trusted servers need the [email configuration](deployment.md#optional-competition-start-emails)
before admins can opt in when opening submissions. The browser-only demo never sends emails.
Migration 31 adds optional web push subscriptions and a private competition-phase
outbox; migration 32 enables Android's FCM endpoints without changing ownership,
subscription limits, or private outbox access.
Follow the [web push configuration](deployment.md#optional-ios-and-android-web-push)
to enable delivery. Users opt in from Profile after installing OpenJury on the
iPhone/iPad Home Screen (iOS/iPadOS 16.4+). Ordinary iOS browser tabs cannot subscribe.
The service worker only displays notifications; it never caches authenticated
pages, API responses, or private media. The demo cannot subscribe or send pushes.
Android Chrome supports the same opt-in from both installed apps and browser tabs.
Migration 34 adds admin-triggered, state-aware web push reminders with persistent
competition/group cooldowns. These reminders never send email; see the
[web push configuration and limits](deployment.md#optional-ios-and-android-web-push).
The welcome page has English/Finnish step-by-step Home Screen installation guides
for both platforms; installed Android apps also use the existing sign-in code flow.
Migration 22 fixes photo upload authorization during Storage's preflight check,
before completed file-size metadata is available. Existing deployments must
apply it to resolve upload policy failures.
Migration 23 adds the home page's personal totals and per-competition next steps.
Without it, the home page still lists open competitions without totals or highlights.
Migration 27 switches result scoring to absolute category points and converts
existing published result snapshots.
The interface supports Finnish and English through `lib/i18n.tsx`. Finnish is the
default. Choose the language from the account menu; that explicit choice is stored
in the browser and always wins. Without one, a group's pages, its competitions and
its invite links use the group's language, which its admins set in Group settings
(migration 49); everywhere else uses Finnish. Server-sent emails are in Finnish and
English (`lib/email-text.ts`): group emails use the group's language, and the
account email code uses the language the app shows.
Browser tests save English as the visitor's choice in `tests/fixtures.ts`; use
`test.use({ savedLocale: null })` to test what a fresh visitor sees.
Translate interface labels and messages, not user-provided competition names,
descriptions, or rules.

Alternatively, with the Supabase CLI installed and Docker running, initialize a
local Supabase workspace with `supabase init`, then run `supabase start` and
`supabase db reset` from the repository root. The reset applies migrations and
**deletes existing local database data**. Use the local URL and anon key printed
by the CLI in `.env.local`. CLI workspace configuration is not included here.

See the [database model and lifecycle](database.md) and
[security prerequisites](security.md) before implementing database-backed features.
