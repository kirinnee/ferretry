import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// release-guards.sh: the deploy job's re-check against the Pages API and the token rules of the PWA deploy workflows (split out of release-guards.test.ts).

// Every test runs the whole gate (yq and jq over every workflow) at least once, and a loaded host takes seconds for it.
setDefaultTimeout(120_000);

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A throwaway checkout holding only what the gate reads: the workflows and `.releaserc.yaml`. */
function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-pwa-deploy-'));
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

describe.concurrent('the deploy job re-checks, before the upload and on every attempt, against the Pages API and the signed record', () => {
  const text = readFileSync(join(repository, '.github/workflows/pwa-pages-v5.yaml'), 'utf8');
  const stepSource = (name: string, until: string) => {
    const start = text.indexOf(`      - name: ${name}`);
    const body = text.slice(start, text.indexOf(until, start + 1));
    return {
      body,
      script: (body.split('        run: |\n')[1] ?? '')
        .split('\n')
        .map(line => (line.startsWith('          ') ? line.slice(10) : line))
        .join('\n'),
    };
  };
  const read = stepSource('Read the production deployment', '      # The artifact is readable');
  const decide = stepSource('Refuse a release that goes backwards', '      # The bytes `deploy` uploads');
  const TOKEN = 'token-not-in-args';
  const ID = 'abcd1234-0000-4000-8000-000000000000';
  const ALIAS_HOST = 'ferretry-v5.pages.dev';
  const DEPLOYMENT_HOST = `abcd1234.${ALIAS_HOST}`;

  const git = (cwd: string, ...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.invalid',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.invalid',
      },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };

  /** c1 -> c2 -> c3 on main, and d off c1 (diverged from both). */
  function repo() {
    const directory = mkdtempSync(join(tmpdir(), 'preview-live-'));
    scratch.push(directory);
    git(directory, 'init', '-q', '-b', 'main');
    const make = (message: string) => {
      git(directory, 'commit', '-q', '--allow-empty', '-m', message);
      return git(directory, 'rev-parse', 'HEAD');
    };
    const c1 = make('c1');
    const c2 = make('c2');
    const c3 = make('c3');
    git(directory, 'checkout', '-q', '-b', 'side', c1);
    const d = make('d');
    return { directory, c1, c2, c3, d };
  }

  type Answer = { status: number; body?: unknown } | 'unreachable';
  type Spec = {
    /** The Pages API's answer for the project. */
    api: Answer;
    /** The signed record at the production deployment's own URL, and at the alias (default: the same). */
    deployment?: Answer;
    alias?: Answer;
    signature?: { deployment?: Answer; alias?: Answer };
    verifies?: boolean;
    after: string;
    sequence?: number;
    /** The way in of the run (default preview) and the tag a release run is for. */
    mode?: string;
    tag?: string;
  };

  /** Runs step 1 (with the token) and, if it passes, step 2 (without any), as GitHub would, with fake curl. */
  function run(directory: string, spec: Spec) {
    for (const dir of ['scripts/ci', '.bin', '.runner']) mkdirSync(join(directory, dir), { recursive: true });
    copyFileSync(
      join(repository, 'scripts/ci/pwa-live-is-newer-release.sh'),
      join(directory, 'scripts/ci/pwa-live-is-newer-release.sh'),
    );
    writeFileSync(
      join(directory, 'scripts/ci/hosted-app-origin.sh'),
      `#!/bin/sh\nenv > .seen-by-origin\necho https://${ALIAS_HOST}\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(directory, 'scripts/ci/verify-pwa-release.sh'),
      `#!/bin/sh\nenv > .seen-by-verify\n[ -s "$1/release-manifest.json" ] && [ -s "$1/release-manifest.sig" ] && exit ${spec.verifies === false ? 1 : 0}\nexit 1\n`,
      { mode: 0o755 },
    );
    const put = (host: string, name: string, answer: Answer | undefined) => {
      if (answer === undefined || answer === 'unreachable') return;
      mkdirSync(join(directory, '.fake', host), { recursive: true });
      const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {});
      writeFileSync(join(directory, '.fake', host, name), body);
      writeFileSync(join(directory, '.fake', host, `${name}.status`), String(answer.status));
    };
    const ok: Answer = { status: 200, body: 'signature-bytes' };
    put('api', 'project', spec.api);
    put(DEPLOYMENT_HOST, 'release-manifest.json', spec.deployment);
    put(DEPLOYMENT_HOST, 'release-manifest.sig', spec.signature?.deployment ?? ok);
    put(ALIAS_HOST, 'release-manifest.json', spec.alias ?? spec.deployment);
    put(ALIAS_HOST, 'release-manifest.sig', spec.signature?.alias ?? ok);
    writeFileSync(
      join(directory, '.bin/curl'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'printf "%s\\n" "$*" >> .curl-args',
        'out=""; url=""',
        'while (($#)); do case "$1" in --output) shift; out="$1" ;; --header) shift; [[ $1 == @- ]] && cat >/dev/null ;; --write-out|--max-time|--retry) shift ;; --*) ;; *) url="$1" ;; esac; shift; done',
        'case "$url" in',
        '  https://api.cloudflare.com/client/v4/accounts/acct/pages/projects/ferretry-v5) host=api; name=project ;;',
        '  https://*) rest="${url#https://}"; host="${rest%%/*}"; name="${rest#*/}"; name="${name%%\\?*}" ;;',
        '  *) echo "unexpected url: ${url}" >&2; exit 2 ;;',
        'esac',
        '[[ -f ".fake/${host}/${name}.status" ]] || exit 6',
        'cp ".fake/${host}/${name}" "${out}"',
        'cat ".fake/${host}/${name}.status"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const output = join(directory, 'github-output');
    writeFileSync(output, '');
    const base: Record<string, string | undefined> = {
      ...process.env,
      PATH: `${join(directory, '.bin')}:${process.env.PATH ?? ''}`,
      GITHUB_OUTPUT: output,
      GITHUB_RUN_ID: '99',
      FY_APP_MAJOR: '5',
      RUNNER_TEMP: join(directory, '.runner'),
    };
    delete base.CLOUDFLARE_API_TOKEN;
    delete base.CLOUDFLARE_ACCOUNT_ID;
    const first = Bun.spawnSync(['bash', '-c', read.script], {
      cwd: directory,
      env: { ...base, CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: 'acct' },
    });
    if (first.exitCode !== 0) {
      return { step: 1, status: first.exitCode, err: first.stderr.toString(), out: '' };
    }
    const second = Bun.spawnSync(['bash', '-c', decide.script], {
      cwd: directory,
      env: {
        ...base,
        AFTER: spec.after,
        SEQUENCE: String(spec.sequence ?? 10),
        ATTEMPT: '1',
        MODE: spec.mode ?? 'preview',
        TAG: spec.tag ?? 'rebuild/preview',
      },
    });
    return {
      step: 2,
      status: second.exitCode,
      err: second.stderr.toString(),
      // The `deployment=` line (the id this job approved, for the last look in deploy) is read on its own: `out` is the skip decision.
      out: readFileSync(output, 'utf8')
        .split('\n')
        .filter(line => line.startsWith('skip='))
        .join('\n'),
      deployment: readFileSync(output, 'utf8')
        .split('\n')
        .find(line => line.startsWith('deployment=')),
      // The commit that must be live after this run (`served-app` checks the live site against it): every line written, in order.
      serves: readFileSync(output, 'utf8')
        .split('\n')
        .filter(line => line.startsWith('serves=')),
    };
  }

  const project = (deployment: unknown) => ({
    status: 200,
    body: { success: true, result: { name: 'ferretry-v5', canonical_deployment: deployment } },
  });
  const deployedAt = (commit: string | undefined, over: Record<string, unknown> = {}) => ({
    id: ID,
    url: `https://${DEPLOYMENT_HOST}`,
    project_name: 'ferretry-v5',
    deployment_trigger: { metadata: commit === undefined ? {} : { commit_hash: commit } },
    ...over,
  });
  const record = (commit: string, sequence = 5) => ({ status: 200, body: { commit, sequence } });
  const live = (commit: string, sequence = 5) => ({
    api: project(deployedAt(commit)),
    deployment: record(commit, sequence),
  });

  test('a stale gate "allow" cannot deploy once the live release has moved on: an older commit is refused', async () => {
    const r = repo();
    const result = run(r.directory, { ...live(r.c3), after: r.c2 });
    expect(result).toMatchObject({ step: 2, status: 1, out: '' });
    expect(result.err).toContain('is not an ancestor');
  });

  test('a diverged commit is refused', async () => {
    const r = repo();
    const result = run(r.directory, { ...live(r.c3), after: r.d });
    expect(result.status).toBe(1);
    expect(result.err).toContain('is not an ancestor');
  });

  test('a RELEASE whose commit is diverged from the live app is RED, with the way out', async () => {
    const r = repo();
    const result = run(r.directory, { ...live(r.c3), after: r.d, mode: 'release', tag: 'v5.0.0' });
    expect(result.status).toBe(1);
    expect(result.err).toContain('is not an ancestor');
    expect(result.err).toContain('merge the live commit into main by a normal pull request titled fix:');
  });

  test('a RELEASE older than a release that is live already is green and uploads nothing', async () => {
    const r = repo();
    git(r.directory, 'tag', 'v5.1.0', r.c3);
    const result = run(r.directory, { ...live(r.c3), after: r.d, mode: 'release', tag: 'v5.0.0' });
    expect(result).toMatchObject({ status: 0, out: 'skip=true' });
    // Overtaken: nothing is uploaded and the NEWER live commit must stay live, so that is what served-app asks for (never this run's own commit).
    expect(result.serves).toEqual([`serves=${r.c3}`]);
  });

  test('a RELEASE whose live commit carries only an OLDER or an rc tag is still red', async () => {
    const r = repo();
    git(r.directory, 'tag', 'v5.0.0-rc.1', r.c3);
    git(r.directory, 'tag', 'v5.0.0', r.c3);
    const result = run(r.directory, { ...live(r.c3), after: r.d, mode: 'release', tag: 'v5.1.0' });
    expect(result.status).toBe(1);
  });

  test('a PREVIEW run behind or diverged keeps its refusal (the gate skips it quietly before)', async () => {
    const r = repo();
    git(r.directory, 'tag', 'v5.1.0', r.c3);
    expect(run(r.directory, { ...live(r.c3), after: r.d }).status).toBe(1);
  });

  test('a descendant of the live commit with a higher sequence deploys; one that does not exceed the live sequence is refused', async () => {
    const r = repo();
    expect(run(r.directory, { ...live(r.c2, 5), after: r.c3, sequence: 6 })).toMatchObject({
      status: 0,
      out: 'skip=false',
      serves: [`serves=${r.c3}`],
    });
    for (const sequence of [5, 4]) {
      const result = run(r.directory, { ...live(r.c2, 5), after: r.c3, sequence });
      expect(result.status).toBe(1);
      expect(result.err).toContain('does not exceed the live signed sequence');
    }
  });

  test('an identical commit is a no-op: nothing is uploaded and the job stays green', async () => {
    const r = repo();
    expect(run(r.directory, { ...live(r.c3, 5), after: r.c3, sequence: 6 })).toMatchObject({
      status: 0,
      out: 'skip=true',
      serves: [`serves=${r.c3}`],
    });
  });

  test('the first deploy ever (the API shows no production deployment) deploys, and needs no record', async () => {
    const r = repo();
    expect(run(r.directory, { api: project(null), after: r.c1 })).toMatchObject({
      status: 0,
      out: 'skip=false',
      serves: [`serves=${r.c1}`],
    });
  });

  test('verify hands on the id of the deployment it approved (\"none\" before the first deploy): deploy compares it right before the upload', async () => {
    const r = repo();
    expect(run(r.directory, { api: project(null), after: r.c1 })).toMatchObject({ deployment: 'deployment=none' });
    expect(run(r.directory, { api: project(deployedAt(r.c1)), after: r.c2 })).toMatchObject({
      deployment: `deployment=${ID}`,
    });
  });

  test('step 1 fails on an API error, an unreadable or unparseable answer, or a project without the production field', async () => {
    const r = repo();
    const cases: Array<[string, Answer]> = [
      ['unreachable', 'unreachable'],
      ['HTTP 500', { status: 500, body: {} }],
      ['HTTP 403', { status: 403, body: { success: false } }],
      ['not json', { status: 200, body: 'not json' }],
      ['success false', { status: 200, body: { success: false, result: { canonical_deployment: null } } }],
      ['no production field', { status: 200, body: { success: true, result: { name: 'ferretry-v5' } } }],
    ];
    for (const [label, api] of cases) {
      const result = run(r.directory, { api, deployment: record(r.c3), after: r.c3 });
      expect({ label, step: result.step, status: result.status }).toEqual({ label, step: 1, status: 1 });
    }
  });

  test('a deployment that is not bound to this project and this address is refused: another project, a bad id, a foreign or alias URL', async () => {
    const r = repo();
    const cases: Array<[string, unknown]> = [
      [
        'wrong project name on the result',
        { ...project(deployedAt(r.c3)).body, result: { name: 'other', canonical_deployment: deployedAt(r.c3) } },
      ],
      ['wrong deployment project_name', project(deployedAt(r.c3, { project_name: 'other' })).body],
      ['id is not a deployment id', project(deployedAt(r.c3, { id: 'abcd1234' })).body],
      ['url of another deployment', project(deployedAt(r.c3, { url: `https://ffffffff.${ALIAS_HOST}` })).body],
      ['url is the mutable alias', project(deployedAt(r.c3, { url: `https://${ALIAS_HOST}` })).body],
      ['url on another host', project(deployedAt(r.c3, { url: `https://abcd1234.evil.example` })).body],
    ];
    for (const [label, body] of cases) {
      const result = run(r.directory, { api: { status: 200, body }, deployment: record(r.c3), after: r.c3 });
      expect({ label, step: result.step, status: result.status, out: result.out }).toEqual({
        label,
        step: 2,
        status: 1,
        out: '',
      });
    }
  });

  test("the deployment's own signed record must be there and verify; a missing one is never a first deploy", async () => {
    const r = repo();
    const cases: Array<[string, Partial<Spec>]> = [
      ['record 404', { deployment: { status: 404 } }],
      ['record unreachable', { deployment: 'unreachable' }],
      ['signature 404', { deployment: record(r.c3), signature: { deployment: { status: 404 } } }],
      ['does not verify', { deployment: record(r.c3), verifies: false }],
      ['commit is not an id', { deployment: record('abc') }],
      ['sequence is not a number', { deployment: { status: 200, body: { commit: r.c3, sequence: 'x' } } }],
    ];
    for (const [label, partial] of cases) {
      const result = run(r.directory, { api: project(deployedAt(r.c3)), after: r.c3, ...partial });
      expect({ label, status: result.status, out: result.out }).toEqual({ label, status: 1, out: '' });
    }
  });

  test('the deployment record must agree with the API commit, and the ALIAS record with the deployment record (a stale alias cannot authorise a rewind or a false skip)', async () => {
    const r = repo();
    // The API says c3; the deployment's own record says c2.
    expect(run(r.directory, { api: project(deployedAt(r.c3)), deployment: record(r.c2), after: r.c3 }).status).toBe(1);
    // Everything about the deployment says c3, but the alias still serves c2: not a record we can reason from.
    const staleAlias = run(r.directory, { ...live(r.c3), alias: record(r.c2), after: r.c3 });
    expect(staleAlias.status).toBe(1);
    expect(staleAlias.err).toContain('differs from the production deployment');
    // A different sequence on the alias is a difference too; a missing alias record fails.
    expect(run(r.directory, { ...live(r.c3, 5), alias: record(r.c3, 4), after: r.c3 }).status).toBe(1);
    expect(run(r.directory, { ...live(r.c3), alias: { status: 404 }, after: r.c3 }).status).toBe(1);
  });

  test("with no recorded commit hash the deployment's OWN record decides (not the alias, which must then agree)", async () => {
    const r = repo();
    const noHash = project(deployedAt(undefined));
    expect(run(r.directory, { api: noHash, deployment: record(r.c2, 5), after: r.c3, sequence: 6 })).toMatchObject({
      status: 0,
      out: 'skip=false',
    });
    // An older record at the deployment's own URL refuses a rewind even though the alias would have allowed it.
    expect(run(r.directory, { api: noHash, deployment: record(r.c3, 5), after: r.c2, sequence: 6 }).status).toBe(1);
    // An alias that is newer or older than the deployment's own record fails closed.
    expect(
      run(r.directory, { api: noHash, deployment: record(r.c3), alias: record(r.c1), after: r.c3, sequence: 6 }).status,
    ).toBe(1);
  });

  test("a recorded commit hash that is PRESENT but malformed fails; only an ABSENT hash falls back to the deployment's own record", async () => {
    const r = repo();
    for (const hash of ['abc123', '', 'Z'.repeat(40), r.c2.toUpperCase(), `${r.c2}0`, 7, true, ['x']]) {
      const result = run(r.directory, {
        api: project(deployedAt(undefined, { deployment_trigger: { metadata: { commit_hash: hash } } })),
        deployment: record(r.c2, 5),
        after: r.c3,
        sequence: 6,
      });
      expect({ hash, step: result.step, status: result.status, out: result.out }).toEqual({
        hash,
        step: 2,
        status: 1,
        out: '',
      });
    }
    // Absent and null both fall back (the record decides).
    for (const metadata of [{}, { commit_hash: null }]) {
      const absent = run(r.directory, {
        api: project(deployedAt(undefined, { deployment_trigger: { metadata } })),
        deployment: record(r.c2, 5),
        after: r.c3,
        sequence: 6,
      });
      expect(absent).toMatchObject({ status: 0, out: 'skip=false' });
    }
  });

  test('a live commit that is not in the checkout is refused, not assumed old', async () => {
    const r = repo();
    const unknown = 'f'.repeat(40);
    const result = run(r.directory, { ...live(unknown), after: r.c3 });
    expect(result.status).toBe(1);
    expect(result.err).toContain('is not in this checkout');
  });

  test('the token reaches only step 1, never an argument, and never a script run from the checkout', async () => {
    const r = repo();
    expect(run(r.directory, { ...live(r.c2, 5), after: r.c3, sequence: 6 }).status).toBe(0);
    for (const seen of ['.seen-by-origin', '.seen-by-verify']) {
      const env = readFileSync(join(r.directory, seen), 'utf8');
      expect(env).not.toContain(TOKEN);
      expect(env).not.toContain('CLOUDFLARE_');
    }
    expect(readFileSync(join(r.directory, '.curl-args'), 'utf8')).not.toContain(TOKEN);
    // Step 1 runs no script from the checkout; step 2 holds no secret at all.
    expect(read.script).not.toContain('./scripts/');
    expect(read.body).toContain('secrets.CLOUDFLARE_PAGES_V5_API_TOKEN');
    expect(decide.body).not.toContain('secrets.');
    expect(decide.script).not.toContain('CLOUDFLARE');
  });

  test('the steps sit before the upload, the upload is skipped on a no-op, and it records the commit', async () => {
    const at = (needle: string) => text.indexOf(needle);
    // Across the jobs: project reads, verify decides, deploy refuses a stale head and then uploads.
    expect(at('- name: Refuse a release that goes backwards')).toBeGreaterThan(
      at('- name: Read the production deployment'),
    );
    expect(at('name: Refuse a stale commit')).toBeGreaterThan(at('- name: Refuse a release that goes backwards'));
    expect(at('name: Deploy production bundle')).toBeGreaterThan(at('name: Refuse a stale commit'));
    // A no-op decision ("already live") skips the hand-off upload and, in deploy, the download, the install and the upload.
    expect(text).toContain("if: steps.live.outputs.skip != 'true'");
    expect(text.match(/if: needs\.verify\.outputs\.skip != 'true'/gu)).toHaveLength(4);
    expect(text).toContain('--commit-hash="${GITHUB_SHA}"');
    expect(read.script).toContain('--header @-');
  });

  test('mutation: a deploy job without the live check, or with the token in the checking step, is refused', async () => {
    const withoutRead = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/pwa-pages-v5.yaml'),
          /      - name: Read the production deployment[\s\S]*?(?=      # The artifact is readable)/u,
          '',
        ),
      ),
      ['Pages API', 'no secret'],
    );
    expect(withoutRead.status).toBe(1);
    expect(withoutRead.err).toContain('Pages API');
    const tokenInStep2 = await refusal(
      checkout(p =>
        edit(
          p('.github/workflows/pwa-pages-v5.yaml'),
          '          AFTER: ${{ github.sha }}\n          SEQUENCE:',
          '          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_PAGES_V5_API_TOKEN }}\n          AFTER: ${{ github.sha }}\n          SEQUENCE:',
        ),
      ),
      ['no secret'],
    );
    expect(tokenInStep2.status).toBe(1);
    expect(tokenInStep2.err).toContain('no secret');
  });
});

describe.concurrent('the Cloudflare token never meets checkout code (the PWA deploy workflows)', () => {
  const workflows = [
    {
      file: '.github/workflows/pwa-pages-v5.yaml',
      tokenJob: 'deploy',
      secret: 'secrets.CLOUDFLARE_PAGES_V5_API_TOKEN',
    },
  ];
  const message = 'the token must never meet checkout code';

  test('this checkout passes, and the token-holding jobs are the ones that were meant to hold it', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
    for (const { file, secret } of workflows) {
      const text = readFileSync(join(repository, file), 'utf8');
      // Every step that names the token sits in a job without checkout, nix, bun or bunx.
      const jobs = text.split(/^ {2}(?=[a-z][a-z-]*:\n)/mu).filter(job => job.includes(secret));
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) {
        const code = job.replace(/^\s*#.*$/gmu, '');
        expect(code).not.toMatch(/actions\/checkout|uses: \.\/|nix develop|\bbunx?\b|\bnpx\b/u);
      }
    }
  });

  for (const { file, tokenJob } of workflows) {
    const tokenJobStart = (text: string) => text.indexOf(`\n  ${tokenJob}:\n`) + 1;
    const addStepToTokenJob = (step: string) => (text: string) => {
      const at = tokenJobStart(text);
      const steps = text.indexOf('    steps:\n', at) + '    steps:\n'.length;
      return `${text.slice(0, steps)}${step}${text.slice(steps)}`;
    };
    const refused = async (mutate: (text: string) => string, expected: string) => {
      const result = await refusal(
        checkout(p => {
          writeFileSync(p(file), mutate(readFileSync(p(file), 'utf8')));
        }),
        [expected],
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain(expected);
    };

    test(`${file}: an actions/checkout step in the token job is refused`, async () => {
      await refused(
        addStepToTokenJob(
          '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n        with:\n          persist-credentials: false\n',
        ),
        message,
      );
    });

    test(`${file}: a local action (the nix installer) in the token job is refused`, async () => {
      await refused(addStepToTokenJob('      - uses: ./.github/actions/install-nix\n'), message);
    });

    test(`${file}: nix develop, bunx or npx in a token job's run step is refused`, async () => {
      await Promise.all(
        [...['nix develop .#ci -c true', 'bunx wrangler --version', 'npx --yes wrangler --version']].map(
          async command => {
            await refused(addStepToTokenJob(`      - name: sneaky\n        run: ${command}\n`), message);
          },
        ),
      );
    });

    test(`${file}: a secret in the job-level env (so the install step holds it) is refused`, async () => {
      await refused(text => {
        const at = tokenJobStart(text);
        const runsOn = text.indexOf('    runs-on:', at);
        return `${text.slice(0, runsOn)}    env:\n      LEAK: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n${text.slice(runsOn)}`;
      }, 'job-level env');
    });

    test(`${file}: a wrangler that is not installed at the pinned version first is refused`, async () => {
      await refused(
        text => text.replace(/--save-exact "wrangler@\$\{WRANGLER_VERSION\}"/gu, '--save-exact wrangler@latest'),
        'WRANGLER_VERSION',
      );
      await refused(text => text.replace(/ --ignore-scripts/gu, ''), 'without first installing');
    });

    test(`${file}: a wrangler version that is not exact is refused`, async () => {
      await Promise.all(
        [...['^4.93.0', 'latest', '4', '4.93']].map(async version => {
          await refused(
            text => text.replace(/WRANGLER_VERSION: [^\n]+/u, `WRANGLER_VERSION: ${version}`),
            'exact x.y.z',
          );
        }),
      );
    });

    // The Opus (miriah) security round: each gap in the guard has a mutation that was GREEN (wrongly accepted) before.
    /** A new job in the workflow, inserted before the token job, with the given body lines (already indented 4). */
    const addJob = (name: string, body: string) => (text: string) => {
      const at = tokenJobStart(text);
      const guard = file.includes('-v5')
        ? "(github.ref == 'refs/heads/rebuild/preview' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v') && !contains(github.ref_name, '-')))"
        : "github.ref == 'refs/heads/main'";
      return `${text.slice(0, at)}  ${name}:\n    if: ${guard}\n${body}\n${text.slice(at)}`;
    };
    const checkoutSha = 'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09';
    const holderMessage = 'job evil holds the Cloudflare token';

    describe.concurrent(`${file}: the guard recognises a token holder however the secret is spelled`, () => {
      for (const spelling of [
        '${{ Secrets.cloudflare_api_token }}',
        '${{ SECRETS.CLOUDFLARE_API_TOKEN }}',
        "${{ secrets['CLOUDFLARE_API_TOKEN'] }}",
        '${{ secrets["CLOUDFLARE_API_TOKEN"] }}',
        '${{ toJSON(secrets) }}',
        '${{ TOJSON(SECRETS) }}',
        '${{ fromJson(toJson(secrets)).CLOUDFLARE_API_TOKEN }}',
        '${{ FromJSON(ToJSON(Secrets)).x }}',
      ]) {
        test(`a checkout job that reads ${spelling} is a token holder and is refused`, async () => {
          await refused(
            addJob(
              'evil',
              `    runs-on: ubuntu-latest\n    steps:\n      - uses: ${checkoutSha}\n      - run: echo hi\n        env:\n          T: ${spelling}`,
            ),
            holderMessage,
          );
        });
      }
    });

    test(`${file}: a job that calls a reusable workflow with secrets: inherit (or a token secret) is a holder and is refused`, async () => {
      await refused(
        addJob('evil', '    uses: ./.github/workflows/x.yaml\n    secrets: inherit'),
        `${holderMessage} and calls a reusable workflow`,
      );
      await refused(
        addJob(
          'evil',
          '    uses: ./.github/workflows/x.yaml\n    secrets:\n      T: ${{ SECRETS.CLOUDFLARE_API_TOKEN }}',
        ),
        `${holderMessage} and calls a reusable workflow`,
      );
      await refused(
        addJob('evil', '    uses: someone/else/.github/workflows/x.yaml@main\n    secrets: INHERIT'),
        `${holderMessage} and calls a reusable workflow`,
      );
    }, 60_000);

    test(`${file}: a token job may use only the pinned download-artifact and upload-artifact actions`, async () => {
      await Promise.all(
        [
          ...[
            'actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830',
            'someone/else@0123456789abcdef0123456789abcdef01234567',
            'someone/else/.github/actions/composite@0123456789abcdef0123456789abcdef01234567',
            'actions/download-artifact@v4',
            'actions/upload-artifact@main',
            'docker://alpine:3',
          ],
        ].map(async uses => {
          await refused(addStepToTokenJob(`      - uses: ${uses}\n`), 'not on the allow-list');
        }),
      );
    }, 60_000);

    test(`${file}: npm exec, npm x, git clone and gh repo clone in a token job's run step are refused`, async () => {
      await Promise.all(
        [
          ...[
            'npm exec wrangler -- --version',
            'npm x wrangler --version',
            'npm --yes exec wrangler',
            'git clone https://example.com/x.git',
            'gh repo clone someone/else',
          ],
        ].map(async command => {
          await refused(addStepToTokenJob(`      - name: sneaky\n        run: ${command}\n`), message);
        }),
      );
    }, 60_000);

    test(`${file}: a secret in the job-level env is refused however it is spelled (bracket form, toJSON)`, async () => {
      await Promise.all(
        [...["${{ secrets['CLOUDFLARE_API_TOKEN'] }}", '${{ toJSON(secrets) }}', '${{ Secrets.X }}']].map(
          async spelling => {
            await refused(text => {
              const at = tokenJobStart(text);
              const runsOn = text.indexOf('    runs-on:', at);
              return `${text.slice(0, runsOn)}    env:\n      LEAK: ${spelling}\n${text.slice(runsOn)}`;
            }, 'job-level env');
          },
        ),
      );
    }, 60_000);

    test(`${file}: a secret in the workflow-level env is refused however it is spelled (bracket form, toJSON)`, async () => {
      await Promise.all(
        [...["${{ secrets['CLOUDFLARE_API_TOKEN'] }}", '${{ toJSON(secrets) }}']].map(async spelling => {
          await refused(
            text => text.replace(/(WRANGLER_VERSION: [^\n]+)/u, `$1\n  LEAK: ${spelling}`),
            'a secret at workflow level',
          );
        }),
      );
    }, 60_000);

    test(`${file}: the install step holding a bracket-form secret is not a secret-free install`, async () => {
      await refused(
        text =>
          text.replace(
            '      - name: Install the pinned wrangler\n',
            "      - name: Install the pinned wrangler\n        env:\n          LEAK: ${{ secrets['SOME_OTHER_SECRET'] }}\n",
          ),
        'without first installing',
      );
    });

    test(`${file}: a wrangler pages deploy without --commit-hash="\${GITHUB_SHA}" is refused`, async () => {
      await refused(text => text.replace(/ --commit-hash="\$\{GITHUB_SHA\}"/u, ''), 'commit-hash');
    });
  }

  test('the token workflows must pin the same wrangler', async () => {
    const result = await refusal(
      checkout(p =>
        edit(p('.github/workflows/relay-hosted.yaml'), /WRANGLER_VERSION: [^\n]+/u, 'WRANGLER_VERSION: 4.92.0'),
      ),
      ['pin different wrangler versions'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('pin different wrangler versions');
  });

  test('a token secret read in no job at all fails the check instead of passing it vacuously', async () => {
    const result = await gate(
      checkout(p => edit(p('.github/workflows/pwa-pages-v5.yaml'), /secrets\.CLOUDFLARE_/gu, 'secrets.RENAMED_')),
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('no job reads a CLOUDFLARE secret');
  });

  test('the preview deploy job needs verify, and its hand-off artifacts are scoped to the attempt', async () => {
    const file = '.github/workflows/pwa-pages-v5.yaml';
    const unscoped = await refusal(
      checkout(p =>
        edit(p(file), 'name: pwa-release-verified-${{ github.run_attempt }}', 'name: pwa-release-verified'),
      ),
      ['github.run_attempt', 'deploy must need both'],
    );
    expect(unscoped.status).toBe(1);
    expect(unscoped.err).toContain('github.run_attempt');
    const unneeded = await refusal(
      checkout(p =>
        edit(
          p(file),
          'needs: [gate, build, sign, project, verify, public-build, wait-release]',
          'needs: [gate, build, sign, project, public-build, wait-release]',
        ),
      ),
      ['deploy must need both'],
    );
    expect(unneeded.status).toBe(1);
    expect(unneeded.err).toContain('deploy must need both');
  });
});
