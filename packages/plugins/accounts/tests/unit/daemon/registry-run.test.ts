import { describe, expect, test } from 'bun:test';
import type { SecretUseBoundary, SecretUseCommand } from '@ferretry/core-vault/contract';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { RegistryRunRequestSchema } from '../../../contract/registry-run.ts';
import {
  RegistryRunService,
  type RegistryRunDeps,
  type RunFolder,
} from '../../../daemon/features/registry-run/lib/service.ts';
import { npmrcText, npmTokenVariable } from '../../../daemon/features/registry-run/lib/files.ts';
import { refusedArgument } from '../../../daemon/features/registry-run/lib/guard.ts';

const ARCHIVE = await new Bun.Archive(
  { 'package/package.json': '{"name":"fixture","version":"1.0.0"}' },
  { compress: 'gzip' },
).bytes();
const TOKEN = 'DUMMY-REGISTRY-TOKEN-5d1f09aa';
const AT = '2026-12-21T09:00:00.000Z';
const LISTING = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    {
      id: 'NPM',
      label: 'npm publish',
      kind: 'api-key',
      fields: { password: true },
      factors: [],
      signIns: ['si_0000000000000001'],
      createdAt: AT,
      updatedAt: AT,
    },
  ],
  signIns: [
    {
      id: 'si_0000000000000001',
      account: 'NPM',
      place: { kind: 'site', domains: ['registry.npmjs.org'], match: [] },
      method: { kind: 'password' },
      createdAt: AT,
      updatedAt: AT,
    },
  ],
});
function world(overrides: Partial<RegistryRunDeps> = {}) {
  const calls: SecretUseCommand[] = [];
  const files: Record<string, string | Uint8Array> = {};
  const modes: Record<string, number | undefined> = {};
  const links: Record<string, string> = {};
  const audits: unknown[] = [];
  let reads = 0,
    closed = 0,
    authorized = true;
  const folder: RunFolder = {
    path: '/scratch/run1',
    makeDirectory: async (rel, mode) => {
      modes[rel] = mode;
    },
    writeFile: async (rel, data, mode) => {
      files[rel] = data;
      modes[rel] = mode;
    },
    symlink: async (rel, target) => {
      links[rel] = target;
    },
    readFile: async () => new Uint8Array(),
    anchored: (rel = '') => `/proc/1/fd/9/${rel}`,
    close: async () => {
      closed += 1;
    },
  };
  const service = new RegistryRunService({
    accounts: { listing: async () => LISTING },
    choice: { of: async () => ({ defaults: {} }) },
    switchOf: () => 'auto',
    authority: {
      acquire: async (_ferret, _signIn, _label, registry) => ({
        lease: { registry, check: async () => authorized, holds: () => authorized, claim: () => authorized },
      }),
    },
    token: async () => {
      reads += 1;
      return TOKEN;
    },
    program: async () => ({
      path: '/usr/bin/node',
      args: ['/usr/lib/node_modules/npm/bin/npm-cli.js'],
      searchPath: '/usr/bin:/bin',
      verify: async () => true,
    }),
    archive: async () => ARCHIVE,
    transport: registry => `// transport for ${registry}`,
    folder: async () => folder,
    use: async (_ferret, command, boundary: SecretUseBoundary) => {
      if (!(await boundary.verify()) || !boundary.holds()) return undefined;
      calls.push(command);
      return { outcome: 'exited', exitCode: 0, stdout: 'Vault-masked output', stderr: '', truncated: false, used: [] };
    },
    audit: async entry => {
      audits.push(entry);
    },
    ...overrides,
  });
  return {
    service,
    calls,
    files,
    modes,
    links,
    audits,
    reads: () => reads,
    closed: () => closed,
    revoke: () => {
      authorized = false;
    },
  };
}
const run = (tool: 'npm' | 'docker' = 'npm', args = ['publish', '/work/package.tgz']) =>
  RegistryRunRequestSchema.parse({ tool, args });

describe('constrained npm account use', () => {
  test('association-only hosts never select a token, and a lease for another host never admits a run', async () => {
    const associated = world({
      accounts: {
        listing: async () => ({
          ...LISTING,
          signIns: LISTING.signIns.map(si => ({
            ...si,
            place: { kind: 'site' as const, domains: ['login.example'], match: ['registry.npmjs.org'] },
          })),
        }),
      },
    });
    expect(await associated.service.run('f1', run('npm', ['whoami']))).toMatchObject({ status: 'refused' });
    expect(associated.reads()).toBe(0);
    const wrongLease = world({
      authority: {
        acquire: async () => ({
          lease: { registry: 'elsewhere.example', check: async () => true, holds: () => true, claim: () => true },
        }),
      },
    });
    expect(await wrongLease.service.run('f1', run('npm', ['whoami']))).toMatchObject({ status: 'refused' });
    expect(wrongLease.reads()).toBe(0);
  });

  test('carries the bound Node and canonical npm entry point to Vault', async () => {
    const w = world({
      program: async () => ({
        path: '/installed/node',
        args: ['/installed/npm-cli.js'],
        searchPath: '/installed',
        verify: async () => true,
      }),
    });
    expect(await w.service.run('f1', run('npm', ['whoami']))).toMatchObject({ status: 'ran' });
    expect(w.calls[0]?.command.slice(0, 5)).toEqual([
      '/installed/node',
      '--require',
      '/scratch/run1/transport.cjs',
      '/installed/npm-cli.js',
      'whoami',
    ]);
  });

  test('the final Vault admission refuses a lease whose destination no longer matches the request', async () => {
    const lease = { registry: 'registry.npmjs.org', check: async () => true, holds: () => true, claim: () => true };
    let admitted = true;
    const w = world({
      authority: { acquire: async () => ({ lease }) },
      use: async (_ferret, _command, boundary) => {
        expect(await boundary.verify()).toBe(true);
        lease.registry = 'other.example';
        expect(await boundary.verify()).toBe(false);
        admitted = boundary.holds();
        return undefined;
      },
    });
    expect(await w.service.run('f1', run('npm', ['whoami']))).toMatchObject({ status: 'refused' });
    expect(admitted).toBe(false);
    expect(w.calls).toEqual([]);
  });

  test('hands only the authenticated tarball step to Vault and writes references, never the token', async () => {
    const w = world();
    const answer = await w.service.run('f1', run());
    expect(answer).toMatchObject({ status: 'ran', exitCode: 0, account: 'npm publish', stdout: 'Vault-masked output' });
    expect(w.calls[0]?.command).toEqual([
      '/usr/bin/node',
      '--require',
      '/scratch/run1/transport.cjs',
      '/usr/lib/node_modules/npm/bin/npm-cli.js',
      'publish',
      '/scratch/run1/package.tgz',
      '--ignore-scripts=true',
      '--registry=https://registry.npmjs.org/',
    ]);
    expect(w.calls[0]?.env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/scratch/run1/home',
      NPM_CONFIG_USERCONFIG: '/scratch/run1/npmrc',
      NPM_CONFIG_GLOBALCONFIG: '/scratch/run1/global-npmrc',
      NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      NPM_CONFIG_FETCH_RETRIES: '0',
      NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
      NPM_TOKEN_0: TOKEN,
    });
    expect(w.files.npmrc).toContain('${NPM_TOKEN_0}');
    expect(w.modes).toEqual({
      home: 0o700,
      'package.tgz': 0o600,
      npmrc: 0o600,
      'global-npmrc': 0o600,
      'transport.cjs': 0o600,
    });
    expect(JSON.stringify([w.files, answer, w.audits, w.calls[0]?.command])).not.toContain(TOKEN);
    expect(w.closed()).toBe(1);
  });
  test('a daemon without the helper channel refuses every Docker request before choosing an account or opening its token', async () => {
    const w = world({
      accounts: {
        listing: async () => {
          throw new Error('must not list');
        },
      },
    });
    for (const args of [[], ['push', 'x'], ['-Htcp://remote', 'push', 'x'], ['--host=remote'], ['--context', 'other']])
      expect(await w.service.run('f1', run('docker', args))).toMatchObject({
        status: 'refused',
        why: expect.stringContaining('no authenticated credential-helper channel'),
      });
    expect(w.calls).toEqual([]);
    expect(w.reads()).toBe(0);
  });
  test('refuses missing accounts, waits and unavailable programs without opening the token', async () => {
    for (const overrides of [
      { accounts: { listing: async () => ({ accounts: [], signIns: [] }) } },
      { authority: { acquire: async () => ({ status: 'waiting' as const, request: 'a1', why: 'wait' }) } },
      { program: async () => undefined },
    ]) {
      const w = world(overrides);
      expect((await w.service.run('f1', run())).status).not.toBe('ran');
      expect(w.reads()).toBe(0);
      expect(w.calls).toEqual([]);
    }
  });
  test('refuses a login account or a provider sign-in even if it names the registry', async () => {
    const base = LISTING.accounts[0]!;
    const si = LISTING.signIns[0]!;
    for (const listing of [
      { ...LISTING, accounts: [{ ...base, kind: 'login' as const }] },
      { ...LISTING, signIns: [{ ...si, via: { account: { id: 'OTHER', label: 'provider' } } }] },
    ]) {
      const w = world({ accounts: { listing: async () => listing } });
      expect((await w.service.run('f1', run())).status).toBe('refused');
      expect(w.reads()).toBe(0);
    }
  });
  test('revocation during preparation or program verification prevents the credential use', async () => {
    const w = world({
      token: async () => {
        w.revoke();
        return TOKEN;
      },
    });
    expect((await w.service.run('f1', run())).status).toBe('refused');
    expect(w.calls).toEqual([]);
    const v = world({
      program: async () => ({
        path: '/usr/bin/node',
        args: ['/usr/lib/node_modules/npm/bin/npm-cli.js'],
        searchPath: '/usr/bin',
        verify: async () => false,
      }),
    });
    expect((await v.service.run('f1', run())).status).toBe('refused');
    expect(v.calls).toEqual([]);
    const p = world({
      folder: async () => {
        p.revoke();
        return {
          path: '/scratch',
          makeDirectory: async () => {},
          writeFile: async () => {},
          symlink: async () => {},
          readFile: async () => new Uint8Array(),
          anchored: () => '/proc/1/fd/9',
          close: async () => {},
        };
      },
    });
    expect((await p.service.run('f1', run())).status).toBe('refused');
    expect(p.reads()).toBe(0);
  });
  test('does not turn errors containing credentials into a reply; always cleans up and audits failure', async () => {
    for (const overrides of [
      {
        token: async () => {
          throw new Error(TOKEN);
        },
      },
      { archive: async () => undefined },
      { archive: async () => new Uint8Array([0x1f, 0x8b]) },
      { token: async () => '' },
      { token: async () => '${secret:OTHER}' },
      {
        use: async () => {
          throw new Error(TOKEN);
        },
      },
      { use: async () => undefined },
      { use: async () => ({ outcome: 'timeout' as const, stdout: '', stderr: '', truncated: true, used: [] }) },
    ]) {
      const w = world(overrides);
      const answer = await w.service.run('f1', run());
      expect(JSON.stringify(answer)).not.toContain(TOKEN);
      if (answer.status === 'ran') expect(answer.stderr).toContain('Try again if the failure was transient.');
      expect(w.closed()).toBe(1);
      expect(w.audits).toMatchObject([{ outcome: 'failed' }]);
    }
  });
});

describe('authenticated npm argument policy', () => {
  test('supports only prepared tarball publishes and registry queries', () => {
    for (const args of [
      ['whoami'],
      ['ping', '--json'],
      ['publish', '/p.tgz'],
      ['publish', '/p.tgz', '--tag', 'next', '--access', 'public', '--json', '--dry-run'],
    ])
      expect(refusedArgument('npm', args)).toBeUndefined();
    for (const args of [
      [],
      ['run', 'prepare'],
      ['exec', 'env'],
      ['config', 'get', 'token'],
      ['pub', '/p.tgz'],
      ['publish'],
      ['publish', '/package'],
      ['publish', './p.tgz'],
      ['--registry=x', 'whoami'],
      ['whoami', '--registry=x'],
      ['publish', '/p.tgz', '--ignore-scripts=false'],
      ['publish', '/p.tgz', '--registry', 'x'],
      ['publish', '/p.tgz', '--userconfig=x'],
      ['publish', '/p.tgz', '--tag=next'],
      ['publish', '/p.tgz', '--tag'],
      ['publish', '/p.tgz', '--tag', '--foo'],
      ['publish', '/p.tgz', '--access', 'private'],
      ['publish', '/p.tgz', '--json', '--json'],
      ['publish', '/p.tgz', '--', '/q.tgz'],
    ])
      expect(refusedArgument('npm', args)).toBeDefined();
  });
  test('writes a scoped reference and pinned HTTPS registry, including for the npm default', () => {
    expect(npmrcText('registry.npmjs.org', npmTokenVariable(0))).toBe(
      'registry=https://registry.npmjs.org/\nignore-scripts=true\n//registry.npmjs.org/:_authToken=${NPM_TOKEN_0}\n',
    );
    expect(npmrcText('npm.example:8443', npmTokenVariable(2))).toContain(
      '//npm.example:8443/:_authToken=${NPM_TOKEN_2}',
    );
  });
});

test('unsupported authenticated commands refuse before account/token access', async () => {
  const w = world({
    accounts: {
      listing: async () => {
        throw new Error('must not list');
      },
    },
  });
  const answer = await w.service.run('f1', run('npm', ['run', 'prepare']));
  expect(answer).toMatchObject({ status: 'refused', why: expect.stringContaining('not supported') });
  expect(w.reads()).toBe(0);
  expect(w.calls).toEqual([]);
});
