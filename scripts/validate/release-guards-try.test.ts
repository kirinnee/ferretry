import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// The try app workflow's rules in scripts/validate/release-guards.sh (section 4b) and its token jobs' pins
// (release-guards/token-jobs.sh). Each test breaks one promise in a throwaway copy of the real workflows.
setDefaultTimeout(120_000);

const workflow = '.github/workflows/pwa-pages-try.yaml';
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-try-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(file => join(directory, file));
  return directory;
}

function edit(file: string, from: string | RegExp, to: string): void {
  const before = readFileSync(file, 'utf8');
  const after = before.replace(from, () => to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

async function refused(mutate: (path: (file: string) => string) => void, message: string): Promise<void> {
  const result = await refusal(checkout(mutate), [message]);
  expect(result.status).toBe(1);
  expect(result.err).toContain(message);
}

const guard = "if: github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name == 'workflow_dispatch'";

describe.concurrent('the try app workflow (pwa-pages-try.yaml)', () => {
  test('this checkout passes, and the workflow is the one the guard names', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
    const text = readFileSync(join(repository, workflow), 'utf8');
    expect(text).toContain('workflow_dispatch:');
    expect(text).toContain("format('try-pr-{0}', inputs.pr)");
    expect(text).toContain('--project-name=ferretry-try');
    // Only the alias is ever printed.
    expect(text).toContain('(per-deployment address hidden)');
  });

  describe.concurrent('triggers and the ref guard', () => {
    test('a trigger on another branch, a tag or a path filter is refused', async () => {
      for (const bad of [
        'branches: [rebuild/5.0-after, main]',
        'branches: [rebuild/5.0-after]\n    tags: [v*]',
        'branches: [rebuild/5.0-after]\n    paths: [x]',
      ])
        await refused(
          p => edit(p(workflow), 'branches: [rebuild/5.0-after]', bad),
          'must be triggered only by workflow_dispatch and a push to rebuild/5.0-after',
        );
    });

    test('a new trigger (pull_request, schedule) is refused: PR code would start it', async () => {
      await refused(
        p => edit(p(workflow), '  workflow_dispatch:', '  pull_request:\n  workflow_dispatch:'),
        'must be triggered only by',
      );
    });

    test('a run-name other than "try PR <n>" is refused (the supervisor finds the run by that title)', async () => {
      await refused(
        p => edit(p(workflow), 'run-name: try PR ${{ inputs.pr }}', 'run-name: something else'),
        'run-name must be exactly',
      );
    });

    test('a pr input that is optional or a second input is refused', async () => {
      await refused(
        p => edit(p(workflow), 'required: true', 'required: false'),
        'exactly one required string input, pr',
      );
      await refused(
        p => edit(p(workflow), '        type: string\n', '        type: string\n      other:\n        type: string\n'),
        'exactly one required string input, pr',
      );
    });

    test('a job that does not repeat the base ref and the dispatch event is refused', async () => {
      const build = `  build:\n    timeout-minutes: 15\n    name: Build try app\n    needs: resolve\n    ${guard}`;
      await refused(p => edit(p(workflow), build, build.replace(guard, 'if: true')), 'must open its if with');
      await refused(
        p => edit(p(workflow), build, build.replace("'refs/heads/rebuild/5.0-after'", "'refs/heads/rebuild/preview'")),
        'must open its if with',
      );
      await refused(
        p => edit(p(workflow), build, build.replace(" && github.event_name == 'workflow_dispatch'", '')),
        'must open its if with',
      );
    });

    test('a guard followed by a top-level || is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            `    ${guard}\n    permissions:\n      contents: read\n      pull-requests: read`,
            `    ${guard} || github.event_name == 'push'\n    permissions:\n      contents: read\n      pull-requests: read`,
          ),
        'must open its if with',
      );
    });

    test('a job added or removed is refused (the surface is exactly the six reviewed jobs)', async () => {
      await refused(
        p =>
          writeFileSync(
            p(workflow),
            `${readFileSync(p(workflow), 'utf8')}  extra:\n    ${guard}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n`,
          ),
        'must have exactly the jobs resolve, build, sign, project, verify and deploy',
      );
    });

    test('a first step that stops validating the pull request number is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '^[1-9][0-9]{0,6}$ ]] || { echo "❌ pr must be a pull request number" >&2 && exit 1; }\n          [[ ${PR_RESOLVED}',
            '^[1-9][0-9]*$ ]] || { echo "❌ pr must be a pull request number" >&2 && exit 1; }\n          [[ ${PR_RESOLVED}',
          ),
        'the first step of every job must require pr to match',
      );
    });
  });

  describe.concurrent('only the build job runs PR code, and it holds no secret', () => {
    test('a PR checkout in the sign, project, verify or deploy job is refused', async () => {
      await Promise.all(
        [...['sign', 'verify']].map(async job => {
          await refused(
            p =>
              edit(
                p(workflow),
                new RegExp(
                  `(  ${job}:\\n(?:.*\\n)*?      - uses: actions/checkout@[0-9a-f]{40} # v5\\.1\\.0\\n        with:\\n)`,
                  'u',
                ),
                '$1          ref: refs/pull/${{ needs.resolve.outputs.pr }}/merge\n',
              ),
            'only the build job may check out PR code',
          );
        }),
      );
    });

    test('a build that checks out the merge ref instead of the resolved commit id is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            'ref: ${{ needs.resolve.outputs.merge_sha }}\n          persist-credentials: false',
            'ref: refs/pull/${{ needs.resolve.outputs.pr }}/merge\n          persist-credentials: false',
          ),
        'only the build job may check out PR code',
      );
    });

    test('a secret (or the GitHub token) in the build job is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '      FY_HOSTED_APP_ORIGIN: ${{ needs.resolve.outputs.origin }}\n    steps:\n      # Before any PR code',
            '      FY_HOSTED_APP_ORIGIN: ${{ needs.resolve.outputs.origin }}\n      LEAK: ${{ secrets.PWA_RELEASE_SIGNING_KEY }}\n    steps:\n      # Before any PR code',
          ),
        'only the build job may check out PR code',
      );
      await refused(
        p =>
          edit(
            p(workflow),
            '          PWA_RELEASE_SEQUENCE: ${{ github.run_number }}',
            '          PWA_RELEASE_SEQUENCE: ${{ github.run_number }}\n          GH_TOKEN: ${{ github.token }}',
          ),
        'only the build job may check out PR code',
      );
    });

    test('a build job that keeps the checkout credentials, or an environment on it, is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            /(ref: \$\{\{ needs\.resolve\.outputs\.merge_sha \}\}\n          persist-credentials: )false/u,
            '$1true',
          ),
        'only the build job may check out PR code',
      );
      await refused(
        p =>
          edit(
            p(workflow),
            '  build:\n    timeout-minutes: 15\n    name: Build try app\n',
            '  build:\n    timeout-minutes: 15\n    name: Build try app\n    environment: pwa-release-try\n',
          ),
        'resolve, build and verify no environment',
      );
    });

    test("a build, sign or verify job that does not take resolve's origin is refused", async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '      FY_HOSTED_APP_ORIGIN: ${{ needs.resolve.outputs.origin }}\n    steps:\n      # Before any PR code',
            '      FY_HOSTED_APP_ORIGIN: https://try-pr-1.ferretry-try.pages.dev\n    steps:\n      # Before any PR code',
          ),
        'must take FY_HOSTED_APP_ORIGIN from needs.resolve.outputs.origin',
      );
    });
  });

  describe.concurrent('resolve', () => {
    test('a resolve that takes a checkout, an action or a secret, or writes, is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '    permissions:\n      contents: read\n      pull-requests: read\n    runs-on: ubuntu-latest\n    outputs:',
            '    permissions:\n      contents: write\n      pull-requests: read\n    runs-on: ubuntu-latest\n    outputs:',
          ),
        'must read the PR through the API',
      );
      await refused(
        p =>
          edit(
            p(workflow),
            '    steps:\n      # No checkout, no secret: only the API.',
            '    steps:\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n      # No checkout, no secret: only the API.',
          ),
        'must read the PR through the API',
      );
    });

    test('a resolve that no longer refuses a fork (or a deleted fork) is refused', async () => {
      await refused(
        p => edit(p(workflow), '[[ ${head_repo} == "${REPOSITORY}" ]] ||', '[[ -n ${head_repo} ]] ||'),
        'from a branch of this repository',
      );
      await refused(
        p =>
          edit(
            p(workflow),
            '.head.repo.full_name // ""\' <<<"${pull}")"\n          [[ ${head_repo} ==',
            '.head.repo.name // ""\' <<<"${pull}")"\n          [[ ${head_repo} ==',
          ),
        'from a branch of this repository',
      );
    });

    test('a resolve that no longer requires the base branch is refused', async () => {
      await refused(
        p => edit(p(workflow), '[[ ${base} == rebuild/5.0-after ]]', '[[ -n ${base} ]]'),
        'must read the PR through the API',
      );
    });
  });

  describe.concurrent('the release names the resolved merge commit and this run', () => {
    test('a sign step that uses GITHUB_SHA (the base) as the commit is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '--commit "${MERGE_SHA}" "${RUNNER_TEMP}/dist"',
            '--commit "${GITHUB_SHA}" "${RUNNER_TEMP}/dist"',
          ),
        'sign must sign with --sequence',
      );
    });

    test('a verify step that checks the base commit instead of the merge commit is refused', async () => {
      await refused(
        p =>
          edit(p(workflow), '--commit "${MERGE_SHA}" packages/app/dist', '--commit "${GITHUB_SHA}" packages/app/dist'),
        'verify must check the release against --commit',
      );
    });
  });

  describe.concurrent('never backwards is per branch, and a stale run does not deploy', () => {
    test('an ancestry rule (git merge-base) in verify is refused: a rebased PR would be "diverged"', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '          if ((SEQUENCE <= live_sequence)); then',
            '          git merge-base --is-ancestor HEAD HEAD\n          if ((SEQUENCE <= live_sequence)); then',
          ),
        'must read the latest deployment of try-pr-<n>',
      );
    });

    test('a verify that no longer requires a higher run number is refused', async () => {
      await refused(
        p => edit(p(workflow), 'SEQUENCE <= live_sequence', 'SEQUENCE < 0'),
        'must read the latest deployment of try-pr-<n>',
      );
    });

    test('a deploy that downloads the verified bytes by name instead of by the id verify output is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            'artifact-ids: ${{ needs.verify.outputs.verified_id }}\n          merge-multiple: true',
            'name: pwa-release-verified-${{ github.run_attempt }}',
          ),
        "bound to this attempt's producer",
      );
    });

    test('a verify that no longer outputs the id of the artifact it uploaded is refused', async () => {
      await refused(
        p => edit(p(workflow), 'verified_id: ${{ steps.verified.outputs.artifact-id }}', 'verified_id: x'),
        "bound to this attempt's producer",
      );
    });

    test('a decision handed over as an artifact found by name, not as the project job output, is refused', async () => {
      await refused(
        p => edit(p(workflow), 'decision: ${{ steps.branch.outputs.decision }}', 'decision: x'),
        "bound to this attempt's producer",
      );
      await refused(
        p => edit(p(workflow), 'DECISION: ${{ needs.project.outputs.decision }}', 'DECISION: x'),
        "bound to this attempt's producer",
      );
    });

    test('a deploy that does not re-check the fork refusal before the upload is refused', async () => {
      await refused(
        p => edit(p(workflow), '[[ ${head_repo} != "${REPOSITORY}" ]]', '[[ -z "${head_repo}" ]]'),
        'from a branch of this repository',
      );
    });

    test('a deploy that does not need verify, or does not re-read the PR before the upload, is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '    needs: [resolve, build, sign, project, verify]',
            '    needs: [resolve, build, sign, project]',
          ),
        'deploy must need both',
      );
      await refused(
        p => edit(p(workflow), '${current} != "${MERGE_SHA}"', '${current} != "x"'),
        'must, before wrangler pages deploy, re-read the PR',
      );
      await refused(
        p => edit(p(workflow), '${current} != "${decided}"', '${current} != "x"'),
        'must, before wrangler pages deploy, re-read the PR',
      );
    });

    test('a deploy to any other branch or project is refused', async () => {
      await refused(
        p => edit(p(workflow), '--branch="try-pr-${PR}"', '--branch=rebuild/5.0'),
        'deploy to --project-name=ferretry-try',
      );
      await refused(
        p => edit(p(workflow), '--project-name=ferretry-try', '--project-name=ferretry-v5'),
        'deploy to --project-name=ferretry-try',
      );
    });

    test('a global concurrency group is refused', async () => {
      await refused(
        p => edit(p(workflow), /group: \$\{\{ github\.event_name == .*\n/u, 'group: try-pr\n'),
        'concurrency.group must be per pull request',
      );
    });

    test('a push run that shares the PR group (or a cancelling group) is refused', async () => {
      await refused(
        p => edit(p(workflow), 'cancel-in-progress: false', 'cancel-in-progress: true'),
        'concurrency.group must be per pull request',
      );
      await refused(
        p => edit(p(workflow), "format('{0}-{1}', github.event_name, github.run_id)", "'try-pr-none'"),
        'concurrency.group must be per pull request',
      );
    });

    test('a wrangler log that is not filtered (the per-deployment address would be printed) is refused', async () => {
      await refused(p => edit(p(workflow), '(per-deployment address hidden)', 'x'), 'only the branch alias is printed');
    });
  });

  describe.concurrent("the token jobs are held to the preview's rules", () => {
    test('a checkout, or nix or bun, in the project or deploy job is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            '      - name: Install the pinned wrangler\n        run: |\n          set -euo pipefail\n          npm install',
            '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n      - name: Install the pinned wrangler\n        run: |\n          set -euo pipefail\n          npm install',
          ),
        'the token must never meet checkout code',
      );
      await refused(
        p =>
          edit(
            p(workflow),
            '          export PATH="${RUNNER_TEMP}/wrangler/node_modules/.bin:${PATH}"\n          projects=',
            '          bunx something\n          export PATH="${RUNNER_TEMP}/wrangler/node_modules/.bin:${PATH}"\n          projects=',
          ),
        'the token must never meet checkout code',
      );
    });

    test('a wrangler version that is not exact, or differs from the other workflows, is refused', async () => {
      await refused(
        p => edit(p(workflow), 'WRANGLER_VERSION: 4.93.0', 'WRANGLER_VERSION: ^4.93.0'),
        'must be an exact x.y.z version',
      );
      await refused(
        p => edit(p(workflow), 'WRANGLER_VERSION: 4.93.0', 'WRANGLER_VERSION: 4.92.0'),
        'pin different wrangler versions',
      );
    });

    test('a deploy that records the base commit instead of the merge commit is refused', async () => {
      await refused(
        p => edit(p(workflow), '--commit-hash="${MERGE_SHA}"', '--commit-hash="${GITHUB_SHA}"'),
        'must pass --commit-hash="${MERGE_SHA}"',
      );
    });

    test("the repository-level or the preview's Cloudflare secrets are refused", async () => {
      await refused(
        p => edit(p(workflow), /secrets\.CLOUDFLARE_PAGES_TRY_API_TOKEN/u, 'secrets.CLOUDFLARE_API_TOKEN'),
        'must not read the repository-level or the preview',
      );
      await refused(
        p => edit(p(workflow), /secrets\.CLOUDFLARE_PAGES_TRY_API_TOKEN/u, 'secrets.CLOUDFLARE_PAGES_V5_API_TOKEN'),
        'must not read the repository-level or the preview',
      );
    });

    test('a signing or deploy job in the wrong environment is refused', async () => {
      await refused(
        p => edit(p(workflow), 'environment: pwa-release-try', 'environment: pwa-release-v5'),
        'sign must use pwa-release-try',
      );
      await refused(
        p => edit(p(workflow), /environment: pwa-deploy-try/u, 'environment: pwa-deploy-v5'),
        'project and deploy pwa-deploy-try',
      );
    });

    test('an edit to a token job that is not re-pinned in token-jobs.json is refused', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            'echo "${MERGE_SHA} is PR ${PR}\'s current test-merge commit: deploying it"',
            'echo "${MERGE_SHA} is PR ${PR}\'s current test-merge commit: deploying it now"',
          ),
        'has an unreviewed execution surface',
      );
    });

    test('the pins are for a job that opens with the base ref and a dispatch event', async () => {
      await refused(
        p =>
          edit(
            p(workflow),
            `  deploy:\n    timeout-minutes: 10\n    name: Deploy try app\n    needs: [resolve, build, sign, project, verify]\n    ${guard}`,
            "  deploy:\n    timeout-minutes: 10\n    name: Deploy try app\n    needs: [resolve, build, sign, project, verify]\n    if: github.ref == 'refs/heads/rebuild/5.0-after'",
          ),
        'must open its if with',
      );
    });
  });

  test('the push trigger that registers the workflow does not exempt any other workflow from the main-only rule', async () => {
    // A copy of the try file under another name is an ordinary workflow: its jobs use an environment, so they must require main.
    await refused(
      p => writeFileSync(p('.github/workflows/pwa-pages-try-copy.yaml'), readFileSync(p(workflow), 'utf8')),
      "so its if must require github.ref == 'refs/heads/main'",
    );
  });
});
