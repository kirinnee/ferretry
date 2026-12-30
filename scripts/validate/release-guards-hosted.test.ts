import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, refusal, repository } from './release-guards-kit.ts';

// release-guards.sh: the Pages project answer and the hosted relay and link-store workflows' token rules (split out of release-guards.test.ts);
// what the token job runs and takes over is in release-guards-token-job.test.ts.

// Every test runs the whole gate (yq and jq over every workflow) at least once, and a loaded host takes seconds for it.
setDefaultTimeout(120_000);

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A throwaway checkout holding only what the gate reads: the workflows and `.releaserc.yaml`. */
function checkout(mutate: (path: (file: string) => string) => void = () => {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'release-guards-hosted-'));
  scratch.push(directory);
  mkdirSync(join(directory, '.github'), { recursive: true });
  cpSync(join(repository, '.github/workflows'), join(directory, '.github/workflows'), { recursive: true });
  cpSync(join(repository, '.releaserc.yaml'), join(directory, '.releaserc.yaml'));
  cpSync(join(repository, '.goreleaser.yaml'), join(directory, '.goreleaser.yaml'));
  mutate(file => join(directory, file));
  return directory;
}

describe.concurrent('the Pages project answer leaves the token job only as what the decision reads', () => {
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

  test('the deployment configuration (environment variables) never reaches the artifact', async () => {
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

  test('no production deployment stays null, and a deployment with no recorded hash keeps an empty metadata object', async () => {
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

// End-list E11. The PRODUCTION token (repository-level CLOUDFLARE_API_TOKEN) is also read by the two hosted-Worker
// workflows. Each of these mutations is the shape those workflows had before (a token job that checks out and runs
// `nix develop`), or a one-step slide back to it; every one was GREEN under the PWA-only guard.
describe.concurrent('the Cloudflare token never meets checkout code (the hosted relay and link-store workflows)', () => {
  const workers = [
    { file: '.github/workflows/relay-hosted.yaml', tokenJob: 'deploy' },
    { file: '.github/workflows/relay-hosted.yaml', tokenJob: 'tunnel-accounts' },
    { file: '.github/workflows/link-store-hosted.yaml', tokenJob: 'deploy' },
  ];
  const message = 'the token must never meet checkout code';
  const checkoutSha = 'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09';

  const refused = async (file: string, mutate: (text: string) => string, expected: string) => {
    const result = await refusal(
      checkout(p => {
        writeFileSync(p(file), mutate(readFileSync(p(file), 'utf8')));
      }),
      [expected],
    );
    expect(result.status, result.err).toBe(1);
    expect(result.err).toContain(expected);
  };
  const addStep = (job: string, step: string) => (text: string) => {
    const at = text.indexOf(`\n  ${job}:\n`) + 1;
    const steps = text.indexOf('    steps:\n', at) + '    steps:\n'.length;
    return `${text.slice(0, steps)}${step}${text.slice(steps)}`;
  };

  test('this checkout passes: the jobs that hold the token have no checkout code, and the build jobs hold no secret', async () => {
    expect(await gate(checkout())).toMatchObject({ status: 0 });
    for (const file of new Set(workers.map(w => w.file))) {
      const text = readFileSync(join(repository, file), 'utf8');
      const jobs = text.split(/^ {2}(?=[a-z][a-z-]*:\n)/mu).filter(job => /secrets\.CLOUDFLARE/u.test(job));
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) {
        const code = job.replace(/^\s*#.*$/gmu, '');
        expect(code).not.toMatch(/actions\/checkout|uses: \.\/|nix develop|\bbunx?\b|\bnpx\b/u);
      }
    }
  });

  for (const { file, tokenJob } of workers) {
    const name = `${file} (${tokenJob})`;

    test(`${name}: an actions/checkout step in the token job is refused`, async () => {
      await refused(
        file,
        addStep(
          tokenJob,
          `      - uses: ${checkoutSha} # v5.1.0\n        with:\n          persist-credentials: false\n`,
        ),
        message,
      );
    });

    test(`${name}: the nix installer in the token job is refused`, async () => {
      await refused(file, addStep(tokenJob, '      - uses: ./.github/actions/install-nix\n'), message);
    });

    test(`${name}: nix develop, bun, bunx or npx in a token job's run step is refused`, async () => {
      await Promise.all(
        [...['nix develop .#ci -c true', 'bun install', 'bunx wrangler --version', 'npx wrangler']].map(
          async command => {
            await refused(file, addStep(tokenJob, `      - name: sneaky\n        run: ${command}\n`), message);
          },
        ),
      );
    });

    test(`${name}: wrangler that is not installed at the pinned version first is refused`, async () => {
      await refused(
        file,
        text => text.replace(/--save-exact "wrangler@\$\{WRANGLER_VERSION\}"/gu, '--save-exact wrangler@latest'),
        'WRANGLER_VERSION',
      );
      await refused(file, text => text.replace(/ --ignore-scripts/gu, ''), 'without first installing');
    });
  }

  test('a wrangler deploy in a token job without --no-bundle (it would bundle the handed-over module itself) is refused', async () => {
    await Promise.all(
      [...['.github/workflows/relay-hosted.yaml', '.github/workflows/link-store-hosted.yaml']].map(async file => {
        await refused(file, text => text.replace(/ --no-bundle/u, ''), '--no-bundle');
      }),
    );
  });

  test('a build job that has the checkout and reads any secret is refused', async () => {
    await Promise.all(
      [...['.github/workflows/relay-hosted.yaml', '.github/workflows/link-store-hosted.yaml']].map(async file => {
        await refused(
          file,
          addStep(
            'build',
            '      - name: leak\n        env:\n          LEAK: ${{ secrets.HOSTED_TUNNEL_ACCOUNTS }}\n        run: echo leak\n',
          ),
          'the build job must hold none',
        );
      }),
    );
  });

  test('a secret in a token job-level env (so the install step holds it) is refused', async () => {
    await Promise.all(
      [...workers].map(async ({ file, tokenJob }) => {
        await refused(
          file,
          text => {
            const at = text.indexOf(`\n  ${tokenJob}:\n`) + 1;
            const runsOn = text.indexOf('    runs-on:', at);
            return `${text.slice(0, runsOn)}    env:\n      LEAK: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n${text.slice(runsOn)}`;
          },
          'job-level env',
        );
      }),
    );
  });

  test('every workflow that holds the token pins the same wrangler', async () => {
    await refused(
      '.github/workflows/relay-hosted.yaml',
      text => text.replace(/WRANGLER_VERSION: [^\n]+/u, 'WRANGLER_VERSION: 4.92.0'),
      'pin different wrangler versions',
    );
    await refused(
      '.github/workflows/link-store-hosted.yaml',
      text => text.replace(/WRANGLER_VERSION: [^\n]+/u, 'WRANGLER_VERSION: 4.92.0'),
      'pin different wrangler versions',
    );
  });

  test('a hosted-Worker workflow that no longer reads the token at all fails instead of passing vacuously', async () => {
    await refused(
      '.github/workflows/link-store-hosted.yaml',
      text => text.replace(/secrets\.CLOUDFLARE_/gu, 'secrets.RENAMED_'),
      'no job reads a CLOUDFLARE secret',
    );
  });

  test('a removed hosted-Worker workflow is refused, not skipped', async () => {
    const result = await refusal(
      checkout(p => rmSync(p('.github/workflows/link-store-hosted.yaml'))),
      ['link-store-hosted.yaml is missing'],
    );
    expect(result.status).toBe(1);
    expect(result.err).toContain('link-store-hosted.yaml is missing');
  });

  describe.concurrent('a wrangler invocation by path or through node is a wrangler invocation', () => {
    const forms = {
      'a quoted path to the pinned install': '"${RUNNER_TEMP}/wrangler/node_modules/.bin/wrangler"',
      'an unquoted path': '${RUNNER_TEMP}/wrangler/node_modules/.bin/wrangler',
      'node on the entry script': 'node "${RUNNER_TEMP}/wrangler/node_modules/wrangler/wrangler-dist/cli.js"',
      'node on the bin script': 'node ${RUNNER_TEMP}/wrangler/node_modules/wrangler/bin/wrangler.js',
    };
    const relayFile = '.github/workflows/relay-hosted.yaml';
    const linkStoreFile = '.github/workflows/link-store-hosted.yaml';
    // One gate run costs seconds, so each form is held on the relay workflow and the first and last also on the link store's.
    const cases = Object.entries(forms).flatMap(([form, invocation], index) =>
      index === 0 || index === 2
        ? [
            { file: relayFile, form, invocation },
            { file: linkStoreFile, form, invocation },
          ]
        : [{ file: relayFile, form, invocation }],
    );
    for (const { file, form, invocation } of cases) {
      test(`${file}: ${form} runs wrangler before it is installed and is refused`, async () => {
        await refused(
          file,
          addStep('deploy', `      - name: early\n        run: |\n          ${invocation} --version\n`),
          'without first installing',
        );
      }, 60_000);
      test(`${file}: ${form} deploying without --no-bundle is refused`, async () => {
        await refused(
          file,
          addStep(
            'deploy',
            `      - name: bundle again\n        run: |\n          ${invocation} deploy --config wrangler.json\n`,
          ),
          '--no-bundle',
        );
      }, 60_000);
    }
    test('the tunnel-accounts job refuses a wrangler run by path before the install, too', async () => {
      await refused(
        relayFile,
        addStep(
          'tunnel-accounts',
          `      - name: early\n        run: |\n          ${forms['an unquoted path']} --version\n`,
        ),
        'without first installing',
      );
    }, 60_000);
    test('a path or node deploy WITH --no-bundle on its line passes the --no-bundle rule', async () => {
      for (const invocation of [forms['a quoted path to the pinned install'], forms['node on the entry script']]) {
        const result = await gate(
          checkout(p => {
            const path = p(relayFile);
            writeFileSync(
              path,
              addStep(
                'deploy',
                `      - name: install first\n        run: |\n          ${invocation} deploy --config wrangler.json --no-bundle\n`,
              )(readFileSync(path, 'utf8')),
            );
          }),
        );
        expect(result.err).not.toContain('must pass --no-bundle');
      }
    }, 60_000);
    test('two deploys on one run step, only one with --no-bundle, is refused', async () => {
      await refused(
        linkStoreFile,
        addStep(
          'deploy',
          '      - name: two\n        run: |\n          wrangler deploy --no-bundle\n          "${RUNNER_TEMP}/wrangler/node_modules/.bin/wrangler" deploy\n',
        ),
        '--no-bundle',
      );
    }, 60_000);
  });
});
