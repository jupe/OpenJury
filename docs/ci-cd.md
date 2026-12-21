# CI/CD

[Project overview](../README.md) · [Automation](automation.md) · [Deployment](deployment.md)

## Delivery flow

```text
PR                    → select jobs from the changed paths, then in parallel:
                        lint + typecheck | unit tests | deployment checks |
                        Docker build, then parallel browser E2E jobs — each only if needed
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
`@smoke` and `@mobile` tests on iPhone, and `@smoke` and `@android` tests on
Android, in parallel jobs with four Playwright workers each (see
[Parallel browser tests](#parallel-browser-tests)).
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
| `playwright.config.ts` | ✓ | ✓ | – | all projects |
| Other browser-test files | ✓ | – | – | all projects |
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

The required `checks` job needs every job except the PR preview image and
deployment. It passes only when the selection
succeeded, every selected job succeeded, and every unselected job was skipped.
A failed, cancelled or missing selection, or a job that ran unselected, fails it.
Workflows are never filtered with `paths`, so the check is never left pending,
and no job uses `continue-on-error` to pass.

To preview a branch's selection locally: `node .github/scripts/ci-select.mjs origin/main`.

### Parallel browser tests

The image build and the browser tests are separate jobs:

1. **Build the production image** prepares only the dependencies image, builds
   the image once and saves it to the Actions cache under a key for this run
   and attempt. It uses the cache rather than artifact storage, so a full
   artifact quota cannot block tests or main. `actions/cache/save` only warns
   when its upload fails, so the job then looks the key up again and fails
   unless that exact entry exists: "Re-run failed jobs" then retries this job
   too, instead of every consumer missing the key.
2. **Browser tests (…)** is a matrix with one job per shard, chosen by
   `browserShards()` in `ci-select.mjs`. Each job pulls the tools image,
   restores and loads the image, checks that its image ID matches the build,
   starts it, waits for its health check and runs its share of the tests.
   Each job uploads its own Playwright report,
   `playwright-report-<run-id>-<shard>`, and prints the container logs.
   `fail-fast` is off, so one failure doesn't cancel the other shards, and a
   re-run repeats only the failed shards.
3. **Publish the PR preview image** (pull requests only) runs alongside the
   browser tests. It loads the same cached image and, on same-repository PRs,
   pushes it to the preview package and uploads its digest reference. When
   that push fails, or on fork PRs, it uploads the image archive instead. Every
   step that touches the registry or artifact storage is best-effort, and the
   job is not part of `checks`, so preview publication never delays, skips or
   fails the tests. The `PR preview` deployment needs both this job and `checks`
   to succeed (with an explicit `!cancelled()`, because `checks` needs the
   skipped `publish` job), so it deploys only once every browser test passed.
4. **Publish tested main image** (main pushes only) needs the image and every
   test job. It loads the same cached image, checks its ID and revision label,
   and pushes `ci-<run-id>` for Release.

**Re-running after the cached image is gone.** Cache entries can be evicted
(after seven days unused, or earlier when the repository's cache is full), so a
"Re-run failed jobs" may find no image for the run. Pull request and merge
queue test jobs then rebuild the image from the same commit and test that,
with a warning; they publish nothing, so testing a rebuild is safe. A run that
publishes the image fails closed instead, with an error telling you to use
**Re-run all jobs**, because a rebuild is not byte-identical:

- On main pushes, the test jobs and `publish` stop: main publishes only the
  exact image its tests ran against.
- On pull requests that can deploy a preview (same repository and
  `PREVIEW_CD_ENABLED` is `true`, the `PR preview` job's own conditions), the
  test jobs stop too. Otherwise a retried shard would pass on a rebuild while
  `preview-image` had already published the original image, and the preview
  would deploy an image that shard never tested.
- `Publish the PR preview image` stops when its own restore misses. It never
  rebuilds, for the same reason: no test job would have tested that image.
  The job is not part of `checks`, so this only skips the preview.

"Re-run all jobs" builds, caches, tests and publishes a new image under the new
attempt's key; on pull requests it also republishes the preview image, so the
preview and the tests use the same image again. Fork PRs, PRs while previews
are disabled, and the merge queue keep the cheaper rebuild-and-retry.

| Selection | Parallel browser test jobs |
| --- | --- |
| all | `chromium 1/2`, `chromium 2/2`, `mobile 1/2`, `mobile 2/2` (Android and iPhone) |
| chromium | `chromium 1/2`, `chromium 2/2` |
| smoke | `smoke`, or `smoke 1/2` and `smoke 2/2` when the PR changes browser specs |

Chromium runs about twice as many tests as the two phones together, and
iPhone's WebKit takes about twice as long per test, so both halves are about
equally long. Splitting is done with Playwright's `--shard`, which divides the
tests evenly by count. Only one job builds the image (about 35 s), and every
test job tests exactly that image. The cost is a cache save and restore of
about 15 s.

`checks` treats the matrix as one job (`needs.test.result`), which is
`success` only when every shard passed. It requires the image and test jobs
exactly when browser tests are selected, and `publish` exactly on main pushes.

The Android project runs Chromium, like the desktop project. So it runs only the
deployment smoke tests (`@smoke`) and a few Android-specific checks tagged
`@android`: notification opt-in, denial and the unanswered-permission case,
the missing-push-API hint, phone sign-in controls, the in-app code sign-in,
photo upload from the camera or gallery, the four-tab phone navigation, and
voting from the competition page. These are Android checks that are not
`@smoke`, because deployment smoke tests run `--grep @smoke` against staging
and production, and they must stay safe to run there. iPhone (WebKit) still
runs every `@mobile` test.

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
- **Browser tests:** a soft budget per parallel job of 90 s for each Chromium
  or mobile shard and 150 s for the smoke job. Going over it adds a warning to
  the run, not a failure.
- **Jobs:** selection and `checks` 5 minutes; lint/type check, unit,
  deployment, preview image and main image publication 10 minutes; image build
  15 minutes; each browser test job 20 minutes.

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

**Parallel browser tests** (PR #167, a full run with every project):

- Before, one `Build and test` job took 6 min 43 s:
  - CI images: 66 s;
  - image build: 34 s;
  - 392 browser tests: 285 s.
- After, image build and browser tests took 4 min 26 s from start to finish:
  - `Build the production image` took 131 s: CI images 73 s, build 35 s,
    cache save 4 s and the preview image push 9 s.
  - The four test jobs ran in parallel and took 101–133 s each: tools image
    about 40 s, image restore and load about 10 s, then tests of 43–71 s
    (chromium 67 s and 43 s; mobile 56 s and 71 s, 305 tests in all).
  - The whole run, to a green `checks`, took 4 min 47 s.
- Main pushes add the publish job after the tests.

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
Docker ignore file, and the preparation action. The action's `tools` and
`dependencies` inputs choose which of the two images a job prepares; inputs
are not part of the key. No application source or secrets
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

Main CI publishes `ghcr.io/jupe/openjury:ci-<run-id>` from the `publish` job,
which runs only after every browser test job passed, and pushes the very image
they tested (its image ID is checked). The run tag remains usable when a
partial CI retry reuses the successful image and test jobs. If the cached image
was evicted before such a retry, `publish` fails and asks for "Re-run all jobs"
rather than publish an image the tests did not run against.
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
