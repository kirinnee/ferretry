import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// release-guards.sh rule 4 for the hosted app's TWO ways in (a push to rebuild/preview, a stable release tag): each mutation below turns
// the guard RED, and the checkout as committed stays green. The gate and wait SCRIPTS are tested in pwa-app-gate.test.ts.

setDefaultTimeout(120_000);

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

const workflowPath = '.github/workflows/pwa-pages-v5.yaml';
const TWO_WAYS =
  "(github.ref == 'refs/heads/rebuild/preview' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v') && !contains(github.ref_name, '-')))";

function checkout(mutate: (text: string) => string = text => text): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-app-follows-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  const file = join(directory, workflowPath);
  const before = readFileSync(file, 'utf8');
  const after = mutate(before);
  if (after === before) throw new Error('the mutation did not apply');
  writeFileSync(file, after);
  return directory;
}

/** The as-committed checkout, for the green case (no mutation). */
function untouched(): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-app-follows-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  return directory;
}

describe.concurrent('the hosted app has two ways in, and only two', () => {
  test('this checkout passes', async () => {
    expect((await gate(untouched())).status).toBe(0);
    expect(readFileSync(join(repository, workflowPath), 'utf8')).toContain(`if: ${TWO_WAYS}`);
  });

  test.each([
    [
      'a tag trigger with a wider pattern',
      (t: string) => t.replace("tags: ['v*.*.*']", "tags: ['*']"),
      'triggered by pushes to rebuild/preview and to v*.*.* tags alone',
    ],
    [
      'no tag trigger at all',
      (t: string) => t.replace("    tags: ['v*.*.*']\n", ''),
      'triggered by pushes to rebuild/preview and to v*.*.* tags alone',
    ],
    [
      'a release candidate let in (the no-dash test dropped)',
      (t: string) => t.replace(" && !contains(github.ref_name, '-')", ''),
      'must open its if with',
    ],
    [
      'a tag guard that does not need a v name',
      (t: string) => t.replace(" && startsWith(github.ref_name, 'v')", ''),
      'must open its if with',
    ],
    [
      'a job without the guard',
      (t: string) =>
        t.replace(
          `    name: Sign PWA release\n    needs: [gate, build]\n    if: ${TWO_WAYS}`,
          "    name: Sign PWA release\n    needs: [gate, build]\n    if: github.ref_type == 'tag'",
        ),
      'must open its if with',
    ],
    [
      'a third way in (a top-level ||)',
      (t: string) =>
        t.replace(
          `    name: Sign PWA release\n    needs: [gate, build]\n    if: ${TWO_WAYS}`,
          `    name: Sign PWA release\n    needs: [gate, build]\n    if: ${TWO_WAYS} || github.ref == 'refs/heads/main'`,
        ),
      'followed only by && conditions',
    ],
    [
      'the wait job dropped from the deploy needs',
      (t: string) =>
        t.replace(
          'needs: [gate, build, sign, project, verify, public-build, wait-release]',
          'needs: [gate, build, sign, project, verify, public-build]',
        ),
      'deploy must need wait-release',
    ],
    [
      'the wait job given a secret',
      (t: string) =>
        t.replace(
          '        run: ./scripts/ci/pwa-release-public.sh "${TAG}"',
          '        run: ./scripts/ci/pwa-release-public.sh "${TAG}"\n        env:\n          X: ${{ secrets.CLOUDFLARE_PAGES_V5_API_TOKEN }}',
        ),
      'deploy must need wait-release',
    ],
    [
      'the rolling build running for a tag too',
      (t: string) => t.replace(" && needs.gate.outputs.mode == 'preview'", ''),
      'for the preview way alone',
    ],
    [
      'the moved-tag refusal removed',
      (t: string) =>
        t.replace(
          "      - name: Refuse a moved tag\n        if: github.ref_type == 'tag'\n",
          '      - name: Refuse a moved tag\n        if: false\n',
        ),
      'must refuse a moved release tag',
    ],
    [
      'the branch-head check run for a tag too',
      (t: string) =>
        t.replace(
          "      - name: Refuse a stale commit\n        if: github.ref_type != 'tag'\n",
          '      - name: Refuse a stale commit\n',
        ),
      'must refuse a moved release tag',
    ],
    [
      'a workflow-level concurrency group',
      (t: string) =>
        t.replace(
          '\nenv:\n  # The major',
          '\nconcurrency:\n  group: pwa-pages-v5\n  cancel-in-progress: false\n\nenv:\n  # The major',
        ),
      'no workflow-level concurrency',
    ],
    [
      'the deploy group removed',
      (t: string) => t.replace('    concurrency:\n      group: pwa-pages-v5\n      cancel-in-progress: false\n', ''),
      'must hold the pwa-pages-v5 group',
    ],
    [
      'the deploy group cancelling',
      (t: string) =>
        t.replace(
          '      group: pwa-pages-v5\n      cancel-in-progress: false',
          '      group: pwa-pages-v5\n      cancel-in-progress: true',
        ),
      'must hold the pwa-pages-v5 group',
    ],
    [
      'the gate not running the way-in script',
      (t: string) => t.replace('        run: ./scripts/ci/pwa-app-gate.sh', '        run: echo go'),
      'the gate must run pwa-app-gate.sh',
    ],
    [
      'project run beside the 50 minutes of the wait (not after wait-release)',
      (t: string) => t.replace('needs: [gate, build, sign, wait-release]', 'needs: [gate, build, sign]'),
      'must wait for wait-release',
    ],
    [
      'project that does not require wait-release to have succeeded on a release run',
      (t: string) => t.replace(" || needs.wait-release.result == 'success')", ')'),
      'must wait for wait-release',
    ],
    [
      'the last look at the live deployment not comparing with the approved id',
      (t: string) => t.replace('${current} == "${APPROVED}"', '-n ${current}'),
      "read the project's canonical_deployment id again",
    ],
    [
      'the last look not telling to re-run ALL jobs',
      (t: string) => t.replace('re-run ALL jobs of this run, not this job alone', 'run it again'),
      "read the project's canonical_deployment id again",
    ],
    [
      'verify not handing on the approved deployment id',
      (t: string) => t.replace('      deployment: ${{ steps.live.outputs.deployment }}\n', ''),
      "read the project's canonical_deployment id again",
    ],
    [
      'the preview tag look removed from the deploy job',
      (t: string) =>
        t.replace(
          "        if: github.ref_type != 'tag' && needs.verify.outputs.skip != 'true'\n        env:\n          REPOSITORY",
          '        if: false\n        env:\n          REPOSITORY',
        ),
      "must look for a stable tag of the app's major",
    ],
    [
      'a release that is behind or diverged in the gate turned back into a quiet green',
      (t: string) =>
        t.replace(
          'if [[ ${MODE} == release ]]; then\n                # A RELEASE MUST NEVER',
          'if false; then\n                # A RELEASE MUST NEVER',
        ),
      'must go RED when the live commit is behind or diverged',
    ],
    [
      'the newer-release exception removed from verify',
      (t: string) =>
        t.replace(
          'if [[ ${MODE} == release ]] && ./scripts/ci/pwa-live-is-newer-release.sh "${live}" "${TAG}"; then',
          'if false; then',
        ),
      'must go RED when the live commit is behind or diverged',
    ],
  ] as const)('%s is refused', async (_name, mutate, message) => {
    const result = await refusal(checkout(mutate), [message]);
    expect(result.status).toBe(1);
    expect(result.err).toContain(message);
  });
});
