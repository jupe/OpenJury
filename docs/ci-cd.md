# CI/CD

[Project overview](../README.md) · [Automation](automation.md) · [Deployment](deployment.md)

## Delivery flow

```text
PR                    → select jobs from the changed paths, then in parallel:
                        lint + typecheck | unit tests | deployment checks |
                        Docker build + browser E2E — each only if needed
                       → optional clean dev preview in the same CI run
merge queue           → every job
PR closed or merged   → delete its dev preview, including volumes

main → same CI checks → publish the tested image to GHCR (no rebuild)
                     → optional staging deployment by image digest
                     → staging browser smoke tests through HTTPS ingress
                     → production approval (if configured)
                     → production deployment of the SAME digest + smoke tests
```

CI runs on GitHub-hosted runners, including fork PRs. It exercises the production
Docker image, not the Next.js development server. The stable required check is
`checks` in the `CI` workflow. PR image artifacts expire after three days; browser
reports after seven. Actions are commit-pinned and Dependabot proposes updates.
Browserless unit tests (`tests/unit/`) run in their own job without building the
app. Browser tests run against the production image: the full suite in Chromium,
and `@smoke` and `@mobile` tests on Android and iPhone, with four CI workers.
Production builds use Webpack because Turbopack currently breaks PGlite's WASM
initializer in the demo. On PRs, artifact uploads are best-effort when the
repository reaches GitHub's storage quota; this skips the optional preview if
its image artifact is unavailable. Main pushes publish the tested image directly
to GHCR after all tests pass; release promotion does not use Actions artifact
storage. Registry publication remains required, while browser report uploads
(including deployment smoke reports) are best-effort.

See [Change-aware CI](#change-aware-ci) for which jobs a pull request runs.
Previews are skipped when CI produces no tested image. Pushes to `main` still run
full CI and publish a tested image.

## Change-aware CI

The `Detect relevant changes` job compares the pull request's base revision
with the checked-out merge revision. It lists every changed path, with both
sides of renames, without a changed-file API limit. It then selects jobs with
`.github/scripts/ci-select.mjs`, whose rules are tested in
`tests/unit/ci-select.spec.js`. Its job summary shows each job and the paths
that selected it. Main pushes, the merge queue and manual runs always run
everything, and so does any path that no rule recognizes.

| Changed paths | Lint + type check | Unit | Deployment | Image + browser tests |
| --- | --- | --- | --- | --- |
| Root `*.md`, `docs/**/*.md`, `LICENSE`, `.gitignore` | – | – | – | – |
| `ci.yml`, `.github/actions/`, `ci-select.mjs`, npm manifests, `.nvmrc`, `Dockerfile.ci*`, unknown paths | ✓ | ✓ | ✓ | all projects |
| `app/`, `components/`, `public/`, CSS, `postcss.config.mjs` | ✓ | ✓ | – | all projects |
| Other `lib/`, `next.config.ts`, `tsconfig.json`, `Dockerfile`, `.dockerignore` | ✓ | ✓ | – | Chromium |
| `supabase/migrations/`, `lib/demo/` | ✓ | ✓ | – | smoke |
| Browser specs `tests/*.spec.ts` | ✓ | – | – | smoke + changed specs |
| `playwright.config.ts`, other browser-test files | ✓ | – | – | all projects |
| `tests/unit/`, `playwright.unit.config.ts`, other `.github/` | ✓ | ✓ | – | – |
| `supabase/tests/` | – | ✓ | – | – |
| `deploy/` | – | ✓ | ✓ | – |
| `eslint.config.mjs` | ✓ | – | – | – |

A pull request runs the union of its rows. The browser levels nest: *smoke* is
Chromium running `tests/application.spec.ts` (the `@smoke` tests and the
in-browser demo, which applies every migration) plus any browser spec the PR
changes. *Chromium* is the whole suite in Chromium. *All projects* adds Android
and iPhone, so only UI and layout changes (and main) pay for mobile emulation.
Spec paths reach Playwright only after matching a strict pattern.

The required `checks` job needs every job. It passes only when the selection
succeeded, every selected job succeeded, and every unselected job was skipped.
A failed, cancelled or missing selection, or a job that ran unselected, fails it.
Workflows are never filtered with `paths`, so the check is never left pending,
and no job uses `continue-on-error` to pass.

To preview a branch's selection locally: `node .github/scripts/ci-select.mjs origin/main`.

### Time budgets

- **Unit tests: 10 ms each.** `tests/unit/support/duration-budget.ts` warns
  about tests over budget and fails the run above budget × `UNIT_BUDGET_FACTOR`
  (5 in CI, where the same suite's timings vary 2–3× between runs, and 3 locally). It prints the 10 slowest tests, and in CI each
  over-budget test becomes an annotation on the pull request. A test's duration
  covers its body, test-scoped fixtures and `beforeEach`; the worker's database
  and `beforeAll` warm-up are excluded. Justified exceptions carry a
  `budget` annotation in code:
  - `automation.spec.js`: 50 ms, with a fixed failure limit of 1 s, for tests
    that run workflow shell steps in a bash child process (CI image
    preparation, the image key, image promotion, the `checks` gate). They
    usually take 15–40 ms and warn above 50 ms, so creep stays visible. Process
    start-up on a busy runner occasionally takes ten times that, which made
    budget × factor (250 ms) fail CI at random, so they fail only above 1 s.
  - `web-push-api.spec.ts`: 150 ms to drive the real 50-delivery drain cap.
  - `invite-registration-api.spec.ts`: 40 ms to drive the real 30-attempt rate limit.
  - `sql-scripts-database.spec.ts`: 100 ms per file to replay a whole
    `supabase/tests/*.sql` scenario, up to 600 lines of checks. Warm runs take
    10–60 ms locally; `participant_voting`, `competition_setup`,
    `admin_review_and_publication` and `transactional_lifecycle` are the
    slowest.
- **Browser tests:** a soft budget of 240 s for all projects and 150 s otherwise.
  Going over it adds a warning to the run, not a failure.
- **Jobs:** selection and `checks` 5 minutes; lint/type check, unit and
  deployment 10 minutes; image build and browser tests 30 minutes.

### How unit tests stay fast

Database tests share one migrated PGlite database per worker. Global setup builds
it once from the shim and migrations, and caches it in
`node_modules/.cache/openjury-test-db`, keyed by the SQL and the PGlite version;
CI restores it with `actions/cache`. Each test runs in a transaction that is
rolled back, so it costs one seed instead of a 3 s migration replay. Every call
is a single simple-protocol round trip in its own savepoint. Each test body also
runs once, rolled back, in `beforeAll`, so first-call catalog lookups and
PL/pgSQL compilation are paid before timing. API route tests stub `fetch`, SMTP
and push delivery, and warm the route once per worker. Waits go through
`lib/timers.ts`, which tests replace with a virtual clock.

Every `supabase/tests/*.sql` scenario runs as its own unit test in
`tests/unit/sql-scripts-database.spec.ts`, which finds them with `readdir`, so a
new file runs without changing the spec. Each file must start with `begin;`
(after comments) and end with `rollback;`; the spec drops those two lines and
runs the rest inside the test's rolled-back transaction, as the database owner.
The files stay plain psql scripts, so they also run against a real Supabase
database (see [database.md](database.md)).

### Measurements

Measured in December 2026 on GitHub-hosted `ubuntu-24.04` runners.

**Before:** one `Build and test` job ran everything for every non-documentation
pull request.
- Time to a green `checks` was 326–489 s, about 410 s typically, whether a PR
  touched the UI, a deployment file or a single test.
- The steps took:
  - CI image preparation: 118–134 s, always a rebuild, because unauthenticated
    pulls of the private images failed;
  - lint and type check: 11 s;
  - image build: 25–35 s;
  - browser tests in three projects: 152–202 s.
- The 160 browserless tests had a median of 6 ms and a maximum of 6.2 s, with
  65 tests over 10 ms. The four database scenarios each replayed every migration
  (4–6 s each), and SMTP pacing really slept (1.2 s).

**After** (PR #134; its own runs still rebuild the CI images, because it changes
the cache key):

| Pull request touches | Jobs | Time to `checks` |
| --- | --- | --- |
| Documentation only | none | ~15 s |
| Unit tests, automation scripts, other workflows | lint/type check + unit | ~50 s |
| `deploy/` | unit + deployment configuration | ~2 min (image rebuild) |
| App, UI, CI definition, dependencies | everything | 342 s with an image rebuild |

- Unit job: 25 s in total, 7 s of it the tests. 212 tests ran with a median of
  1 ms and a maximum of 70 ms (the annotated drain-cap test); 5 tests were over
  10 ms, the slowest at 17 ms, and none over the failure threshold.
- Lint/type check job: 35 s.
- Once main publishes images for the new key, every job that pulls them skips
  the ~2 minute rebuild. Only the download of uncached layers remains, which has
  not been measured yet.
- Pull requests whose changes are limited to `lib/` or migrations also skip the
  Android and iPhone projects.

## Prebuilt CI environment

`Prebuild CI images` publishes two targets from `Dockerfile.ci` to
`ghcr.io/jupe/openjury-ci`: `tools-<input-hash>` contains Node, the npm version
from `package.json`, locked application dependencies, Chromium, WebKit and their
OS libraries, ShellCheck, and Ansible; `dependencies-<input-hash>` contains the
Alpine dependencies used to build the production image. The separate dependency
target preserves compatibility with the Alpine production runtime.

Images rebuild on `main` when their inputs change, weekly to refresh base images
and OS packages, or through manual dispatch on `main`. Only that trusted workflow
publishes the cache; PR jobs never publish CI images. The key covers `.nvmrc`,
the lockfile, the installation-relevant `package.json` fields (dependencies,
overrides, engines, package manager and install hooks, but not other scripts), the
Ansible requirements, the image recipe and its dedicated
Docker ignore file, and the preparation action. No application source or secrets
are baked into these images.

CI signs in to GHCR with its job token before pulling, into a job-local Docker
configuration that is removed right after. Without signing in, pulls of the
private package failed and every run rebuilt both images (about 2 minutes). Making
the `openjury-ci` package public would also let fork PRs pull it. Run the
workflow manually after merging to warm the cache. CI and deployment smoke tests
pull matching inputs and run tools in disposable containers on GitHub-hosted
runners. They use the locally resolved image ID throughout each job; browser
containers use host networking to reach the production container's loopback port.
Dependencies are linked into the workspace only inside these tooling containers.
Normal cache hits require no Node, npm, application dependency, browser, OS
package, or Ansible installation.

A new dependency PR, first run, missing/private package, or registry outage falls
back to building the exact images locally; it never uses stale dependencies or
needs a write token. Only cache misses incur installation. Changing application
source alone reuses both images. Image pulls still transfer uncached layers on
fresh hosted runners.

The production Dockerfile accepts `DEPENDENCIES_IMAGE` so CI reuses the prebuilt
Alpine dependencies without another `npm ci`. A normal local `docker build .`
still installs from the lockfile itself. Neither path changes the runtime image
or release promotion of the tested image.

## Image promotion and previews

Main CI publishes `ghcr.io/jupe/openjury:ci-<run-id>` after tests pass. The run
tag remains usable when a partial CI retry reuses the successful build job.
Release accepts only a successful same-repository `main` push run, pulls that
run's image, verifies its revision label, and tags its digest as
`ghcr.io/jupe/openjury:sha-<commit>` without rebuilding. Deployments use
the immutable `ghcr.io/jupe/openjury@sha256:...` reference recorded in the Release
summary. Same-repository PRs may push only to the separate
`ghcr.io/jupe/openjury-preview` package (tagged `pr-<number>-<sha>`) so dev
previews pull just the changed layers; fork PRs get a read-only token and keep
using the image artifact. PR images are never written to the release package,
and their expired versions are pruned after the PR closes. Release verifies the source
revision and skips superseded main builds; deployment checks main again after
any approval wait. Releases are serialized across staging and production.
A failed staging deployment **or smoke test blocks production**.
GitHub artifact attestations are not used because they are unavailable for
user-owned private repositories. Promotion therefore trusts the successful
same-repository `main` CI run, its run-specific image tag, and the revision
label; it does not independently verify cryptographic build provenance.
CI also exercises the configured, signed-out navigation path on desktop and both
mobile browsers using mocked public configuration, even when the test container
otherwise runs in demo mode.

The optional `PR preview` job is part of the PR's `CI` workflow, so deployment
progress and approval appear alongside its checks. It calls trusted preview
orchestration pinned to an immutable commit, downloads the tested image from that same run, and
records a `dev` deployment against the PR head SHA (not the synthetic merge
commit), with the preview URL. The PR-specific description keeps deployment
cleanup scoped to that preview without creating one GitHub environment per PR.
The required `checks` job remains independent
of preview approval. Fork PRs still build and test, but skip deployment because
their read-only token cannot register deployments and they cannot access dev
secrets. A maintainer can move reviewed changes to a same-repository branch to
preview them.

## Automatic GHCR retention

`GHCR retention` runs daily at 03:41 UTC from `main`. Maintainers can also run it
on `main` using **Actions → GHCR retention → Run workflow**; manual runs default
to **dry run**, listing candidates without deleting anything. Disable that input
to reclaim space immediately according to the same retention policy.

| Package | Automatically removed | Always retained |
| --- | --- | --- |
| `openjury-ci` | Recognized old cache versions and untagged versions, after seven days without an update | Two newest versions of each target (`tools` and `dependencies`), recent versions, and unfamiliar tags |
| `openjury-preview` | Versions older than three days whose **every** tag belongs to a closed PR | All open-PR images, recent versions, untagged versions, and unfamiliar tags |
| `openjury` | Versions tagged **only** `ci-<run-id>`, after seven days without an update | Five newest CI versions, every promoted `sha-<commit>` release, recent versions, untagged versions, and unfamiliar tags |

The same preview sweep runs on PR closure even when `PREVIEW_CD_ENABLED` is off:
CI publishes same-repository PR images independently of preview deployment.
The daily sweep catches missed close events and images published after closure.
The three-day grace period matches the image-reference artifact lifetime.
Opening a PR again protects its images on the next state check.

Cleanup deletes **versions**, not individual tags: a digest shared by an open PR
or a release tag is protected. It paginates inventory, rechecks version metadata
and PR state before deletion, serializes cleanup runs, and never deletes entire
packages. At least the newest version of each package is retained, including when
all PRs are closed, to preserve package permissions/visibility and avoid GHCR's
last-version restriction. Permission/API errors fail the workflow rather than
triggering broader deletion.

The workflow uses `GITHUB_TOKEN` with `packages: write`; each package must grant
this repository Actions access with **admin** permission for version deletion.
Check the package's **Settings → Manage Actions access** if cleanup returns 403.
Missing/inaccessible packages (404) are logged and skipped. No PAT is needed.
GitHub may refuse deletion of heavily downloaded public versions; those require
maintainer intervention. Registry storage accounting may lag behind deletion.

Promoted release digests are intentionally **not age-pruned**: hosts deploy and
roll back by digest, and manual rollbacks are not tracked centrally. Age alone
cannot establish that a release is unused. This preserves existing deployment
and rollback behavior; release-history pruning requires an authoritative inventory
of deployed and rollback digests first.
Expired unpromoted CI images cannot be used for old Release retries; rerun full CI
on current `main` instead. Removed CI caches rebuild locally on demand using the
exact dependency inputs, so old branches and fork builds continue working.
Cache publication currently uses single-platform `docker build` images; before
switching to multi-platform indexes, extend retention to protect their untagged
child manifests.

## Enable merge protection first

In GitHub's ruleset/branch protection settings for `main`:

- Require a pull request, reviews, and the `checks` status check.
- Require branches to be up to date, or enable the merge queue (CI handles
  `merge_group` events).
- Prevent bypasses/direct pushes, and require review of workflow, Docker,
  deployment, and dependency changes by trusted maintainers.

Workflow files alone cannot enforce merge protection; these repository settings
must be applied by an administrator. CI is not filtered at the workflow trigger,
so documentation-only changes do not leave the required check pending; `checks`
alone is the required status, whichever jobs a change selects.

See [automation](automation.md) for optional reviewed minor-PR merging and
deployment notifications, and [deployment](deployment.md) for infrastructure,
environment flags, cleanup, and recovery.
