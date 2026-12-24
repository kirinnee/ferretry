/**
 * `runtime.remove` through the COMPOSED daemon (`hostAssembly` over the kernel test host and real fenced roots, the same
 * harness as `composed-daemon.test.ts`). A removal is judged by the file it removes: the owner's is admitted and the
 * runtime is held for the owner (B01: the file cannot see a login budget), and one an agent asks for is not applied. A removal once threw in `runtimeFileLoosens`
 * (`after` undefined) and every caller, the owner included, was held as "could not be judged".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { QUOTA_KEY_REFUSED_NOTE } from '@ferretry/plugin-logins/contract';

/** What a login reads when the company refused its key (the whole reading, as the daemon's list carries it). */
const REFUSED_READING = {
  source: 'zai-coding-plan',
  via: 'unknown',
  windows: [],
  exhausted: false,
  unverified: false,
  note: QUOTA_KEY_REFUSED_NOTE,
  at: '2026-12-24T01:00:00.000Z',
};
import { hostAssembly, type RuntimesAssembler, runtimesDaemon } from '../../../daemon/index.ts';
import { cleanupWorlds, fleetWorld } from '../support/fleet-world.ts';
import { settingsOwners } from '../../support/settings-owners.ts';

afterEach(cleanupWorlds);

const CONFIG = {
  runtimes: {
    'claude-default': { login: 'claude-you', profile: 'default' },
    'claude-extra': { login: 'claude-you', profile: 'default' },
  },
  profiles: { default: { contents: ['modelSets/heavy'] } },
  'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
};

async function compose(
  standing: () => ReturnType<typeof ownerStanding>,
  logins = [sampleLogin('claude-you', { store: 'ferretry' })],
  /** The owner confirms what the file judge holds (a runtime removal, B01), as a host admin would. */
  confirmed = false,
): Promise<TestHost> {
  const world = await fleetWorld();
  const real: RuntimesAssembler = ctx =>
    hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
  return await testHost({
    plugins: [...settingsOwners(), runtimesDaemon(real) as DaemonImplementation<any>],
    fakes: {
      ferrets: new FakeFerrets(),
      logins: fakeLogins(logins),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: confirmed
      ? Object.assign(new StandInAdmission(standing), { judgeConfigWrite: () => 'apply' as const })
      : new StandInAdmission(standing),
    config: CONFIG,
    ownerHome: world.person,
    executables: ['/fixture/bin/claude', '/fixture/bin/codex'],
    searchPath: '/fixture/bin',
    spawn: () => ({ code: 0, stdout: '', stderr: '' }) as never,
  });
}

const remove = { change: { kind: 'runtime.remove', name: 'claude-extra' } };

async function names(host: TestHost): Promise<string> {
  return JSON.stringify((await host.request('GET', '/v1/runtimes')).json());
}

describe('runtime.remove through the composed daemon', () => {
  it('B01 a removal is judged like a re-point: held when the caller cannot loosen (no judge here), and the runtime stays', async () => {
    const host = await compose(() => ownerStanding());
    expect(await names(host)).toContain('claude-extra');

    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: remove });
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });

    // The removal is no longer admitted unseen: the file cannot see a login's budget, so it is held for the owner,
    // who confirms it through the config layer (a host admin or a fresh passkey), never silently by the apply.
    expect(applied.status).toBe(409);
    expect(JSON.stringify(applied.json())).toContain('is removed from login');
    expect(JSON.stringify(applied.json())).toContain('held for the owner');
    expect(JSON.stringify(applied.json())).not.toContain('could not be judged');
    const after = await names(host);
    expect(after).toContain('claude-extra');
    expect(after).toContain('claude-default');
  });

  it('an agent’s removal is not applied, and the runtime stays', async () => {
    const host = await compose(() => ferretStanding('f1' as never));

    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: remove });
    const applied =
      staged.status === 200
        ? await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, { body: {} })
        : staged;

    expect(applied.status).toBeGreaterThanOrEqual(400);
    expect(await names(host)).toContain('claude-extra');
  });
});

describe('credential.remove with a move through the composed daemon', () => {
  it('moves one runtime and removes another with the login in ONE apply; a removal with no choice is refused', async () => {
    const host = await compose(
      () => ownerStanding(),
      [sampleLogin('claude-you', { store: 'ferretry' }), sampleLogin('claude-spare', { store: 'ferretry' })],
      true,
    );
    const plain = await host.request('POST', '/v1/runtimes/proposals', {
      body: { change: { kind: 'credential.remove', id: 'claude-you' } },
    });
    expect(plain.status).not.toBe(200);
    expect(JSON.stringify(plain.json())).toContain('still use this login');

    const change = {
      kind: 'credential.remove',
      id: 'claude-you',
      switchRuntimes: { 'claude-default': 'claude-spare' },
      removeRuntimes: ['claude-extra'],
    };
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: { change } });
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });
    expect(applied.status).toBe(200);
    const after = JSON.stringify((await host.request('GET', '/v1/runtimes')).json());
    expect(after).toContain('claude-default');
    expect(after).not.toContain('claude-extra');
    expect(after).toContain('claude-spare');
  });

  it('refuses, in a sentence and before anything is written, a move to a login that needs a sign-in or is off', async () => {
    const signedOut = {
      word: 'needs_sign_in',
      label: 'Sign in',
      reason: 'not_signed_in',
      explanation: 'Not signed in.',
      lastCheckInconclusive: false,
    } as const;
    for (const [overrides, said] of [
      [{ status: signedOut }, 'needs a sign-in'],
      [{ disabled: { source: 'login' } }, 'is switched off'],
    ] as const) {
      const host = await compose(
        () => ownerStanding(),
        [
          sampleLogin('claude-you', { store: 'ferretry' }),
          sampleLogin('claude-spare', { store: 'ferretry', ...overrides } as never),
        ],
        true,
      );
      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: {
          change: {
            kind: 'credential.remove',
            id: 'claude-you',
            switchRuntimes: { 'claude-default': 'claude-spare' },
            removeRuntimes: ['claude-extra'],
          },
        },
      });
      expect(staged.status).not.toBe(200);
      expect(JSON.stringify(staged.json())).toContain(said);
      expect(await names(host)).toContain('claude-extra');
    }
  });

  it('refuses, before anything is written, a move to a ready key of another company', async () => {
    const key = sampleLogin('claude-spare', {
      store: 'environment',
      environment: {
        preset: { id: 'zai', label: 'zai', docs: 'https://example.test/zai' },
        variables: [],
        quotaSource: 'zai-coding-plan',
        missingSecrets: [],
        test: { available: false, reason: 'No test.' },
      },
    } as never);
    const host = await compose(() => ownerStanding(), [sampleLogin('claude-you', { store: 'ferretry' }), key], true);
    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: {
        change: {
          kind: 'credential.remove',
          id: 'claude-you',
          switchRuntimes: { 'claude-default': 'claude-spare' },
          removeRuntimes: ['claude-extra'],
        },
      },
    });
    expect(staged.status).not.toBe(200);
    expect(JSON.stringify(staged.json())).toContain('from another company');
    expect(await names(host)).toContain('claude-extra');
  });

  it('refuses, before anything is written, a move to a same-company key the company refused', async () => {
    const zai = (id: string, extra: object = {}) =>
      sampleLogin(id, {
        store: 'environment',
        environment: {
          preset: { id: 'zai', label: 'zai', docs: 'https://example.test/zai' },
          variables: [],
          quotaSource: 'zai-coding-plan',
          missingSecrets: [],
          test: { available: false, reason: 'No test.' },
        },
        ...extra,
      } as never);
    const host = await compose(
      () => ownerStanding(),
      [zai('claude-you'), zai('claude-spare', { usage: { fiveHour: {}, weekly: {}, provider: REFUSED_READING } })],
      true,
    );
    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: {
        change: {
          kind: 'credential.remove',
          id: 'claude-you',
          switchRuntimes: { 'claude-default': 'claude-spare' },
          removeRuntimes: ['claude-extra'],
        },
      },
    });
    expect(staged.status).not.toBe(200);
    expect(JSON.stringify(staged.json())).toContain('the company refused the key of login claude-spare');
    expect(await names(host)).toContain('claude-extra');
  });
});
