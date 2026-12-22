<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Testing and CI speed

CI must stay fast: unit tests run on every code PR and browser tests only where a change can affect them. Keep it that way when adding tests or CI steps.

- **Unit tests** live in `tests/unit/` and run with `npm run test:unit` (`playwright.unit.config.ts`): no browser, no web server, no network, no real waiting. Anything needing a page or the running app is a browser test in `tests/*.spec.ts` (`npm run test:e2e`).
- **Each unit test must finish within 10 ms.** The duration-budget reporter (`tests/unit/support/duration-budget.ts`) reports the slowest tests and fails the run above budget × `UNIT_BUDGET_FACTOR` (3 locally, 5 in CI, where runner timing varies 2-3×). Measure with `npm run test:unit` before you push.
- Make tests fast; don't raise budgets:
  - Never sleep or wait on real timers. Replace `timers.sleep` from `lib/timers.ts` (and `Date.now`) with a virtual clock, and pass short timeouts in, as `tests/unit/competition-start-api.spec.ts` does.
  - Stub `fetch`, SMTP (`mailer.createTransport`) and push delivery (`pushSender.sendNotification`) in memory.
  - Database tests use the `db` fixture from `tests/unit/support/fixtures.ts`. It is a migrated PGlite database loaded once per worker; each test runs in a transaction that is rolled back. Never create a `PGlite` or replay migrations in a test.
  - Keep each database test to one behaviour with a small `seed()`. Warm up the PL/pgSQL functions it calls with `warmUp()` in `test.beforeAll`; worker fixtures and `beforeAll` don't count towards the budget.
- **Only when a test cannot be fast** (it spawns a process or must drive a real limit), annotate its budget with the reason: `test("…", { annotation: { type: "budget", description: "150ms: runs a workflow step in bash" } }, …)`. List the new exception in `docs/ci-cd.md`.
- A test whose time depends on the runner rather than our code (starting a process) may add a fixed failure limit, `"50ms, fail 1000ms: <reason>"`: it still warns above its budget but fails only above that limit. Don't use this for slow code.
- **CI selection.** `.github/scripts/ci-select.mjs` maps changed paths to jobs; its tests are in `tests/unit/ci-select.spec.js`.
  - When you add a top-level path or a new kind of file, add a rule and a test. Unknown paths run everything, which is safe but slow.
  - Preview the selection locally with `node .github/scripts/ci-select.mjs origin/main`.
- The required check is `checks`. It must fail unless every selected job succeeded and every unselected job was skipped. Never make a job `continue-on-error`, or use `paths` filters, to save time.
- Keep browser tests lean: prefer a unit test when no page is needed, and use web-first assertions instead of `waitForTimeout`. Only `@smoke` and `@mobile` tests run on the iPhone project, and only `@smoke` and `@android` tests on Android (which runs Chromium, like the desktop project). Tag a test `@android` only for Android-specific behaviour, and never tag a test `@smoke` unless it is safe to run against staging and production (deployment smoke tests run `--grep @smoke`). Replace real waits with `page.clock`.

## User-facing update notes

For each change, decide whether users need to know about it. Add a note to
`lib/whats-new.json` in the same PR for significant user-facing features,
improvements, or fixes. Skip routine maintenance, internal changes, and minor
polish unless they have a significant user-visible effect.

- Write concise English and Finnish titles and bodies describing the benefit
  to users, not implementation details. Never include private information,
  exploit details, or raw commit lists.
- Use a unique `YYYY-MM-DD-short-slug` ID and a valid `YYYY-MM-DD` date.
  Supply `en` and `fi` objects with `title` and `body`; titles must be at most
  120 characters and bodies at most 2000 characters. Put newest notes first.
- Default `notify` to `false`. Use `true` only for a major capability, a
  critical user-facing fix, or a change requiring user action. Do not send a
  notification for every deployment or require release tags.
- Never rename or reuse a published ID. Editing a published note or changing
  its `notify` flag will not resend a push; a genuinely new update needs a new
  entry. New subscribers do not receive old pushes.
- Run `npm run test:unit -- tests/unit/whats-new.spec.ts` after changing the
  manifest. Briefly explain the editorial decision in the PR description,
  including when no note is warranted.
