# What's new and significant-update notifications

## Purpose and product decisions

Deliver curated user-facing change notes without GitHub releases, version tags,
or a notification for every deployment. Coding agents decide whether their
change deserves a note, and whether it is important enough for a push.

- A public **What's new** page contains noteworthy features, improvements, and
  fixes in English and Finnish.
- A header link shows an unread dot. Read state is local to the browser/device,
  not synced across accounts or devices.
- Most notes do not send a push. Especially important notes explicitly opt in.
- Existing push subscribers are eligible; do not request new notification
  permissions automatically or introduce email delivery.
- Production publication happens only after successful production smoke tests.
  Staging, previews, builds, and ordinary page views must not publish pushes.
- No admin editor, release tagging, automatic commit-log generation, or extra
  third-party service is needed.

## Handoff status

Last checked: 2026-12-21. The implementation is **partial and uncommitted** in
this worktree. Preserve it; do not assume the files exist on another branch or
in a fresh checkout. Inspect `git status --short` before continuing.

The previous session was denied permission to edit `AGENTS.md`, wire production
publication in `.github/workflows/deploy.yml`, and install missing browser
binaries. Those actions were not retried. This plan records the remaining work,
not permission to bypass those decisions. Obtain the necessary authorization
in the next session before attempting blocked actions.

### Implemented

| File | Responsibility |
| --- | --- |
| `lib/whats-new.json` | Bilingual curated manifest; initial note has `notify: false` |
| `lib/whats-new.ts` | Entry types, validation, date sorting, unread-ID comparison |
| `components/WhatsNew.tsx` | Public feed, header link, browser-local read state |
| `app/whats-new/page.tsx` | Public page route |
| `components/Layout.tsx` | Header entry point |
| `lib/i18n.tsx` | Finnish interface translations |
| `supabase/migrations/50_app_announcements.sql` | Publication ledger, durable outbox, service-only RPCs |
| `app/api/announcements/publish/route.ts` | Authenticated publication of the running image's manifest |
| `lib/web-push.ts` | Shared dispatcher authentication and announcement delivery |
| `app/api/push/dispatch/route.ts` | Announcement delivery after existing queues |
| `public/sw.js` | Allowlisted `/whats-new` notification destination |
| `docs/architecture.md` | Current behavior and missing production wiring |

Focused tests were added in `tests/unit/whats-new.spec.ts` and
`tests/unit/announcement-push-database.spec.ts`. Existing push API, worker,
CI-selection, and browser tests were extended. Some multi-behavior push tests
were split to preserve their duration budgets.

### Not implemented

- Agent editorial instructions in `AGENTS.md`.
- Automatic post-smoke production publication.
- Successful browser validation or a captured screenshot.
- Commit, pull request, production migration, or deployment.

## Manifest contract

The single editorial source is `lib/whats-new.json`, a JSON array:

```json
[
  {
    "id": "2026-12-21-short-description",
    "date": "2026-12-21",
    "notify": false,
    "en": {
      "title": "Short user-facing title",
      "body": "What improved and what the user can do."
    },
    "fi": {
      "title": "Lyhyt käyttäjälle suunnattu otsikko",
      "body": "Mikä parani ja mitä käyttäjä voi tehdä."
    }
  }
]
```

IDs are unique and immutable after publication. Dates must be real ISO calendar
dates. Titles are limited to 120 characters and bodies to 2000 characters.
Bodies are plain text rendered by React, not HTML or arbitrary Markdown.
Keep newest entries first; display also sorts by date.

There is no scheduled publication: `date` is a display date, not a future
activation time. Do not merge notes for capabilities not yet available.

Every manifest entry is visible when its app image is served. Smoke-test gating
controls push publication, not visibility of the page's bundled content.

## Agent editorial policy to add

Add a narrowly scoped **User-facing update notes** section to `AGENTS.md` once
authorized. Preserve all existing instructions, including the Next.js block.
The section should require agents to:

1. Assess every change for a meaningful user-visible effect.
2. Update `lib/whats-new.json` in the same PR for significant capabilities,
   meaningful UX improvements, and fixes users are likely to have encountered.
3. Skip internal refactors, dependency maintenance, CI/deployment changes, minor
   polish, and internal-only fixes unless their user impact is significant.
4. Write concise English and Finnish titles and bodies describing user benefit,
   not implementation details. Group related changes rather than creating noise.
5. Default `notify` to `false`; use `true` only for a major capability, a critical
   user-facing fix, or a change requiring user action.
6. Never include private information, exploit details, or raw commit/PR lists.
7. Preserve published IDs. Editing text or changing `notify` must not be used to
   resend notifications. A genuinely new follow-up warrants its own note.
8. Run the focused manifest tests and briefly state the editorial decision in
   the PR description, including when a note is not warranted.

Agents make this decision without asking for release tags or treating every
deployment as an announcement.

## Publication and delivery design

### Flow

```text
agent changes code and optionally updates manifest
  -> PR checks
  -> immutable tested image
  -> staging deployment and smoke tests
  -> production deployment and smoke tests
  -> production-only publication hook [MISSING]
  -> POST /api/announcements/publish
  -> publication ledger + subscriber snapshot in one transaction per ID
  -> existing minute-based push dispatcher
  -> subscribed devices open /whats-new
```

The endpoint accepts no content from its request body. It publishes only entries
bundled in the running image. Authentication uses the existing
`WEB_PUSH_DISPATCH_SECRET`; database access uses existing service-role backend
configuration. Regular app sessions cannot publish or inspect delivery data.

`publish_app_announcement` inserts the ID with `ON CONFLICT DO NOTHING`. Only
the first insertion queues existing device subscriptions, and only for
`notify: true`. Notes with `notify: false` are also recorded, so changing their
flag later cannot unexpectedly notify everyone.

Each entry is independently transactional. A partially failed publication can
be retried safely. New subscribers receive no historic pushes. Redeployment,
text edits, and rollbacks do not requeue published IDs.

Delivery follows existing push conventions: leased claims, subscription revision
checks, bounded time/count budgets, retry backoff, and pruning of expired
endpoints. Competition and membership pushes retain priority. Announcement
pushes use the subscription's language and a stable tag per announcement.
This is at-least-once delivery: a crash after provider acceptance can repeat a
push; a stable tag is not an exactly-once guarantee.

### Remaining deployment hook

After authorization, extend `.github/workflows/deploy.yml` with a production-only
job that depends on both successful `deploy` and `smoke` jobs.

- Reuse the production self-hosted runner and production environment.
- Keep permissions minimal and set a short timeout.
- Verify that the target running app is the expected deployed revision before
  calling publication. Do not publish from an image that replaced it meanwhile.
- Prefer invoking the endpoint inside the verified running app container so
  existing runtime configuration also works for self-hosted Supabase.
- Never print credentials or place them in command arguments, workflow output,
  committed configuration, or logs. Do not copy agent-runtime credentials to CI.
- Fail explicitly if required configuration or publication is unavailable; do
  not use `continue-on-error` or a success-shaped fallback.
- Retrying this job must be safe and must not require rebuilding the image.
- Do not connect this behavior to the unrelated feedback-reporter notification
  flag or require push delivery itself to finish within the deployment job.

Add focused workflow assertions using existing deployment-test conventions.
Do not actually deploy or send live notifications merely to validate the hook.
Once wired, remove the "not yet wired" warning from `docs/architecture.md`.

## Database rollout

Apply migration `50_app_announcements.sql` before running the new dispatcher
code against an existing hosted database. Confirm the self-hosted migration
path includes it through the repository's normal deployment process.

The migration creates:

- `app_announcements`: stable publication IDs and localized push-title snapshots.
- `announcement_push_outbox`: unique announcement/subscription pairs and leases.
- Service-only publication, claim, claim-validation, acknowledgment, and
  completion RPCs. Tables are protected by RLS and direct access is revoked.

Do not run the migration against production as part of this coding handoff.
First complete tests and follow the normal reviewed rollout process.

## Validation evidence and remaining checks

The previous session completed:

- 54 focused unit tests, including their duration-budget check.
- Production build, typecheck, targeted lint, and `git diff --check`.
- Direct diff review and a local credential-pattern check.

These are historical results, not a substitute for checking the next agent's
changes. Dedicated review, CodeQL, and secret-scanning tools were unavailable;
do not describe them as passed.

Browser execution failed because Playwright binaries were missing. Browser
installation was denied. An earlier browser attempt also collided with a
concurrent build; do not run two Next.js builds in the same worktree.

### Suggested commands

Use the repository's installed toolchain and dependency policy. Restore missing
dependencies only after an actual missing-dependency failure. Read applicable
Next.js guides in `node_modules/next/dist/docs/` before writing Next.js code.

```bash
npm run test:unit -- tests/unit/whats-new.spec.ts tests/unit/announcement-push-database.spec.ts tests/unit/web-push-api.spec.ts tests/unit/push-worker.spec.ts tests/unit/ci-select.spec.js
npm run typecheck
npm run lint
npm run build
git diff --check
```

Run browser tests separately, with available or authorized browser binaries:

```bash
npm run test:e2e -- tests/application.spec.ts --grep "What's new"
```

The added browser test is marked `@mobile`, so it should exercise Chromium,
Android, and iPhone projects. Inspect the header on narrow screens in both
languages: the additional text link must not cause wrapping or horizontal
overflow with the account control present.

Verify:

- The page works signed out and in demo mode.
- Unread state clears on opening the page, survives reload, and updates in
  another tab. Storage-disabled sessions remain usable.
- English and Finnish notes, labels, and dates render correctly.
- Publication auth rejects ordinary users and ignores supplied content.
- Quiet notes queue nothing; duplicate publication queues nothing more.
- New subscribers receive no old notifications.
- Transient failures retry; expired endpoints are removed; stale claims cannot
  delete refreshed subscriptions.
- Worker notification clicks allow `/whats-new` and reject unsafe destinations.
- Production publication runs only after successful production smoke tests.
- Missing configuration and failed publication are visible failures.

Database tests must use `databaseTests()` with only the `db` fixture. Keep each
test small and within repository duration limits; do not raise budgets. Browser
checks belong in browser specs, not unit tests.

## Completion checklist

- [ ] Inspect and preserve the existing partial implementation.
- [ ] Obtain authorization for previously denied actions.
- [ ] Add the narrowly scoped editorial rules to `AGENTS.md`.
- [ ] Add and test the production-only post-smoke publication hook.
- [ ] Update architecture documentation to reflect the completed hook.
- [ ] Run focused unit tests and static/build checks after final edits.
- [ ] Complete browser checks, including mobile header layout and read state.
- [ ] Run available review and secret-scanning checks; report unavailable checks.
- [ ] If opening a PR, follow its template and include a Copilot-captured
      screenshot according to the user's existing preference.
- [ ] Report any remaining blockers explicitly. Do not claim automatic
      publication or agent instructions are complete until they are implemented.
