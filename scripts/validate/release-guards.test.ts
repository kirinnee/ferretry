import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// The two ways in of the hosted app: the exact opening of every job's `if` in pwa-pages-v5.yaml (release-guards.sh holds the same text).
const TWO_WAYS =
  "(github.ref == 'refs/heads/rebuild/preview' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v') && !contains(github.ref_name, '-')))";

// release-guards.sh: the release, preview and live-record rules. The deploy-job and token-job rules are in release-guards-pwa-deploy.test.ts and
// release-guards-hosted.test.ts, split out of this file when its measured time passed 30 s; each part builds its own throwaway checkouts.

// Every test runs the whole gate (yq and jq over every workflow) at least once, and a loaded host takes seconds for it.
setDefaultTimeout(120_000);

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A throwaway checkout holding only what the gate reads: the workflows and `.releaserc.yaml`. */
function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-'));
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
  const after = before.replace(from, to);
  if (after === before) throw new Error(`the test's edit did not apply to ${file}`);
  writeFileSync(file, after);
}

describe.concurrent('scripts/validate/release-guards.sh', () => {
  test('this checkout passes', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
  });

  test('a preview deploy that falls back to the repository-level Cloudflare token is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/pwa-pages-v5.yaml'),
          /secrets\.CLOUDFLARE_PAGES_V5_API_TOKEN \}\}\n          CLOUDFLARE_ACCOUNT_ID/u,
          'secrets.CLOUDFLARE_API_TOKEN }}\n          CLOUDFLARE_ACCOUNT_ID',
        ),
      ),
      ['must not read the repository-level CLOUDFLARE_API_TOKEN'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('must not read the repository-level CLOUDFLARE_API_TOKEN');
  });

  test('MAJOR-4 a CD job that is not behind main-only (even a new publishing job) is refused', async () => {
    const result = await refusal(
      checkout(p =>
        writeFileSync(
          p('.github/workflows/cd.yaml'),
          readFileSync(p('.github/workflows/cd.yaml'), 'utf8') +
            '  extra-publish:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo publish\n',
        ),
      ),
      ['not behind main-only', 'extra-publish'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('not behind main-only');
    expect(result.err).toContain('extra-publish');
  });

  test('a CD compile that no longer waits for the main-only proof is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.github/workflows/cd.yaml'), '    needs: main-only\n', '')),
      ['job compile must need main-only'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('job compile must need main-only');
  });

  test('a CD main-only job that stops proving ancestry is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.github/workflows/cd.yaml'), /merge-base --is-ancestor/gu, 'rev-parse')),
      ['ancestor of origin/main'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('ancestor of origin/main');
  });

  describe.concurrent('a vX.Y.Z-rc.N pre-release from rebuild/5.0-after reaches no v4 machine', () => {
    test('main-only that admits any other tag with a "-" is refused', async () => {
      const result = await refusal(
        checkout(p => edit(p('.github/workflows/cd.yaml'), String.raw`-rc\.[0-9]+$`, String.raw`-[a-z]+\.[0-9]+$`)),
        ['only as vX.Y.Z-rc.N on origin/rebuild/5.0-after'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('only as vX.Y.Z-rc.N on origin/rebuild/5.0-after');
    });

    test('main-only that checks a pre-release against another branch is refused', async () => {
      const result = await refusal(
        checkout(p =>
          edit(p('.github/workflows/cd.yaml'), 'refs/remotes/origin/rebuild/5.0-after', 'refs/remotes/origin/main'),
        ),
        ['only as vX.Y.Z-rc.N on origin/rebuild/5.0-after'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('only as vX.Y.Z-rc.N on origin/rebuild/5.0-after');
    });

    test('a Gemfury (apt/yum) push that no longer skips a pre-release is refused', async () => {
      const result = await refusal(
        // The first such `if:` is the fury job's (sign comes after it).
        checkout(p =>
          edit(
            p('.github/workflows/cd.yaml'),
            /(\n    if: \$\{\{ !cancelled\(\) && needs\.goreleaser\.result == 'success') && !contains\(github\.ref_name, '-'\)( && needs\.goreleaser\.outputs\.held == 'false' \}\})/u,
            '$1$2',
          ),
        ),
        ['fury (apt/yum) job must skip a pre-release'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('fury (apt/yum) job must skip a pre-release');
    });

    test('a sign job that runs for a pre-release is refused', async () => {
      const result = await refusal(
        checkout(p =>
          edit(
            p('.github/workflows/cd.yaml'),
            /(nothing was cancelled\)\.\n    if: [^\n]*?) && !contains\(github\.ref_name, '-'\)/u,
            '$1',
          ),
        ),
        ['sign job must skip a pre-release'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('sign job must skip a pre-release');
    });

    test('a smoke that MACOS_SMOKE=skip could skip for a pre-release is refused', async () => {
      const result = await refusal(
        checkout(p =>
          edit(
            p('.github/workflows/cd.yaml'),
            "vars.MACOS_SMOKE != 'skip' || contains(github.ref_name, '-') }}",
            "vars.MACOS_SMOKE != 'skip' }}",
          ),
        ),
        ['a pre-release must always run the darwin smoke'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('a pre-release must always run the darwin smoke');
    });

    test('a goreleaser job that stops proving the pre-release flag is refused', async () => {
      const result = await refusal(
        checkout(p => edit(p('.github/workflows/cd.yaml'), /isPrerelease/gu, 'isDraft')),
        ['published as a GitHub pre-release'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('published as a GitHub pre-release');
    });

    test('a GoReleaser release that is not prerelease: auto is refused', async () => {
      const result = await refusal(
        checkout(p => edit(p('.goreleaser.yaml'), '  prerelease: auto\n', '')),
        ['release.prerelease must be auto'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('release.prerelease must be auto');
    });

    test('a ferretry cask that would commit a pre-release to Casks/ is refused', async () => {
      const result = await refusal(
        checkout(p => edit(p('.goreleaser.yaml'), /    skip_upload: '\{\{ if eq \.Env\.FY_RELEASE_HELD[^\n]*\n/u, '')),
        ['skip_upload auto'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('skip_upload auto');
    });
  });

  test('a Release job that stops repeating the branch is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(p('.github/workflows/release.yaml'), " && github.event.workflow_run.head_branch == 'main'", ''),
      ),
      ["head_branch == 'main'"],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain("head_branch == 'main'");
  });

  test('a Release triggered from another branch is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.github/workflows/release.yaml'), 'branches: [main]', 'branches: [main, rebuild/5.0]')),
      ['must run only after CI on main'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('must run only after CI on main');
  });

  test('semantic-release configured for another branch is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.releaserc.yaml'), 'branches:\n  - main\n', 'branches:\n  - main\n  - rebuild/5.0\n')),
      ['.releaserc.yaml must release main alone'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('.releaserc.yaml must release main alone');
  });

  test('a secret-holding job with no main guard is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/relay-hosted.yaml'),
          /(name: Runtime Control\n    if: >-\n)      github\.ref == 'refs\/heads\/main' &&\n/,
          '$1',
        ),
      ),
      ['relay-hosted.yaml: job control'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('relay-hosted.yaml: job control');
  });

  test('a tag trigger outside CD is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.github/workflows/ci.yaml'), 'on:\n  push:\n', "on:\n  push:\n    tags: ['v*']\n")),
      ['is triggered by a tag'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('is triggered by a tag');
  });

  test('a workflow other than CD and Release that names the cask is refused', async () => {
    const result = await refusal(
      checkout(p => edit(p('.github/workflows/realworld.yaml'), 'name: ', '# git add Casks/ferretry.rb\nname: ')),
      ['names Casks/'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('names Casks/');
  });

  const triggerMessage = 'triggered by pushes to rebuild/preview and to v*.*.* tags alone';
  const workflowPath = '.github/workflows/pwa-pages-v5.yaml';
  const triggerEdit = async (branches: string) =>
    await refusal(
      checkout(p => edit(p(workflowPath), 'branches: [rebuild/preview]', `branches: [${branches}]`)),
      [triggerMessage],
    );

  test('the preview is triggered by rebuild/preview and no other branch', async () => {
    expect(readFileSync(join(repository, workflowPath), 'utf8')).toContain(
      "    branches: [rebuild/preview]\n    tags: ['v*.*.*']\n",
    );
  });

  test('the preview triggered by main is refused', async () => {
    const result = await triggerEdit('main');
    expect(result.status).toBe(1);
    expect(result.err).toContain(triggerMessage);
  });

  test('the preview triggered by a second branch is refused', async () => {
    const result = await triggerEdit('rebuild/preview, rebuild/c58-00b');
    expect(result.status).toBe(1);
    expect(result.err).toContain(triggerMessage);
  });

  test('the old triggers, a push to rebuild/5.0 or rebuild/5.0-after, are refused (a merge must not move the preview)', async () => {
    for (const legacy of ['rebuild/5.0', 'rebuild/5.0-after', 'rebuild/preview, rebuild/5.0-after']) {
      const result = await triggerEdit(legacy);
      expect(result.status).toBe(1);
      expect(result.err).toContain(triggerMessage);
    }
  });

  test('a preview job that stops repeating the ref is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(p(workflowPath), /    needs: \[gate, build\]\n    if: [^\n]*\n/, '    needs: [gate, build]\n'),
      ),
      ['must open its if with'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('must open its if with');
  });

  test('a preview job that guards the old refs instead of the preview ref is refused', async () => {
    await Promise.all(
      [...['rebuild/5.0', 'rebuild/5.0-after', 'main']].map(async ref => {
        const result = await refusal(
          checkout(p =>
            edit(
              p(workflowPath),
              /    needs: \[gate, build\]\n    if: [^\n]*\n/,
              `    needs: [gate, build]\n    if: github.ref == 'refs/heads/${ref}'\n`,
            ),
          ),
          ['must open its if with'],
        );
        expect(result.status).toBe(1);
        expect(result.err).toContain('must open its if with');
      }),
    );
  });

  test('a preview job whose guard lets another ref ride along is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p(workflowPath),
          /    needs: \[gate, build\]\n    if: [^\n]*\n/,
          `    needs: [gate, build]\n    if: ${TWO_WAYS} || github.ref == 'refs/heads/main'\n`,
        ),
      ),
      ['followed only by && conditions'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('followed only by && conditions');
  });

  test('a preview job whose exact guard is followed by a top-level || is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p(workflowPath),
          /    needs: \[gate, build\]\n    if: [^\n]*\n/,
          `    needs: [gate, build]\n    if: ${TWO_WAYS} || github.event_name == 'push'\n`,
        ),
      ),
      ['followed only by && conditions'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('followed only by && conditions');
  });

  test('a top-level || hidden after an && condition is refused, but one inside parentheses or a string is not', async () => {
    const guard = TWO_WAYS;
    const withTail = async (tail: string) =>
      await gate(
        checkout(p =>
          edit(
            p(workflowPath),
            /    needs: \[gate, build\]\n    if: [^\n]*\n/,
            `    needs: [gate, build]\n    if: ${guard}${tail}\n`,
          ),
        ),
      );
    expect((await withTail(" && needs.gate.outputs.deploy == 'true' || github.event_name == 'push'")).status).toBe(1);
    expect((await withTail(" && needs.gate.outputs.deploy == 'true' && needs.build.result == 'success'")).status).toBe(
      0,
    );
    expect(
      (await withTail(" && (needs.gate.outputs.deploy == 'true' || needs.gate.outputs.deploy == 'yes')")).status,
    ).toBe(0);
    expect((await withTail(" && needs.gate.outputs.deploy != '||'")).status).toBe(0);
  });

  test('the preview keeps the never-backwards gate and deploys to the production branch whatever built it', async () => {
    const workflow = readFileSync(join(repository, workflowPath), 'utf8');
    // The gate refuses a push that is not a fast-forward of the LIVE commit, read from the site's signed record (a read-only compare), and fails on a read it cannot make.
    expect(workflow).toContain('compare/${live}...${AFTER}');
    expect(workflow).toContain('behind | diverged)');
    expect(workflow).toContain('unexpected compare status');
    // build, sign, project, verify, public-build, wait-release, deploy, served-app and publish-build all wait on that decision.
    expect(workflow.match(/needs\.gate\.outputs\.deploy == 'true'/gu)).toHaveLength(9);
    // A deploy still goes to the Pages project's PRODUCTION alias.
    expect(workflow).toContain('--project-name=ferretry-v5 --branch=rebuild/5.0');
    expect(workflow).not.toContain('--branch=rebuild/preview');
    expect(workflow).not.toContain('--branch=${{');
  });

  describe.concurrent('an older commit cannot publish after a newer one (stale-commit refusal before the deploy)', () => {
    const workflowFile = '.github/workflows/pwa-pages-v5.yaml';
    const staleStep =
      /      # Runs inside the serialised path[\s\S]*?          echo "\$\{GITHUB_SHA\} is the head of \$\{BRANCH\}: deploying it"\n/u;
    const refused = async (mutate: (text: string) => string) => {
      const result = await refusal(
        checkout(p => {
          writeFileSync(p(workflowFile), mutate(readFileSync(p(workflowFile), 'utf8')));
        }),
        ['an older commit must not publish after a newer one'],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain('an older commit must not publish after a newer one');
    };

    test('the workflow reads the branch head and compares it with GITHUB_SHA before wrangler pages deploy', async () => {
      const text = readFileSync(join(repository, workflowFile), 'utf8');
      const deploy = text.indexOf('wrangler pages deploy "${RUNNER_TEMP}/dist"');
      const read = text.indexOf(
        'git ls-remote --exit-code --heads "https://github.com/${REPOSITORY}" "refs/heads/${BRANCH}"',
      );
      const compare = text.indexOf('${current} != "${GITHUB_SHA}"');
      expect(read).toBeGreaterThan(0);
      expect(compare).toBeGreaterThan(read);
      expect(deploy).toBeGreaterThan(compare);
      expect(text).toContain('a newer commit ${current} is on ${BRANCH}; its own run deploys it');
      // The shared non-cancelling group stays: it serialises, the check above orders.
      expect(text).toContain('    concurrency:\n      group: pwa-pages-v5\n      cancel-in-progress: false');
      // The never-backwards gate before it compares with the last deployed commit.
      expect(text).toContain('compare/${live}...${AFTER}');
    });

    test('mutation: removing the stale-commit step is refused', async () => {
      await refused(text => {
        const next = text.replace(staleStep, '');
        if (next === text) throw new Error('the mutation did not apply');
        return next;
      });
    });

    test('mutation: moving the stale-commit step AFTER the deploy is refused', async () => {
      await refused(text => {
        const step = text.match(staleStep)?.[0];
        if (step === undefined) throw new Error('the stale-commit step was not found');
        const without = text.replace(step, '');
        return `${without.trimEnd()}\n${step}`;
      });
    });

    test('mutation: dropping the comparison with GITHUB_SHA is refused', async () => {
      await refused(text => {
        const next = text.replace('if [[ ${current} != "${GITHUB_SHA}" ]]', 'if [[ -z ${current} ]]');
        if (next === text) throw new Error('the mutation did not apply');
        return next;
      });
    });

    test('mutation: reading something other than the run branch head is refused', async () => {
      await refused(text => {
        const next = text.replace('"refs/heads/${BRANCH}")" || status=$?', '"refs/heads/main")" || status=$?');
        if (next === text) throw new Error('the mutation did not apply');
        return next;
      });
    });
  });

  test("a preview signing job that shares production's environment is refused", async () => {
    const result = await refusal(
      checkout(p =>
        edit(p('.github/workflows/pwa-pages-v5.yaml'), 'environment: pwa-release-v5', 'environment: pwa-release'),
      ),
      ['sign must use pwa-release-v5'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('sign must use pwa-release-v5');
  });
});

describe.concurrent('the honest wording about a 5.0 commit that can publish', () => {
  test('the gate says an older 5.0 commit would still publish if tagged, and that no agent tags', async () => {
    const { out } = await gate(checkout());
    expect(out).toContain('a v* tag on a 5.0 commit made before this guard would still publish');
    expect(out).toContain('no agent ever creates or pushes a tag');
  });

  test('no script claims a 5.0 commit cannot publish without the made-after qualifier', async () => {
    for (const file of ['scripts/validate/release-guards.sh']) {
      const text = readFileSync(join(repository, file), 'utf8').replace(/\n#\s*/gu, ' ');
      for (const match of text.matchAll(/cannot publish from a 5\.0 commit(?! made after this guard lands)/gu))
        throw new Error(`${file}: unqualified claim at ${match.index}`);
    }
  });
});

describe.concurrent('the preview gate compares the pushed commit with what the LIVE site says is live', () => {
  const workflowFile = join(repository, '.github/workflows/pwa-pages-v5.yaml');
  const text = readFileSync(workflowFile, 'utf8');
  const section = text.slice(text.indexOf('      - name: Apply the never-backwards rule'), text.indexOf('\n  build:'));
  const script = (section.split('        run: |\n')[1] ?? '')
    .split('\n')
    .map(line => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n');
  const [A, B, C] = ['1', '2', '3'].map(digit => digit.repeat(40)) as [string, string, string];

  type Live = {
    /** What the site answers for each file: a status and a body, or `unreachable` (curl fails). */
    manifest?: { status: number; commit?: string } | 'unreachable';
    signature?: { status: number } | 'unreachable';
    /** Whether scripts/ci/verify-pwa-release.sh accepts the downloaded record. */
    verifies?: boolean;
  };

  /**
   * Runs the workflow's own gate script in a throwaway checkout whose `curl`, `gh` and scripts are fakes. The fake `gh`
   * answers only `compare` (any other read, such as run history, fails the script); `compare` maps "<live>...<after>" to a
   * status, and a pair not in it is an unreadable compare.
   */
  function runGate(spec: { live: Live; compare?: Record<string, string>; after: string; deleted?: boolean }) {
    const directory = mkdtempSync(join(tmpdir(), 'preview-gate-'));
    scratch.push(directory);
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    mkdirSync(join(directory, 'scripts/ci'), { recursive: true });
    writeFileSync(join(directory, 'scripts/ci/hosted-app-origin.sh'), '#!/bin/sh\necho https://preview.example\n', {
      mode: 0o755,
    });
    writeFileSync(
      join(directory, 'scripts/ci/verify-pwa-release.sh'),
      `#!/bin/sh\n[ -s "$1/release-manifest.json" ] && [ -s "$1/release-manifest.sig" ] && exit ${spec.live.verifies === false ? 1 : 0}\nexit 1\n`,
      { mode: 0o755 },
    );
    const answers = {
      'release-manifest.json': spec.live.manifest,
      'release-manifest.sig': spec.live.signature ?? { status: 200 },
    };
    for (const [name, answer] of Object.entries(answers)) {
      if (answer === undefined || answer === 'unreachable') continue;
      const body =
        name === 'release-manifest.json'
          ? JSON.stringify({ commit: (answer as { commit?: string }).commit ?? C, sequence: 3 })
          : 'signature-bytes';
      writeFileSync(join(directory, `live-${name}`), body);
      writeFileSync(join(directory, `live-${name}.status`), String((answer as { status: number }).status));
    }
    for (const [pair, status] of Object.entries(spec.compare ?? {})) {
      writeFileSync(join(directory, `compare-${pair}.json`), JSON.stringify({ status }));
    }
    writeFileSync(
      join(bin, 'curl'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'out=""; url=""',
        'while (($#)); do case "$1" in --output) shift; out="$1" ;; --write-out|--max-time|--retry|--header) shift ;; --*) ;; *) url="$1" ;; esac; shift; done',
        `dir=${JSON.stringify(directory)}`,
        'name="${url##*/}"; name="${name%%\\?*}"',
        '[[ -f ${dir}/live-${name}.status ]] || exit 6',
        'cp "${dir}/live-${name}" "${out}"',
        'cat "${dir}/live-${name}.status"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, 'gh'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'url=""; filter=""',
        'while (($#)); do case "$1" in api|--paginate) ;; --jq) shift; filter="$1" ;; *) [[ -z $url ]] && url="$1" ;; esac; shift; done',
        `dir=${JSON.stringify(directory)}`,
        'case "$url" in',
        '  */compare/*) file="${dir}/compare-${url#*/compare/}.json" ;;',
        '  *) echo "the gate must not read anything but compare, got: ${url}" >&2; exit 2 ;;',
        'esac',
        '[[ -f ${file} ]] || { echo "no fixture for ${url}" >&2; exit 1; }',
        'jq -r "${filter}" "${file}"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const output = join(directory, 'github-output');
    writeFileSync(output, '');
    const result = Bun.spawnSync(['bash', '-c', script], {
      cwd: directory,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: output,
        GH_TOKEN: 'unused',
        DELETED: spec.deleted === true ? 'true' : 'false',
        AFTER: spec.after,
        REPOSITORY: 'example/repo',
        RUN_ID: '99',
        MODE: 'preview',
        TAG: 'rebuild/preview',
      },
    });
    return { status: result.exitCode, err: result.stderr.toString(), deploy: readFileSync(output, 'utf8').trim() };
  }

  const liveC: Live = { manifest: { status: 200, commit: C } };

  test("what is live is the live record's commit: B (older than the live C) deploys nothing, whatever the run history says", async () => {
    // This one fixture stands for each history the old run-based lookup got wrong: C deployed by the legacy per-merge
    // trigger on another branch, C's run cancelled while finishing, and C's run later re-run and failed. The gate reads
    // no run history at all (its fake gh refuses everything but compare), so none of them can hide C.
    const result = runGate({ live: liveC, compare: { [`${C}...${B}`]: 'behind' }, after: B });
    expect(result).toMatchObject({ status: 0, deploy: 'deploy=false' });
    expect(result.err).toBe('');
  });

  test('a descendant of the live commit deploys, and so does the live commit itself (the kit still needs its green run)', async () => {
    expect(runGate({ live: liveC, compare: { [`${C}...${A}`]: 'ahead' }, after: A })).toMatchObject({
      status: 0,
      deploy: 'deploy=true',
    });
    expect(runGate({ live: liveC, compare: { [`${C}...${C}`]: 'identical' }, after: C })).toMatchObject({
      status: 0,
      deploy: 'deploy=true',
    });
  });

  test('a diverged commit deploys nothing', async () => {
    expect(runGate({ live: liveC, compare: { [`${C}...${B}`]: 'diverged' }, after: B }).deploy).toBe('deploy=false');
  });

  test('a 404 for the manifest passes the PRE-FILTER only (the deploy job reads the Pages API and is the authority)', async () => {
    expect(runGate({ live: { manifest: { status: 404 } }, after: A })).toMatchObject({
      status: 0,
      deploy: 'deploy=true',
    });
  });

  test('the live record is read as unproven unless it is reachable, a 200, signed and names a commit: every other state fails the job', async () => {
    const cases: Array<[string, Live]> = [
      ['manifest unreachable', { manifest: 'unreachable' }],
      ['manifest HTTP 500', { manifest: { status: 500 } }],
      ['manifest redirected', { manifest: { status: 301 } }],
      ['signature unreachable', { manifest: { status: 200, commit: C }, signature: 'unreachable' }],
      ['signature missing (404)', { manifest: { status: 200, commit: C }, signature: { status: 404 } }],
      ['record does not verify', { manifest: { status: 200, commit: C }, verifies: false }],
      ['commit is not a full id', { manifest: { status: 200, commit: 'abc123' } }],
    ];
    for (const [label, live] of cases) {
      const result = runGate({ live, compare: { [`${C}...${B}`]: 'ahead' }, after: B });
      expect({ label, status: result.status, deploy: result.deploy }).toEqual({ label, status: 1, deploy: '' });
    }
  });

  test('a compare it cannot read, or a status it does not know, fails the job instead of guessing', async () => {
    const unreadable = runGate({ live: liveC, after: B });
    expect(unreadable.status).not.toBe(0);
    expect(unreadable.deploy).toBe('');
    const unknown = runGate({ live: liveC, compare: { [`${C}...${B}`]: 'mystery' }, after: B });
    expect(unknown.status).toBe(1);
    expect(unknown.err).toContain('unexpected compare status');
    expect(unknown.deploy).toBe('');
  });

  test('a deleted ref deploys nothing', async () => {
    expect(runGate({ live: liveC, after: A, deleted: true })).toMatchObject({ status: 0, deploy: 'deploy=false' });
  });

  test("the live record is proved with the deploy job's own script before its commit is read, and event.before is not read", async () => {
    expect(section.indexOf('./scripts/ci/verify-pwa-release.sh')).toBeGreaterThan(0);
    expect(section.indexOf('./scripts/ci/verify-pwa-release.sh')).toBeLessThan(section.indexOf("jq -er '.commit'"));
    expect(section).toContain('./scripts/ci/hosted-app-origin.sh');
    expect(text).not.toContain('github.event.before }}');
    expect(script).not.toContain('BEFORE');
    expect(script).not.toContain('actions/runs');
  });

  test('there is no manual trigger, and the gate needs no more than contents: read', async () => {
    expect(text).not.toMatch(/^  workflow_dispatch:/mu);
    const gateJob = text.slice(text.indexOf('\n  gate:\n'), text.indexOf('\n  build:\n'));
    expect(gateJob).toContain('    permissions:\n      contents: read\n    runs-on:');
  });

  test('mutation: a workflow with a workflow_dispatch trigger is refused', async () => {
    const result = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/pwa-pages-v5.yaml'),
          '    branches: [rebuild/preview]\n',
          '    branches: [rebuild/preview]\n  workflow_dispatch:\n',
        ),
      ),
      ['only by a push'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('only by a push');
  });
});
