import { expect, test } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { assessDiff, hasRequiredProtection, latestReviews, mergeMinorPRs } from "../../.github/scripts/minor-pr.mjs";
import { notifyDeployment } from "../../.github/scripts/deployment-feedback.mjs";

const repo = { owner: "jupe", repo: "OpenJury" };
const fullName = "jupe/OpenJury";
const sha = "a".repeat(40);
const context = { repo, serverUrl: "https://github.com", runId: 123 };
const core = { info() {}, warning() {} };
// These tests run real workflow shell steps in bash, with docker stubbed out.
// They usually take 15-40 ms and warn above 50 ms, so creep stays visible. But
// starting a process on a busy CI runner occasionally takes 10x that (361 ms
// seen once) for reasons outside our code, so they fail only above 1 s.
const shell = { annotation: { type: "budget", description: "50ms, fail 1000ms: runs a workflow step in a bash child process" } };

for (const [cacheHit, tools, dependencies, rebuild, pulls, builds] of [
  ["true", "true", "true", "false", 2, 0],
  ["false", "true", "true", "false", 2, 2],
  ["true", "true", "false", "false", 1, 0],
  ["true", "true", "true", "true", 0, 2],
  // The image job prepares only the dependencies it builds from.
  ["true", "false", "true", "false", 1, 0],
  ["false", "false", "true", "false", 1, 1],
]) {
  test(`CI image preparation: hit=${cacheHit}, tools=${tools}, dependencies=${dependencies}, rebuild=${rebuild}`, shell, () => {
    const directory = mkdtempSync(join(tmpdir(), "openjury-ci-images-"));
    const output = join(directory, "output");
    const log = join(directory, "docker.log");
    const action = readFileSync(resolve(".github/actions/ci-images/action.yml"), "utf8");
    const script = action.split("run: |")[1];
    try {
      execFileSync("bash", ["-e", "-c", `
        docker() {
          printf '%s\\n' "$*" >> "$DOCKER_LOG"
          case "$1" in
            pull) test "$CACHE_HIT" = true ;;
            image) printf 'sha256:%064d\\n' 1 ;;
            build|tag) return 0 ;;
            *) return 1 ;;
          esac
        }
        export -f docker
        ${script}
      `], {
        env: {
          ...process.env,
          GITHUB_REPOSITORY: fullName,
          GITHUB_OUTPUT: output,
          DOCKER_LOG: log,
          CACHE_HIT: cacheHit,
          INCLUDE_TOOLS: tools,
          INCLUDE_DEPENDENCIES: dependencies,
          REBUILD: rebuild,
          PREPARE_WORKSPACE: "false",
        },
      });
      const commands = readFileSync(log, "utf8");
      expect(commands.match(/^pull /gm) || []).toHaveLength(pulls);
      expect(commands.match(/^build /gm) || []).toHaveLength(builds);
      expect(commands).not.toMatch(/^push /m);
      const outputs = readFileSync(output, "utf8");
      if (tools === "true") {
        expect(outputs).toMatch(/^tools=sha256:[a-f0-9]{64}$/m);
        expect(outputs).toMatch(/^tools-tag=ghcr.io\/jupe\/openjury-ci:tools-[a-f0-9]{64}$/m);
      } else {
        expect(commands).not.toContain(":tools-");
        expect(outputs).not.toMatch(/^tools/m);
      }
      expect(outputs.includes("dependencies=openjury-ci-dependencies:")).toBe(dependencies === "true");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("the CI image key ignores package.json scripts that installation never runs", shell, () => {
  const action = readFileSync(resolve(".github/actions/ci-images/action.yml"), "utf8");
  const keyScript = action.split("run: |")[1].split("registry=")[0];
  const directory = mkdtempSync(join(tmpdir(), "openjury-ci-key-"));
  try {
    for (const file of [".nvmrc", "package-lock.json", "deploy/proxmox/requirements.txt", "Dockerfile.ci",
      "Dockerfile.ci.dockerignore", ".github/actions/ci-images/action.yml"]) {
      mkdirSync(join(directory, file, ".."), { recursive: true });
      cpSync(file, join(directory, file));
    }
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    const variants = [
      manifest,
      { ...manifest, scripts: { ...manifest.scripts, "test:new": "playwright test" } },
      { ...manifest, devDependencies: { ...manifest.devDependencies, "left-pad": "1.3.0" } },
      { ...manifest, scripts: { ...manifest.scripts, postinstall: "node setup.js" } },
    ];
    const script = variants.map((variant, index) => `cp package-${index}.json package.json\n${keyScript}\necho "$key"`).join("\n");
    variants.forEach((variant, index) => writeFileSync(join(directory, `package-${index}.json`), JSON.stringify(variant)));
    const keys = execFileSync("bash", ["-e", "-c", script], { cwd: directory, encoding: "utf8" }).trim().split("\n");
    expect(keys).toHaveLength(4);
    expect(keys.every((key) => /^[a-f0-9]{64}$/.test(key))).toBe(true);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set([keys[0], keys[2], keys[3]]).size).toBe(3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function workflowJob(workflow, name) {
  return workflow.split(`\n  ${name}:\n`)[1].split(/\n  [a-z-]+:\n/)[0];
}

test("CI and deployment smoke tests reuse tools without installing packages on cache hits", () => {
  const deploy = readFileSync(resolve(".github/workflows/deploy.yml"), "utf8");
  const ci = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  // Browser tests and deployment checks run in the prebuilt tools image.
  for (const job of [deploy, workflowJob(ci, "image"), workflowJob(ci, "test"), workflowJob(ci, "deploy")]) {
    expect(job).toContain("uses: ./.github/actions/ci-images");
    expect(job).not.toMatch(/setup-node|npm install|npm ci|playwright install|pipx run/);
  }
  expect(deploy).toContain("--env PLAYWRIGHT_BASE_URL");
  expect(workflowJob(ci, "test")).toContain("--env PLAYWRIGHT_BASE_URL");
  // The prebuilt images are private: pulls must be signed in, or every job rebuilds them.
  for (const name of ["image", "test", "deploy"]) {
    const job = workflowJob(ci, name);
    const signIn = workflowStep(job, "Sign in to read prebuilt CI images");
    expect(signIn).toContain("DOCKER_CONFIG: ${{ runner.temp }}/ci-images-auth");
    expect(signIn).toContain("--password-stdin");
    expect(workflowStep(job, "Prepare prebuilt CI images")).toContain("DOCKER_CONFIG: ${{ runner.temp }}/ci-images-auth");
    const signOut = workflowStep(job, "Sign out of the image registry");
    expect(signOut).toContain("if: always()");
    expect(signOut).toContain('rm -rf "$DOCKER_CONFIG"');
    // Signed out before the pull request's code is built (the deploy job builds nothing).
    expect(job.indexOf("Sign out of the image registry")).toBeLessThan(job.indexOf("Build production image") >>> 0);
    expect(job.indexOf("Sign out of the image registry"))
      .toBeLessThan(job.indexOf("Rebuild the production image after a cache miss") >>> 0);
  }
  // The image job needs only the dependencies image; the test jobs need tools, and
  // dependencies only to rebuild after a cache miss.
  expect(workflowStep(workflowJob(ci, "image"), "Prepare prebuilt CI images")).toContain("tools: 'false'");
  const testImages = workflowStep(workflowJob(ci, "test"), "Prepare prebuilt CI images");
  expect(testImages).not.toContain("tools:");
  expect(testImages).toContain("dependencies: ${{ steps.restore.outputs.cache-hit != 'true' }}");
  // Browserless jobs install the locked dependencies from the npm cache instead.
  for (const name of ["static", "unit"]) {
    const job = workflowJob(ci, name);
    expect(job).toContain("cache: npm");
    expect(job).toContain("npm ci --no-audit --no-fund");
    expect(job).not.toMatch(/npm install (?!--global)|playwright install|pipx run|ci-images/);
  }
  const publisher = readFileSync(resolve(".github/workflows/ci-images.yml"), "utf8");
  expect(publisher).toContain("if: github.ref == 'refs/heads/main'");
  expect(publisher).not.toMatch(/pull_request/);
  const dockerfile = readFileSync(resolve("Dockerfile"), "utf8");
  expect(dockerfile).toContain("ARG DEPENDENCIES_IMAGE=dependencies");
  expect(dockerfile).toContain("FROM ${DEPENDENCIES_IMAGE} AS builder");
  expect(dockerfile).toContain("FROM node AS runner");
});

function workflowStep(workflow, name) {
  return workflow.split(`- name: ${name}\n`)[1].split(/\n(?:      - |  [a-z])/)[0];
}

test("main release handoff does not depend on artifact storage or bypass checks", () => {
  const ci = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  const publish = workflowStep(ci, "Publish tested main image");
  expect(publish).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'");
  expect(publish).not.toContain("continue-on-error");
  expect(ci.indexOf("- name: Test production image")).toBeLessThan(ci.indexOf("- name: Publish tested main image"));
  expect(ci).not.toContain("actions/attest");
  expect(ci).not.toContain("attestations:");
  // Preview publication runs only for pull requests, beside the test jobs rather than before them.
  const previewImage = workflowJob(ci, "preview-image");
  expect(previewImage).toContain("needs: image\n");
  expect(previewImage).toContain("if: github.event_name == 'pull_request'\n");
  expect(workflowJob(ci, "test")).toContain("needs: [changes, image]");
  expect(workflowJob(ci, "image")).not.toMatch(/docker push|upload-artifact|packages: write/);
  // A failed preview push falls back to the image archive instead of failing the job.
  expect(workflowStep(previewImage, "Publish PR image for the dev preview")).toContain("continue-on-error: true");
  const upload = workflowStep(previewImage, "Upload tested image");
  expect(upload).toContain("if: steps.preview-image.outcome != 'success'");
  expect(upload).toContain("continue-on-error: true");
  // Main publishes only after every browser test job passed, from the Actions cache, never artifacts.
  const publisher = workflowJob(ci, "publish");
  expect(publisher).toContain("needs: [image, test]");
  expect(publisher).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n");
  expect(publisher).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)|continue-on-error|download-artifact|docker build/);
  expect(publisher.indexOf("- name: Restore the tested image")).toBeLessThan(publisher.indexOf("- name: Publish tested main image"));
  // Every consumer loads exactly the image the image job built, from the cache entry of its run attempt.
  for (const [job, step] of [["test", "Restore the production image"], ["publish", "Restore the tested image"],
    ["preview-image", "Restore the tested image"]]) {
    const restore = workflowStep(workflowJob(ci, job), step);
    expect(restore).toContain("uses: actions/cache/restore@");
    expect(restore).toContain("key: ${{ needs.image.outputs.cache-key }}");
    expect(workflowJob(ci, job)).toContain('[[ "$(docker image inspect openjury:ci --format \'{{.Id}}\')" == "$IMAGE_ID" ]]');
    expect(workflowJob(ci, job)).toContain("IMAGE_ID: ${{ needs.image.outputs.id }}");
  }
  expect(previewImage).not.toContain("docker build");
  // After a cache eviction, publish and the preview image fail closed with a
  // "Re-run all jobs" hint rather than publish an untested rebuild.
  for (const job of [publisher, previewImage]) {
    expect(workflowStep(job, "Restore the tested image")).not.toContain("fail-on-cache-miss");
    expect(workflowStep(job, "Restore the tested image")).toContain("id: restore");
    const gone = workflowStep(job, "Stop when the tested image is gone");
    expect(gone).toContain("if: steps.restore.outputs.cache-hit != 'true'");
    expect(gone).toContain("Re-run all jobs");
    expect(gone).toContain("exit 1");
    expect(job.indexOf("Stop when the tested image is gone")).toBeLessThan(job.indexOf("- name: Load the tested image"));
  }
  // A test job rebuilds the same commit after a miss, except when the run publishes
  // the image: main, and PRs whose preview deploys the image `preview-image` published.
  const tester = workflowJob(ci, "test");
  expect(workflowStep(tester, "Restore the production image")).not.toContain("fail-on-cache-miss");
  const publishedMiss = workflowStep(tester, "Stop on a cache miss when the run publishes the image");
  expect(publishedMiss).toContain("steps.restore.outputs.cache-hit != 'true' && (github.event_name == 'push' ||");
  // The same conditions as the `preview` job's, so every PR that can deploy a preview fails closed.
  expect(publishedMiss).toContain("(github.event_name == 'pull_request' && vars.PREVIEW_CD_ENABLED == 'true' &&");
  expect(publishedMiss).toContain("github.event.pull_request.head.repo.full_name == github.repository))");
  expect(publishedMiss).toContain("Re-run all jobs");
  expect(publishedMiss).toContain("exit 1");
  const preview = workflowJob(ci, "preview");
  expect(preview).toContain("vars.PREVIEW_CD_ENABLED == 'true' &&");
  expect(preview).toContain("github.event.pull_request.head.repo.full_name == github.repository &&");
  expect(tester.indexOf("Stop on a cache miss when the run publishes the image"))
    .toBeLessThan(tester.indexOf("- name: Prepare prebuilt CI images"));
  const rebuild = workflowStep(tester, "Rebuild the production image after a cache miss");
  expect(rebuild).toContain("if: steps.restore.outputs.cache-hit != 'true'");
  expect(rebuild).toContain('--label "org.opencontainers.image.revision=${{ github.sha }}"');
  expect(workflowStep(tester, "Load the production image")).toContain("if: steps.restore.outputs.cache-hit == 'true'");
  expect(workflowStep(ci, "Cache image for the test jobs")).toContain("key: ${{ steps.save.outputs.cache-key }}");
  // cache/save only warns on failure, so the image job fails unless the exact entry exists.
  const imageJob = workflowJob(ci, "image");
  const lookup = workflowStep(imageJob, "Look up the cached image");
  expect(lookup).toContain("uses: actions/cache/restore@");
  expect(lookup).toContain("key: ${{ steps.save.outputs.cache-key }}");
  expect(lookup).toContain("lookup-only: true");
  expect(lookup).not.toContain("restore-keys");
  const required = workflowStep(imageJob, "Require the cached image");
  expect(required).toContain("if: steps.cached.outputs.cache-hit != 'true'");
  expect(required).toContain("exit 1");
  expect(imageJob.indexOf("- name: Cache image for the test jobs")).toBeLessThan(imageJob.indexOf("- name: Look up the cached image"));
  expect(workflowStep(ci, "Save image for the test jobs")).toContain("openjury-image-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT");
  const release = readFileSync(resolve(".github/workflows/release.yml"), "utf8");
  expect(release).not.toMatch(/download-artifact|docker (build|load)|release-image/);
  expect(release).toContain("github.event.workflow_run.conclusion == 'success'");
  expect(release).toContain("github.event.workflow_run.event == 'push'");
  expect(release).toContain("github.event.workflow_run.head_repository.full_name == github.repository");
  expect(release).toContain("CI_RUN_ID: ${{ github.event.workflow_run.id }}");
  expect(release).not.toContain("gh attestation");
  expect(release).not.toContain("attestations:");
  expect(publish).not.toContain("GITHUB_RUN_ATTEMPT");
  expect(release).not.toContain("workflow_run.run_attempt");
  expect(release).toContain("if: steps.current.outputs.current == 'true'");
  expect(release).toContain("data.commit.sha === context.payload.workflow_run.head_sha");
  expect(release).toContain("needs.staging.result == 'success' && vars.CD_ENABLED == 'true'");
  const deploy = readFileSync(resolve(".github/workflows/deploy.yml"), "utf8");
  expect(workflowStep(deploy, "Upload smoke report")).toContain("continue-on-error: true");
  expect(workflowStep(deploy, "Smoke test through the public ingress")).not.toContain("continue-on-error");
});

for (const workflow of ["ci.yml", "release.yml"]) {
  for (const failure of ["", "revision", "pull", "push", "digest"]) {
    if (workflow === "ci.yml" && failure === "pull") continue;
    test(`${workflow} tested image promotion fails closed: ${failure || "success"}`, shell, () => {
      const directory = mkdtempSync(join(tmpdir(), "openjury-release-"));
      const output = join(directory, "output");
      const log = join(directory, "docker.log");
      const digest = `ghcr.io/jupe/openjury@sha256:${"b".repeat(64)}`;
      const source = "ghcr.io/jupe/openjury:ci-123";
      const text = readFileSync(resolve(".github/workflows", workflow), "utf8");
      const step = workflowStep(text, workflow === "ci.yml"
        ? "Publish tested main image" : "Publish the tested image, without rebuilding");
      const script = step.split("run: |")[1];
      try {
        const run = () => execFileSync("bash", ["-e", "-c", `
          docker() {
            printf '%s\\n' "$*" >> "$DOCKER_LOG"
            case "$1" in
              login) cat >/dev/null ;;
              logout|tag) return 0 ;;
              pull|push) test "$FAILURE" != "$1" ;;
              image)
                if [[ "$*" == *RepoDigests* ]]; then
                  if [[ "$FAILURE" == digest ]]; then printf 'ghcr.io/other/image@sha256:invalid\\n';
                  else printf '%s\\n' "$EXPECTED_DIGEST"; fi
                elif [[ "$FAILURE" == revision ]]; then printf 'wrong-revision\\n';
                else printf '%s\\n' "$REVISION"; fi ;;
              *) return 1 ;;
            esac
          }
          export -f docker
          ${script}
        `], {
          env: {
            ...process.env,
            GITHUB_REPOSITORY: fullName,
            GITHUB_SHA: sha,
            GITHUB_RUN_ID: "123",
            GITHUB_RUN_ATTEMPT: "2",
            CI_RUN_ID: "123",
            REVISION: sha,
            GITHUB_ACTOR: "test",
            GH_TOKEN: "test-only",
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: join(directory, "summary"),
            DOCKER_CONFIG: join(directory, "auth"),
            DOCKER_LOG: log,
            FAILURE: failure,
            EXPECTED_DIGEST: digest,
          },
        });
        if (failure) expect(run).toThrow();
        else expect(run).not.toThrow();
        const commands = readFileSync(log, "utf8");
        expect(commands).not.toMatch(/^(build|load|save) /m);
        if (!failure) {
          if (workflow === "ci.yml") {
            expect(commands).toContain(`tag openjury:ci ${source}`);
            expect(commands).toContain(`push ${source}`);
            expect(readFileSync(output, "utf8")).toBe(`name=ghcr.io/jupe/openjury\ndigest=sha256:${"b".repeat(64)}\n`);
          } else {
            expect(commands).toContain(`pull ${source}`);
            expect(commands).toContain(`image inspect ${digest}`);
            expect(commands).toContain(`tag ${digest} ghcr.io/jupe/openjury:sha-${sha}`);
            expect(commands).not.toContain("gh attestation");
            expect(commands.indexOf(`image inspect ${digest}`)).toBeLessThan(commands.indexOf(`tag ${digest} ghcr.io/jupe/openjury:sha-${sha}`));
            expect(readFileSync(output, "utf8")).toBe(`image=${digest}\n`);
          }
        } else {
          if (failure !== "push" && !(workflow === "ci.yml" && failure === "digest")) {
            expect(commands).not.toMatch(/^push /m);
          }
          expect(() => readFileSync(output, "utf8")).toThrow();
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
}

test("required CI status needs every selected job to pass and every other job to be skipped", shell, () => {
  const workflow = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  const checks = workflowJob(workflow, "checks");
  expect(checks).toContain("needs: [changes, static, unit, deploy, image, test, publish]");
  expect(checks).toContain("if: always()");
  for (const job of ["static", "unit", "deploy"]) {
    expect(workflowJob(workflow, job)).toContain(`if: needs.changes.outputs.${job} == 'true'`);
  }
  for (const job of ["image", "test"]) {
    expect(workflowJob(workflow, job)).toContain("if: needs.changes.outputs.ui != 'none'");
  }
  // The shards are one matrix job, so its result is success only if every shard passed.
  expect(workflowJob(workflow, "test")).toContain("shard: ${{ fromJSON(needs.changes.outputs.ui-shards) }}");
  for (const line of ["UI_ARGS: ${{ toJSON(matrix.shard.args) }}", "UI_BUDGET_SECONDS: ${{ matrix.shard.budget }}",
    "name: playwright-report-${{ github.run_id }}-${{ matrix.shard.id }}"]) {
    expect(workflowJob(workflow, "test")).toContain(line);
  }
  expect(checks).toContain("TEST_RESULT: ${{ needs.test.result }}");
  expect(checks).toContain("MAIN_PUSH: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}");
  expect(workflow).not.toMatch(/paths(-ignore)?:/);
  const script = checks.split("run: |")[1];
  const passing = {
    CHANGES_RESULT: "success", STATIC_SELECTED: "true", STATIC_RESULT: "success", UNIT_SELECTED: "true",
    UNIT_RESULT: "success", DEPLOY_SELECTED: "false", DEPLOY_RESULT: "skipped", UI_LEVEL: "smoke",
    IMAGE_RESULT: "success", TEST_RESULT: "success", MAIN_PUSH: "false", PUBLISH_RESULT: "skipped",
  };
  const noBrowser = { UI_LEVEL: "none", IMAGE_RESULT: "skipped", TEST_RESULT: "skipped" };
  const mainPush = { UI_LEVEL: "all", MAIN_PUSH: "true", PUBLISH_RESULT: "success" };
  const passes = [{}, { ...noBrowser, STATIC_SELECTED: "false", STATIC_RESULT: "skipped" },
    { UI_LEVEL: "chromium" }, { UI_LEVEL: "all" }, mainPush];
  const fails = [
    // The selection itself failed or was cancelled: its outputs are empty.
    { CHANGES_RESULT: "failure" }, { CHANGES_RESULT: "cancelled" },
    { CHANGES_RESULT: "failure", STATIC_SELECTED: "", UNIT_SELECTED: "", DEPLOY_SELECTED: "", UI_LEVEL: "",
      STATIC_RESULT: "skipped", UNIT_RESULT: "skipped", IMAGE_RESULT: "skipped", TEST_RESULT: "skipped" },
    // A selected job failed, was cancelled, or did not run; for the test matrix, any one shard.
    { STATIC_RESULT: "failure" }, { UNIT_RESULT: "cancelled" }, { UNIT_RESULT: "skipped" },
    { IMAGE_RESULT: "failure" }, { IMAGE_RESULT: "skipped" }, { IMAGE_RESULT: "failure", TEST_RESULT: "skipped" },
    { TEST_RESULT: "failure" }, { TEST_RESULT: "cancelled" }, { TEST_RESULT: "skipped" },
    // Main must publish its tested image; nothing else may.
    { ...mainPush, PUBLISH_RESULT: "failure" }, { ...mainPush, PUBLISH_RESULT: "skipped" },
    { ...mainPush, TEST_RESULT: "failure", PUBLISH_RESULT: "skipped" }, { PUBLISH_RESULT: "success" },
    { ...mainPush, MAIN_PUSH: "" },
    // An unselected job ran anyway and failed, or the selection is unreadable.
    { DEPLOY_RESULT: "failure" }, { DEPLOY_RESULT: "success" }, { DEPLOY_SELECTED: "" },
    { UI_LEVEL: "none" }, { ...noBrowser, TEST_RESULT: "success" }, { ...noBrowser, IMAGE_RESULT: "success" },
    { UI_LEVEL: "", IMAGE_RESULT: "skipped", TEST_RESULT: "skipped" }, { UI_LEVEL: "unknown" },
  ];
  // One bash process runs every case in its own `set -e` subshell, as Actions would.
  const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
  const cases = [...passes, ...fails].map((overrides) => {
    const env = Object.entries({ ...passing, ...overrides }).map(([name, value]) => `export ${name}=${quote(value)}`);
    return `(set -e\n${env.join("\n")}\n${script}\n) >/dev/null 2>&1; echo $?`;
  });
  const results = execFileSync("bash", ["-c", cases.join("\n")], { encoding: "utf8" }).trim().split("\n");
  expect(results).toEqual([...passes.map(() => "0"), ...fails.map(() => "1")]);
});

test("PR CI includes trusted preview orchestration after checks with fork and docs skips", () => {
  const ci = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  const preview = ci.split("\n  preview:")[1];
  expect(preview).toContain("needs: [preview-image, checks]");
  // `checks` needs the skipped `publish`; without a status function the implicit success() would skip this.
  expect(preview).toContain("!cancelled() &&");
  expect(preview).toContain("needs.preview-image.result == 'success' &&");
  expect(preview).toContain("needs.checks.result == 'success' &&");
  expect(preview).toContain("github.event_name == 'pull_request'");
  expect(preview).toContain("vars.PREVIEW_CD_ENABLED == 'true'");
  expect(preview).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(preview).toContain("needs.preview-image.outputs.preview-artifact != ''");
  expect(preview).toContain("uses: jupe/OpenJury/.github/workflows/preview.yml@50d123dcc5a2600c27fa91a540be7501ed46e252");
  expect(preview).not.toMatch(/uses: (?:\.\/\.github\/workflows\/preview\.yml|jupe\/OpenJury\/\.github\/workflows\/preview\.yml@main)/);
  expect(preview).toContain("sha: ${{ github.event.pull_request.head.sha }}");
  expect(preview).toContain("artifact: ${{ needs.preview-image.outputs.preview-artifact }}");
  expect(ci).toContain("vars.PREVIEW_CD_ENABLED == 'true' && github.run_id || 'latest'");
  expect(ci).toContain("cancel-in-progress: true");
  expect(ci).toContain("steps.upload_image_ref.outcome == 'success'");
  expect(ci).toContain("steps.upload_tested_image.outcome == 'success'");
  expect(ci).toContain("continue-on-error: true");
  const workflow = readFileSync(resolve(".github/workflows/preview.yml"), "utf8");
  expect(workflow).toContain("workflow_call:");
  expect(workflow).not.toContain("workflow_run");
  expect(workflow).toContain("deployment: false");
  expect(workflow).toContain("ref: main");
  expect(workflow).toContain("run-id: ${{ github.run_id }}");
  expect(workflow).toContain("cancel-in-progress: false");
});

function previewScript(stepName) {
  const workflow = readFileSync(resolve(".github/workflows/preview.yml"), "utf8");
  return workflow.split(`- name: ${stepName}`)[1].split("\n      - name:")[0].split("script: |")[1];
}

test("preview validates run inputs and skips closed or superseded PR heads", async () => {
  const script = previewScript("Recheck PR after waiting for approval and the deployment lock");
  for (const [state, head, artifact, expected] of [
    ["open", sha, "image-ref-123", true],
    ["open", sha, "image-123", true],
    ["closed", sha, "image-ref-123", false],
    ["open", "new", "image-ref-123", false],
  ]) {
    const outputs = {};
    await runInNewContext(`(async () => { ${script} })()`, {
      context: { ...context, payload: { pull_request: { number: 7, head: { sha } } } },
      process: { env: { PR_NUMBER: "7", EXPECTED_SHA: sha, ARTIFACT: artifact } },
      core: { setOutput: (key, value) => { outputs[key] = value; } },
      github: { rest: { pulls: { get: async () => ({ data: { state, head: { sha: head } } }) } } },
    });
    expect(outputs.current).toBe(expected);
  }
  for (const env of [
    { PR_NUMBER: "8", EXPECTED_SHA: sha, ARTIFACT: "image-ref-123" },
    { PR_NUMBER: "7", EXPECTED_SHA: "other", ARTIFACT: "image-ref-123" },
    { PR_NUMBER: "7", EXPECTED_SHA: sha, ARTIFACT: "image-ref-999" },
  ]) {
    const error = await runInNewContext(`(async () => { ${script} })()`, {
      context: { ...context, payload: { pull_request: { number: 7, head: { sha } } } },
      process: { env },
    }).then(() => null, (failure) => failure.message);
    expect(error).toContain("Preview inputs do not match");
  }
});

test("preview registers an in-progress deployment for the exact PR head, without merging", async () => {
  const calls = [];
  const outputs = {};
  await runInNewContext(`(async () => { ${previewScript("Register deployment for the PR head commit")} })()`, {
    context: { ...context, payload: { pull_request: { number: 7 } } },
    process: { env: { EXPECTED_SHA: sha } },
    core: { setOutput: (key, value) => { outputs[key] = value; } },
    github: { rest: { repos: {
      createDeployment: async (args) => { calls.push(args); return { data: { id: 99 } }; },
      createDeploymentStatus: async (args) => { calls.push(args); },
    } } },
  });
  expect(calls[0]).toMatchObject({
    ...repo, ref: sha, environment: "dev", auto_merge: false,
    required_contexts: [], transient_environment: false, production_environment: false,
  });
  expect(outputs.id).toBe(99);
  expect(calls[1]).toMatchObject({ deployment_id: 99, state: "in_progress" });
});

test("preview reports health failures and removes closed, superseded, or cancelled deployments", async () => {
  for (const [state, head, outcome, jobStatus, status, destroys] of [
    ["open", sha, "success", "success", "success", false],
    ["open", sha, "failure", "failure", "failure", true],
    ["open", sha, "success", "cancelled", "failure", true],
    ["closed", sha, "success", "success", "inactive", true],
    ["open", "new", "success", "success", "inactive", true],
  ]) {
    const statuses = [];
    const commands = [];
    await runInNewContext(`(async () => { ${previewScript("Remove failed, closed, or superseded deployments")} })()`, {
      context,
      process: { env: {
        PR_NUMBER: "7", EXPECTED_SHA: sha, DEPLOYMENT_ID: "99", DEPLOY_OUTCOME: outcome,
        JOB_STATUS: jobStatus, DEPLOYMENT_URL: "https://pr-7.example.com",
      } },
      github: { rest: {
        pulls: { get: async () => ({ data: { state, head: { sha: head } } }) },
        repos: { createDeploymentStatus: async (args) => { statuses.push(args); } },
      } },
      exec: { exec: async (command, args) => { commands.push([command, args]); } },
    });
    expect(commands.length).toBe(destroys ? 1 : 0);
    expect(statuses[0]).toMatchObject({ deployment_id: 99, state: status, auto_inactive: false });
    expect(statuses[0].environment_url).toBe(status === "success" ? "https://pr-7.example.com" : undefined);
  }
});

test("destroying an old preview deactivates this PR's records, but not its replacement or other PRs", async () => {
  const statuses = [];
  const queries = [];
  const commands = [];
  await runInNewContext(`(async () => { ${previewScript("Destroy old preview and all its data")} })()`, {
    context,
    process: { env: { PR_NUMBER: "7", DEPLOYMENT_ID: "100" } },
    exec: { exec: async (command, args) => { commands.push([command, args]); } },
    github: {
      paginate: async (method, args) => method(args),
      rest: { repos: {
        listDeployments: async (args) => {
          queries.push(args);
          return args.environment === "dev"
            ? [
              { id: 98, description: "PR #8 preview" },
              { id: 99, description: "PR #7 preview" },
              { id: 100, description: "PR #7 preview" },
            ]
            : [{ id: 97, description: "PR #7 preview" }];
        },
        createDeploymentStatus: async (args) => { statuses.push(args); },
      } },
    },
  });
  expect(commands).toEqual([["bash", ["deploy/stack.sh", "destroy"]]]);
  expect(queries).toEqual([
    { ...repo, environment: "dev", per_page: 100 },
    { ...repo, environment: "dev-pr-7", per_page: 100 },
  ]);
  expect(statuses).toEqual([
    { ...repo, deployment_id: 99, state: "inactive" },
    { ...repo, deployment_id: 97, state: "inactive" },
  ]);
});

test("preview cleanup deactivates only that PR's deployments and respects reopened PRs", async () => {
  const workflow = readFileSync(resolve(".github/workflows/preview-cleanup.yml"), "utf8");
  const cleanup = workflow.split("\n  registry:")[0];
  expect(cleanup).toContain("deployments: write");
  const script = cleanup.split("script: |")[1];
  for (const [eventName, state, shouldClean] of [
    ["pull_request_target", "closed", true],
    ["pull_request_target", "open", false],
    ["workflow_dispatch", "open", true],
  ]) {
    const commands = [];
    const statuses = [];
    const queries = [];
    await runInNewContext(`(async () => { ${script} })()`, {
      context: { ...context, eventName },
      process: { env: { PR_NUMBER: "7" } },
      github: {
        paginate: async (method, args) => method(args),
        rest: {
          pulls: { get: async () => ({ data: { state } }) },
          repos: {
            listDeployments: async (args) => {
              queries.push(args);
              return args.environment === "dev"
                ? [
                  { id: 99, description: "PR #7 preview" },
                  { id: 100, description: "PR #8 preview" },
                ]
                : [{ id: 98, description: "PR #7 preview" }];
            },
            createDeploymentStatus: async (args) => { statuses.push(args); },
          },
        },
      },
      exec: { exec: async (command, args) => { commands.push([command, args]); } },
    });
    expect(commands.length).toBe(shouldClean ? 1 : 0);
    expect(queries).toEqual(shouldClean ? [
      { ...repo, environment: "dev", per_page: 100 },
      { ...repo, environment: "dev-pr-7", per_page: 100 },
    ] : []);
    expect(statuses.map(({ deployment_id, state }) => ({ deployment_id, state }))).toEqual(
      shouldClean ? [
        { deployment_id: 99, state: "inactive" },
        { deployment_id: 98, state: "inactive" },
      ] : [],
    );
  }
});

function mergeFixture() {
  const state = {
    pr: {
      number: 7, state: "open", draft: false, merged: false,
      labels: [{ name: "automerge:minor" }], user: { login: "contributor" },
      head: { sha, repo: { full_name: fullName } },
      base: { ref: "main", sha: "b".repeat(40), repo: { full_name: fullName } },
      mergeable: true, mergeable_state: "clean", changed_files: 1, additions: 1, deletions: 1,
    },
    files: [{
      filename: "components/Button.tsx", status: "modified", additions: 1, deletions: 1,
      patch: '@@ -1 +1 @@\n-className="p-2"\n+className="p-3"',
    }],
    protection: {
      enforce_admins: { enabled: true },
      required_status_checks: { strict: true, contexts: ["checks"] },
      required_pull_request_reviews: {
        required_approving_review_count: 1, dismiss_stale_reviews: true, require_last_push_approval: true,
      },
    },
    reviews: [{
      id: 1, state: "APPROVED", commit_id: sha, user: { login: "maintainer", type: "User" },
    }],
    permission: "write",
    runs: [{
      id: 1, head_sha: sha, head_repository: { full_name: fullName },
      pull_requests: [{ number: 7 }], status: "completed", conclusion: "success",
    }],
    merges: [],
    current: null,
    error: false,
  };
  let reads = 0;
  const github = {
    paginate: async (method, args) => method(args),
    rest: {
      pulls: {
        list: async () => [state.pr],
        get: async () => ({ data: ++reads > 1 && state.current ? state.current : state.pr }),
        listFiles: async () => state.files,
        listReviews: async () => state.reviews,
        merge: async (args) => {
          state.merges.push(args);
          return { data: { merged: true } };
        },
      },
      repos: {
        getBranchProtection: async () => {
          if (state.error) throw Object.assign(new Error("Unavailable"), { status: 403 });
          return { data: state.protection };
        },
        getCollaboratorPermissionLevel: async () => ({ data: { permission: state.permission } }),
      },
      actions: { listWorkflowRuns: async () => state.runs },
    },
  };
  return { state, run: () => mergeMinorPRs({ github, context, core }) };
}

test("merges only the reviewed SHA using squash", async () => {
  const { state, run } = mergeFixture();
  await run();
  expect(state.merges).toEqual([{ ...repo, pull_number: 7, sha, merge_method: "squash" }]);
});

for (const filename of [
  "app/api/auth/route.ts", "app/competition/[id]/page.tsx", "lib/supabase.ts",
  "supabase/migrations/02_feedback.sql", "package.json", "package-lock.json",
  ".github/workflows/ci.yml", ".github/scripts/minor-pr.mjs", "deploy/stack.sh",
  "Dockerfile", "middleware.ts", "components/Voting.tsx", "tests/application.spec.ts",
]) {
  test(`requires manual merge for sensitive or unclassified path ${filename}`, async () => {
    const { state, run } = mergeFixture();
    state.files[0].filename = filename;
    await run();
    expect(state.merges).toEqual([]);
  });
}

test("rejects large, inconsistent, incomplete, and non-text diffs", () => {
  const { state } = mergeFixture();
  const { pr, files } = state;
  expect(assessDiff(pr, files)).toBeNull();
  expect(assessDiff({ ...pr, changed_files: 2 }, files)).not.toBeNull();
  expect(assessDiff({ ...pr, additions: 2 }, files)).not.toBeNull();
  expect(assessDiff(pr, [{ ...files[0], patch: "" }])).not.toBeNull();
  expect(assessDiff(pr, [{ ...files[0], patch: "@@ -1 +1 @@\n+only addition" }])).not.toBeNull();
  for (const status of ["added", "removed", "renamed", "copied"]) {
    expect(assessDiff(pr, [{ ...files[0], status }])).not.toBeNull();
  }
  expect(assessDiff(pr, [{ ...files[0], previous_filename: "lib/auth.ts" }])).not.toBeNull();
  const large = { ...files[0], additions: 100, deletions: 1, patch: "-old\n" + "+new\n".repeat(100) };
  expect(assessDiff({ ...pr, additions: 100 }, [large])).not.toBeNull();
  const boundary = { ...large, additions: 99, patch: "-old\n" + "+new\n".repeat(99) };
  expect(assessDiff({ ...pr, additions: 99 }, [boundary])).toBeNull();
  expect(assessDiff({ ...pr, changed_files: 6 }, Array(6).fill(files[0]))).not.toBeNull();
});

for (const code of ["fetch(url)", "supabase.auth", "vote(entry)", "process.env.KEY", "dangerouslySetInnerHTML", "permission", "token"]) {
  test(`sensitive code in an allowed component still needs manual review: ${code}`, async () => {
    const { state, run } = mergeFixture();
    state.files[0].patch = `-old\n+${code}`;
    await run();
    expect(state.merges).toEqual([]);
  });
}

const blockers = {
  "no opt-in label": (s) => { s.pr.labels = [{ name: "bug" }]; },
  "draft PR": (s) => { s.pr.draft = true; },
  "closed PR": (s) => { s.pr.state = "closed"; },
  "different base": (s) => { s.pr.base.ref = "release"; },
  "fork PR": (s) => { s.pr.head.repo.full_name = "outside/OpenJury"; },
  "deleted fork": (s) => { s.pr.head.repo = null; },
  "merge conflict": (s) => { s.pr.mergeable = false; },
  "unknown merge state": (s) => { s.pr.mergeable = null; },
  "pending check or review": (s) => { s.pr.mergeable_state = "blocked"; },
  "outdated base": (s) => { s.pr.mergeable_state = "behind"; },
  "missing protections": (s) => { s.protection = {}; },
  "API error": (s) => { s.error = true; },
  "no approval": (s) => { s.reviews = []; },
  "stale approval": (s) => { s.reviews[0].commit_id = "old"; },
  "self approval": (s) => { s.reviews[0].user.login = "contributor"; },
  "bot approval": (s) => { s.reviews[0].user.type = "Bot"; },
  "untrusted approval": (s) => { s.permission = "read"; },
  "dismissed approval": (s) => { s.reviews.push({ ...s.reviews[0], id: 2, state: "DISMISSED" }); },
  "requested changes": (s) => {
    s.reviews.push({ ...s.reviews[0], id: 2, state: "CHANGES_REQUESTED", user: { login: "other" } });
  },
  "missing CI": (s) => { s.runs = []; },
  "failed CI": (s) => { s.runs[0].conclusion = "failure"; },
  "pending CI rerun": (s) => { s.runs.push({ ...s.runs[0], id: 2, status: "in_progress", conclusion: null }); },
  "CI for another SHA": (s) => { s.runs[0].head_sha = "old"; },
  "CI for another PR": (s) => { s.runs[0].pull_requests = [{ number: 9 }]; },
  "CI from a fork": (s) => { s.runs[0].head_repository.full_name = "other/OpenJury"; },
  "head changed during assessment": (s) => {
    s.current = structuredClone(s.pr); s.current.head.sha = "new";
  },
  "base changed during assessment": (s) => {
    s.current = structuredClone(s.pr); s.current.base.sha = "new";
  },
  "label removed during assessment": (s) => {
    s.current = structuredClone(s.pr); s.current.labels = [];
  },
};
for (const [name, change] of Object.entries(blockers)) {
  test(`fails closed: ${name}`, async () => {
    const { state, run } = mergeFixture();
    change(state);
    await run();
    expect(state.merges).toEqual([]);
  });
}

test("requires strict checks, fresh independent reviews, admin enforcement, and no bypass", () => {
  const { state } = mergeFixture();
  expect(hasRequiredProtection(state.protection)).toBe(true);
  for (const change of [
    (p) => { p.enforce_admins.enabled = false; },
    (p) => { p.required_status_checks.strict = false; },
    (p) => { p.required_status_checks.contexts = ["other"]; },
    (p) => { p.required_pull_request_reviews.dismiss_stale_reviews = false; },
    (p) => { p.required_pull_request_reviews.require_last_push_approval = false; },
    (p) => { p.required_pull_request_reviews.required_approving_review_count = 0; },
    (p) => { p.required_pull_request_reviews.bypass_pull_request_allowances = { apps: [{}] }; },
  ]) {
    const protection = structuredClone(state.protection);
    change(protection);
    expect(hasRequiredProtection(protection)).toBe(false);
  }
});

test("comments do not erase reviews; newer approvals supersede change requests", () => {
  const { state } = mergeFixture();
  const approved = state.reviews[0];
  expect(latestReviews([
    { ...approved, id: 3, state: "COMMENTED" }, { ...approved, id: 0, state: "CHANGES_REQUESTED" }, approved,
  ])).toEqual([approved]);
});

function notificationFixture() {
  const issue = { number: 12, author: { login: "reporter" }, repository: { nameWithOwner: fullName } };
  const state = {
    pulls: [{ number: 7, merged_at: "2026-10-01", merge_commit_sha: "b".repeat(40) }],
    issuePages: [[issue]], cursors: [], comments: [], sent: [], comparisons: [],
    status: "ahead", productionResult: "success", revision: sha, error: null,
  };
  const github = {
    paginate: async (method, args) => method(args),
    graphql: async (_query, args) => {
      state.cursors.push(args.after);
      const page = args.after ? Number(args.after) : 0;
      return { repository: { pullRequest: { closingIssuesReferences: {
        nodes: state.issuePages[page],
        pageInfo: { hasNextPage: page + 1 < state.issuePages.length, endCursor: String(page + 1) },
      } } } };
    },
    rest: {
      pulls: { list: async () => state.pulls },
      repos: { compareCommitsWithBasehead: async (args) => {
        state.comparisons.push(args.basehead);
        if (state.error) throw Object.assign(new Error("Unavailable"), { status: state.error });
        return { data: { status: state.status } };
      } },
      issues: {
        listComments: async ({ issue_number }) => state.comments.filter((c) => c.issue_number === issue_number),
        createComment: async (args) => {
          state.sent.push(args);
          state.comments.push({ ...args, user: { login: "github-actions[bot]", type: "Bot" } });
        },
      },
    },
  };
  return { state, run: () => notifyDeployment({
    github, context, core, revision: state.revision, productionResult: state.productionResult,
  }) };
}

test("notifies the issue reporter once after deployment, including earlier superseded CI commits", async () => {
  const { state, run } = notificationFixture();
  await run();
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].body).toContain("@reporter");
  expect(state.sent[0].body).toContain("PR #7 is included in production");
  expect(state.sent[0].body).toContain("/actions/runs/123");
  expect(state.comparisons).toEqual([`${"b".repeat(40)}...${sha}`]);
  await run();
  expect(state.sent).toHaveLength(1);
});

for (const result of ["failure", "cancelled", "skipped", ""]) {
  test(`does not notify when production including smoke tests is ${result || "unknown"}`, async () => {
    const { state, run } = notificationFixture();
    state.productionResult = result;
    await run();
    expect(state.sent).toEqual([]);
    expect(state.cursors).toEqual([]);
  });
}

test("ignores unmerged, future, divergent, and missing-history PRs", async () => {
  for (const status of ["behind", "diverged", "unknown"]) {
    const { state, run } = notificationFixture();
    state.status = status;
    await run();
    expect(state.sent).toEqual([]);
  }
  const { state, run } = notificationFixture();
  state.error = 404;
  await run();
  expect(state.sent).toEqual([]);
  state.pulls[0].merged_at = null;
  await run();
  expect(state.sent).toEqual([]);
});

test("linked issue pagination is complete and restricted to this repository", async () => {
  const { state, run } = notificationFixture();
  state.issuePages.push([
    { number: 13, author: null, repository: { nameWithOwner: fullName } },
    { number: 14, author: { login: "outside" }, repository: { nameWithOwner: "other/repo" } },
  ]);
  await run();
  expect(state.cursors).toEqual([null, "1"]);
  expect(state.sent.map((comment) => comment.issue_number)).toEqual([12, 13]);
  expect(state.sent[1].body).not.toContain("@null");
});

test("a user-supplied notification marker does not suppress the bot notification", async () => {
  const { state, run } = notificationFixture();
  state.comments.push({
    issue_number: 12, body: "<!-- openjury:production:pr:7 -->", user: { login: "someone", type: "User" },
  });
  await run();
  expect(state.sent).toHaveLength(1);
});

test("notification errors remain retryable and invalid revisions are rejected", async () => {
  const { state, run } = notificationFixture();
  state.error = 403;
  await expect(run()).rejects.toThrow("Unavailable");
  expect(state.sent).toEqual([]);
  state.error = null;
  await run();
  expect(state.sent).toHaveLength(1);
  state.revision = "not-a-sha";
  await expect(run()).rejects.toThrow("Invalid deployed revision");
});

test("automation workflows stay opt-in, trusted, and behind production success", () => {
  const merge = readFileSync(resolve(".github/workflows/minor-pr.yml"), "utf8");
  expect(merge).toContain("vars.MINOR_PR_AUTOMERGE_ENABLED == 'true'");
  expect(merge).toContain("github.ref == 'refs/heads/main'");
  expect(merge).toContain("environment: minor-pr-automation");
  expect(merge).toContain("ref: refs/heads/main");
  expect(merge).not.toMatch(/pull_request_target:|pull_request_review:|npm (ci|install)/);
  const release = readFileSync(resolve(".github/workflows/release.yml"), "utf8");
  expect(release).toContain("needs: [publish, production]");
  expect(release).toContain("needs.production.result == 'success'");
  expect(release).toContain("vars.DEPLOYMENT_NOTIFICATIONS_ENABLED == 'true'");
  expect(release).toContain("needs.staging.result == 'success' && vars.CD_ENABLED == 'true'");
});
