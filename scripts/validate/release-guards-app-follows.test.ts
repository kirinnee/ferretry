import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    [
      'verify without its status function (a skipped ancestor would skip it, green)',
      (t: string) =>
        t.replace(
          "&& !failure() && !cancelled() && needs.gate.result == 'success' && needs.build.result == 'success' && needs.sign.result == 'success' && needs.project.result == 'success'",
          "&& needs.gate.result == 'success' && needs.build.result == 'success' && needs.sign.result == 'success' && needs.project.result == 'success'",
        ),
      'every job with a skippable job in its ancestry must have !failure() && !cancelled()',
    ],
    [
      'served-app without its status function',
      (t: string) =>
        t.replace(
          "&& !failure() && !cancelled() && needs.gate.result == 'success' && needs.verify.result == 'success' && needs.deploy.result == 'success'",
          "&& needs.gate.result == 'success' && needs.verify.result == 'success' && needs.deploy.result == 'success'",
        ),
      'every job with a skippable job in its ancestry must have !failure() && !cancelled()',
    ],
    [
      'publish-build without its status function',
      (t: string) =>
        t.replace(
          "&& !failure() && !cancelled() && needs.gate.result == 'success' && (needs.public-build.result == 'success'",
          "&& needs.gate.result == 'success' && (needs.public-build.result == 'success'",
        ),
      'every job with a skippable job in its ancestry must have !failure() && !cancelled()',
    ],
    [
      'verify not naming the result of one direct need',
      (t: string) => t.replace(" && needs.project.result == 'success'\n    permissions:", '\n    permissions:'),
      'every job with a skippable job in its ancestry must have !failure() && !cancelled()',
    ],
    [
      'the outcome job dropped',
      (t: string) => t.slice(0, t.indexOf('\n  # THE RUN THAT CANNOT BE GREEN')),
      "the last job 'outcome'",
    ],
    [
      'the outcome job not looking at served-app',
      (t: string) => t.replace('[[ ${SERVED} == success ]] ||', 'true ||'),
      "the last job 'outcome'",
    ],
    [
      'the outcome job not looking at publish-build',
      (t: string) => t.replace('${PUBLISH} != success', 'false'),
      "the last job 'outcome'",
    ],
    [
      'the outcome job not receiving the deploy result',
      (t: string) => t.replace('          DEPLOY: ${{ needs.deploy.result }}\n', ''),
      "the last job 'outcome'",
    ],
    [
      'the outcome job given a permission',
      (t: string) =>
        t.replace(
          '    permissions: {}\n    runs-on: ubuntu-latest\n    steps:\n      - name: Red unless',
          '    permissions:\n      contents: read\n    runs-on: ubuntu-latest\n    steps:\n      - name: Red unless',
        ),
      "the last job 'outcome'",
    ],
    [
      'the outcome job that does not run always()',
      (t: string) => t.replace(' && always()', ''),
      "the last job 'outcome'",
    ],
    [
      'served-app back on GITHUB_SHA',
      (t: string) => t.replace('--commit "${SERVES}"', '--commit "${GITHUB_SHA}"'),
      'served-app must take the commit to expect from verify',
    ],
    [
      'served-app that does not wait for verify',
      (t: string) => t.replace('    needs: [gate, verify, deploy]\n', '    needs: [gate, deploy]\n'),
      'served-app must take the commit to expect from verify',
    ],
    [
      'verify that does not hand on serves in the overtaken path',
      (t: string) => t.replace('              serves "${live}"\n', ''),
      'verify must write serves in every path',
    ],
    [
      'verify that does not hand on serves in the normal path',
      (t: string) =>
        t.replace('          serves "${AFTER}"\n          echo "skip=false"', '          echo "skip=false"'),
      'verify must write serves in every path',
    ],
  ] as const)('%s is refused', async (_name, mutate, message) => {
    const result = await refusal(checkout(mutate), [message]);
    expect(result.status).toBe(1);
    expect(result.err).toContain(message);
  });
});

// The two last looks in the deploy job are RUN here, not only read: the step's own script, with a fake curl (the Pages API) and a fake git
// (git ls-remote --tags), so what a red or a green run does is shown, not assumed.
describe('the last looks right before the upload', () => {
  type Step = { name?: string; run?: string };
  const stepRun = (name: string): string => {
    const parsed = Bun.YAML.parse(readFileSync(join(repository, workflowPath), 'utf8')) as {
      jobs: { deploy: { steps: Step[] } };
    };
    const step = parsed.jobs.deploy.steps.find(candidate => candidate.name?.startsWith(name));
    if (step?.run === undefined) throw new Error('no such step: ' + name);
    return step.run;
  };

  const sandbox = (files: Record<string, string>): string => {
    const directory = mkdtempSync(join(tmpdir(), 'last-look-'));
    scratch.push(directory);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
    // curl: the --output file gets the body, --write-out gets the status. It reads its stdin (the token header) to the end as the real one does: a
    // fake that ends unread breaks the writer's pipe now and then, and `pipefail` turns that into "could not read".
    writeFileSync(
      join(directory, 'curl'),
      '#!/usr/bin/env bash\ncat > /dev/null\nd="$(dirname "$0")"\nwhile (($#)); do [[ $1 == --output ]] && out=$2; shift; done\n[[ -f $d/curl.fail ]] && exit 7\ncat "$d/body.json" > "$out"\ncat "$d/status"\n',
    );
    writeFileSync(
      join(directory, 'git'),
      '#!/usr/bin/env bash\nd="$(dirname "$0")"\n[[ -f $d/git.fail ]] && exit 128\ncat "$d/tags.txt"\n',
    );
    chmodSync(join(directory, 'curl'), 0o755);
    chmodSync(join(directory, 'git'), 0o755);
    return directory;
  };

  const exec = (script: string, directory: string, env: Record<string, string>) => {
    const result = Bun.spawnSync(['bash', '-c', script], {
      env: { PATH: directory + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: directory, HOME: directory, ...env },
    });
    return { status: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
  };

  const project = (deployment: unknown) =>
    JSON.stringify({ success: true, result: { name: 'ferretry-v5', canonical_deployment: deployment } });
  const look = stepRun('Last look, the live app is still the one that was checked');
  const env = (approved: string) => ({ CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'a', APPROVED: approved });
  const ID = 'abcd1234-0000-4000-8000-000000000000';

  test.each([
    ['the same deployment is still live', project({ id: ID }), '200', ID, 0, 'uploading'],
    ['nothing was live and nothing is live now ("none" is a value)', project(null), '200', 'none', 0, 'uploading'],
    [
      'ANOTHER deployment went live since verify',
      project({ id: 'ffff1234-0000-4000-8000-000000000000' }),
      '200',
      ID,
      1,
      're-run ALL jobs',
    ],
    ['something went live where nothing was approved', project({ id: ID }), '200', 'none', 1, 're-run ALL jobs'],
    ['the live deployment vanished', project(null), '200', ID, 1, 're-run ALL jobs'],
    ['verify handed on no id at all', project({ id: ID }), '200', '', 1, 're-run ALL jobs'],
    ['the Pages API answers 500', project({ id: ID }), '500', ID, 1, 'answered HTTP 500'],
    ['the answer is not a project', '{"success":false}', '200', ID, 1, 'not a project'],
  ])('%s', (_name, body, status, approved, code, words) => {
    const directory = sandbox({ 'body.json': body, status });
    const result = exec(look, directory, env(approved));
    expect(result.status).toBe(code);
    expect(result.text).toContain(words);
  });

  test('an unreachable Pages API is red, nothing is uploaded', () => {
    const directory = sandbox({ 'body.json': project(null), status: '200', 'curl.fail': '' });
    const result = exec(look, directory, env('none'));
    expect(result.status).toBe(1);
    expect(result.text).toContain('could not read the Pages project');
  });

  const tagLook = stepRun("Last look, no stable tag of the app's major yet");
  const tagEnv = { REPOSITORY: 'o/r', MAJOR: '5' };
  const listing = (...names: string[]) => names.map(name => 'a'.repeat(40) + '\trefs/tags/' + name + '\n').join('');

  test.each([
    ['no tag of the major yet', listing('v4.298.0', 'v5.0.0-rc.1', 'v5-preview'), 0],
    ['a stable tag of the major appeared', listing('v4.298.0', 'v5.0.0'), 1],
    ['a stable tag of a higher major', listing('v6.0.0'), 1],
  ])('the preview, %s', (_name, tags, code) => {
    const directory = sandbox({ 'tags.txt': tags });
    const result = exec(tagLook, directory, tagEnv);
    expect(result.status).toBe(code);
    if (code === 1) expect(result.text).toContain('the preview deploys nothing any more');
  });

  test('the preview: tags that cannot be read are red', () => {
    const directory = sandbox({ 'tags.txt': '', 'git.fail': '' });
    const result = exec(tagLook, directory, tagEnv);
    expect(result.status).toBe(1);
    expect(result.text).toContain('could not read the tags');
  });
});

describe('served-app expects the commit verify handed on, and nothing else', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(repository, '.github/workflows/pwa-pages-v5.yaml'), 'utf8')) as {
    jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
  };
  const script =
    workflow.jobs['served-app']?.steps.find(step => step.name === 'Check every accepted address')?.run ?? '';
  const newer = 'b'.repeat(40);
  const own = 'a'.repeat(40);

  // The two scripts it calls are replaced by ones that write down what they were asked.
  function run(serves: string): { status: number; asked: string } {
    const directory = mkdtempSync(join(tmpdir(), 'served-app-'));
    scratch.push(directory);
    mkdirSync(join(directory, 'scripts/ci'), { recursive: true });
    writeFileSync(join(directory, 'scripts/ci/hosted-app-origin.sh'), '#!/bin/sh\necho https://app.example\n');
    writeFileSync(join(directory, 'scripts/ci/check-served-app.sh'), '#!/bin/sh\necho "$@" >> asked\n');
    chmodSync(join(directory, 'scripts/ci/hosted-app-origin.sh'), 0o755);
    chmodSync(join(directory, 'scripts/ci/check-served-app.sh'), 0o755);
    const result = Bun.spawnSync(['bash', '-c', script], {
      cwd: directory,
      env: { PATH: process.env.PATH ?? '', SERVES: serves, GITHUB_SHA: own },
    });
    let asked = '';
    try {
      asked = readFileSync(join(directory, 'asked'), 'utf8').trim();
    } catch {
      asked = '';
    }
    return { status: result.exitCode, asked };
  }

  test('release A was overtaken by the newer B (verify handed on B): the live B is what is checked, green, never A', () => {
    expect(run(newer)).toEqual({ status: 0, asked: `https://app.example --commit ${newer}` });
  });

  test('a run that uploaded its own commit checks that commit', () => {
    expect(run(own)).toEqual({ status: 0, asked: `https://app.example --commit ${own}` });
  });

  test.each([
    ['an empty value', ''],
    ['a short value', 'abc123'],
    ['a value that is not hex', 'z'.repeat(40)],
    ['a value with a flag in it', `${own} --commit ${newer}`],
  ])('%s is red and asks nobody', (_name, value) => {
    expect(run(value)).toEqual({ status: 1, asked: '' });
  });
});
