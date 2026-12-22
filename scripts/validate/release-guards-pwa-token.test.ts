import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkout, edit, gate, removeCheckouts, repository, scratch } from './release-guards-checkout.ts';

// Every test runs the whole gate (yq and jq over every workflow) at least once, and a loaded host takes seconds for it.
setDefaultTimeout(120_000);
afterAll(removeCheckouts);

describe('the Cloudflare token never meets checkout code (both PWA deploy workflows)', () => {
  const workflows = [
    { file: '.github/workflows/pwa-pages.yaml', tokenJob: 'deploy', secret: 'secrets.CLOUDFLARE_API_TOKEN' },
    {
      file: '.github/workflows/pwa-pages-v5.yaml',
      tokenJob: 'deploy',
      secret: 'secrets.CLOUDFLARE_PAGES_V5_API_TOKEN',
    },
  ];
  const message = 'the token must never meet checkout code';

  test('this checkout passes, and the token-holding jobs are the two that were meant to hold it', () => {
    expect(gate(checkout())).toMatchObject({ status: 0 });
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
    const refused = (mutate: (text: string) => string, expected: string) => {
      const result = gate(
        checkout(p => {
          writeFileSync(p(file), mutate(readFileSync(p(file), 'utf8')));
        }),
      );
      expect(result.status).toBe(1);
      expect(result.err).toContain(expected);
    };

    test(`${file}: an actions/checkout step in the token job is refused`, () => {
      refused(
        addStepToTokenJob(
          '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n        with:\n          persist-credentials: false\n',
        ),
        message,
      );
    });

    test(`${file}: a local action (the nix installer) in the token job is refused`, () => {
      refused(addStepToTokenJob('      - uses: ./.github/actions/install-nix\n'), message);
    });

    test(`${file}: nix develop, bunx or npx in a token job's run step is refused`, () => {
      for (const command of ['nix develop .#ci -c true', 'bunx wrangler --version', 'npx --yes wrangler --version']) {
        refused(addStepToTokenJob(`      - name: sneaky\n        run: ${command}\n`), message);
      }
    });

    test(`${file}: a secret in the job-level env (so the install step holds it) is refused`, () => {
      refused(text => {
        const at = tokenJobStart(text);
        const runsOn = text.indexOf('    runs-on:', at);
        return `${text.slice(0, runsOn)}    env:\n      LEAK: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n${text.slice(runsOn)}`;
      }, 'job-level env');
    });

    test(`${file}: a wrangler that is not installed at the pinned version first is refused`, () => {
      refused(
        text => text.replace(/--save-exact "wrangler@\$\{WRANGLER_VERSION\}"/gu, '--save-exact wrangler@latest'),
        'WRANGLER_VERSION',
      );
      refused(text => text.replace(/ --ignore-scripts/gu, ''), 'without first installing');
    });

    test(`${file}: a wrangler version that is not exact is refused`, () => {
      for (const version of ['^4.93.0', 'latest', '4', '4.93']) {
        refused(text => text.replace(/WRANGLER_VERSION: [^\n]+/u, `WRANGLER_VERSION: ${version}`), 'exact x.y.z');
      }
    });

    // The Opus (miriah) security round: each gap in the guard has a mutation that was GREEN (wrongly accepted) before.
    /** A new job in the workflow, inserted before the token job, with the given body lines (already indented 4). */
    const addJob = (name: string, body: string) => (text: string) => {
      const at = tokenJobStart(text);
      const guard = file.includes('-v5')
        ? "github.ref == 'refs/heads/rebuild/preview'"
        : "github.ref == 'refs/heads/main'";
      return `${text.slice(0, at)}  ${name}:\n    if: ${guard}\n${body}\n${text.slice(at)}`;
    };
    const checkoutSha = 'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09';
    const holderMessage = 'job evil holds the Cloudflare token';

    describe(`${file}: the guard recognises a token holder however the secret is spelled`, () => {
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
        test(`a checkout job that reads ${spelling} is a token holder and is refused`, () => {
          refused(
            addJob(
              'evil',
              `    runs-on: ubuntu-latest\n    steps:\n      - uses: ${checkoutSha}\n      - run: echo hi\n        env:\n          T: ${spelling}`,
            ),
            holderMessage,
          );
        });
      }
    });

    test(`${file}: a job that calls a reusable workflow with secrets: inherit (or a token secret) is a holder and is refused`, () => {
      refused(
        addJob('evil', '    uses: ./.github/workflows/x.yaml\n    secrets: inherit'),
        `${holderMessage} and calls a reusable workflow`,
      );
      refused(
        addJob(
          'evil',
          '    uses: ./.github/workflows/x.yaml\n    secrets:\n      T: ${{ SECRETS.CLOUDFLARE_API_TOKEN }}',
        ),
        `${holderMessage} and calls a reusable workflow`,
      );
      refused(
        addJob('evil', '    uses: someone/else/.github/workflows/x.yaml@main\n    secrets: INHERIT'),
        `${holderMessage} and calls a reusable workflow`,
      );
    }, 60_000);

    test(`${file}: a token job may use only the pinned download-artifact and upload-artifact actions`, () => {
      for (const uses of [
        'actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830',
        'someone/else@0123456789abcdef0123456789abcdef01234567',
        'someone/else/.github/actions/composite@0123456789abcdef0123456789abcdef01234567',
        'actions/download-artifact@v4',
        'actions/upload-artifact@main',
        'docker://alpine:3',
      ]) {
        refused(addStepToTokenJob(`      - uses: ${uses}\n`), 'not on the allow-list');
      }
    }, 60_000);

    test(`${file}: npm exec, npm x, git clone and gh repo clone in a token job's run step are refused`, () => {
      for (const command of [
        'npm exec wrangler -- --version',
        'npm x wrangler --version',
        'npm --yes exec wrangler',
        'git clone https://example.com/x.git',
        'gh repo clone someone/else',
      ]) {
        refused(addStepToTokenJob(`      - name: sneaky\n        run: ${command}\n`), message);
      }
    }, 60_000);

    test(`${file}: a secret in the job-level env is refused however it is spelled (bracket form, toJSON)`, () => {
      for (const spelling of ["${{ secrets['CLOUDFLARE_API_TOKEN'] }}", '${{ toJSON(secrets) }}', '${{ Secrets.X }}']) {
        refused(text => {
          const at = tokenJobStart(text);
          const runsOn = text.indexOf('    runs-on:', at);
          return `${text.slice(0, runsOn)}    env:\n      LEAK: ${spelling}\n${text.slice(runsOn)}`;
        }, 'job-level env');
      }
    }, 60_000);

    test(`${file}: a secret in the workflow-level env is refused however it is spelled (bracket form, toJSON)`, () => {
      for (const spelling of ["${{ secrets['CLOUDFLARE_API_TOKEN'] }}", '${{ toJSON(secrets) }}']) {
        refused(
          text => text.replace(/(WRANGLER_VERSION: [^\n]+)/u, `$1\n  LEAK: ${spelling}`),
          'a secret at workflow level',
        );
      }
    }, 60_000);

    test(`${file}: the install step holding a bracket-form secret is not a secret-free install`, () => {
      refused(
        text =>
          text.replace(
            '      - name: Install the pinned wrangler\n',
            "      - name: Install the pinned wrangler\n        env:\n          LEAK: ${{ secrets['SOME_OTHER_SECRET'] }}\n",
          ),
        'without first installing',
      );
    });

    test(`${file}: a wrangler pages deploy without --commit-hash="\${GITHUB_SHA}" is refused`, () => {
      refused(text => text.replace(/ --commit-hash="\$\{GITHUB_SHA\}"/u, ''), 'commit-hash');
    });
  }

  test('the two workflows must pin the same wrangler', () => {
    const result = gate(
      checkout(p =>
        edit(p('.github/workflows/pwa-pages.yaml'), /WRANGLER_VERSION: [^\n]+/u, 'WRANGLER_VERSION: 4.92.0'),
      ),
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('pin different wrangler versions');
  });

  test('a token secret read in no job at all fails the check instead of passing it vacuously', () => {
    const result = gate(
      checkout(p => edit(p('.github/workflows/pwa-pages.yaml'), /secrets\.CLOUDFLARE_/gu, 'secrets.RENAMED_')),
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('no job reads a CLOUDFLARE secret');
  });

  test('the preview deploy job needs verify, and its hand-off artifacts are scoped to the attempt', () => {
    const file = '.github/workflows/pwa-pages-v5.yaml';
    const unscoped = gate(
      checkout(p =>
        edit(p(file), 'name: pwa-release-verified-${{ github.run_attempt }}', 'name: pwa-release-verified'),
      ),
    );
    expect(unscoped.status).toBe(1);
    expect(unscoped.err).toContain('github.run_attempt');
    const unneeded = gate(
      checkout(p =>
        edit(p(file), 'needs: [gate, build, sign, project, verify]', 'needs: [gate, build, sign, project]'),
      ),
    );
    expect(unneeded.status).toBe(1);
    expect(unneeded.err).toContain('deploy must need both');
  });
});

describe('the Pages project answer leaves the token job only as what the decision reads', () => {
  const text = readFileSync(join(repository, '.github/workflows/pwa-pages-v5.yaml'), 'utf8');
  const start = text.indexOf('      - name: Keep only what the decision reads');
  const body = text.slice(start, text.indexOf('      - uses: actions/upload-artifact', start));
  const script = (body.split('        run: |\n')[1] ?? '')
    .split('\n')
    .map(line => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n');
  const commit = 'a'.repeat(40);

  function filtered(project: unknown) {
    const directory = mkdtempSync(join(tmpdir(), 'pages-decision-'));
    scratch.push(directory);
    writeFileSync(join(directory, 'pages-project.json'), JSON.stringify(project));
    const result = Bun.spawnSync(['bash', '-c', script], { env: { ...process.env, RUNNER_TEMP: directory } });
    expect(result.exitCode).toBe(0);
    return JSON.parse(readFileSync(join(directory, 'pages-decision', 'pages-project.json'), 'utf8')) as unknown;
  }

  test('the deployment configuration (environment variables) never reaches the artifact', () => {
    const kept = filtered({
      success: true,
      result: {
        name: 'ferretry-v5',
        deployment_configs: { production: { env_vars: { LEAK: { value: 'plaintext-value' } } } },
        canonical_deployment: {
          id: 'abcd1234-0000-4000-8000-000000000000',
          url: 'https://abcd1234.ferretry-v5.pages.dev',
          project_name: 'ferretry-v5',
          env_vars: { LEAK: { value: 'plaintext-value' } },
          deployment_trigger: { type: 'ad_hoc', metadata: { commit_hash: commit, commit_message: 'm' } },
        },
      },
    });
    expect(JSON.stringify(kept)).not.toContain('plaintext-value');
    expect(kept).toEqual({
      success: true,
      result: {
        name: 'ferretry-v5',
        canonical_deployment: {
          id: 'abcd1234-0000-4000-8000-000000000000',
          url: 'https://abcd1234.ferretry-v5.pages.dev',
          project_name: 'ferretry-v5',
          deployment_trigger: { metadata: { commit_hash: commit } },
        },
      },
    });
  });

  test('no production deployment stays null, and a deployment with no recorded hash keeps an empty metadata object', () => {
    expect(filtered({ success: true, result: { name: 'ferretry-v5', canonical_deployment: null } })).toEqual({
      success: true,
      result: { name: 'ferretry-v5', canonical_deployment: null },
    });
    const kept = filtered({
      success: true,
      result: { name: 'ferretry-v5', canonical_deployment: { id: 'x', url: 'u', project_name: 'ferretry-v5' } },
    }) as { result: { canonical_deployment: { deployment_trigger: unknown } } };
    expect(kept.result.canonical_deployment.deployment_trigger).toEqual({ metadata: {} });
  });
});
