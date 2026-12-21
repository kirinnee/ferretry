import { afterEach, describe, expect, it, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon, type Permissions } from '@ferretry/kernel/manifest';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  type Clock,
  type FerretId,
  type LocalArrival,
} from '@ferretry/kernel/contract';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { EVERY_TERMINAL_READER, type SecretName, SecretListSchema, VaultPort } from '../../../contract/index.ts';
import { ConfigSecretLimits } from '../../../daemon/adapters/secrets/config-secret-limits.ts';
import vault from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { secretRouteHandlers } from '../../../daemon/lib/runtime/mounts/secrets.ts';
import { ChildEnvironments } from '../../../daemon/lib/secrets/child-environments.ts';
import { EveryTerminalMarks } from '../../../daemon/lib/secrets/every-terminal.ts';
import { hasAnyLimit } from '../../../daemon/lib/secrets/limits.ts';
import { SecretExportService, SecretImportService } from '../../../daemon/lib/secrets/clone.ts';
import { SecretUseService } from '../../../daemon/lib/secrets/use.ts';
import { NO_REFERENCES } from '../../../daemon/lib/secrets/view.ts';
import { SecretDirectory, SecretVault } from '../../../daemon/lib/secrets/vault.ts';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import {
  EchoSecretChildRunner,
  FakeSecretCipher,
  fakeLimitsConfig,
  MemoryEveryTerminalStore,
  MemorySecretDocuments,
} from './support.ts';

/**
 * "IN EVERY TERMINAL" (docs/secrets.md): who may mark a secret, what the mark is (names in their own file, never a
 * value), who is handed the marked environment (Terminals alone), and how a marked secret that cannot be had refuses.
 */
const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const TOKEN = 'ghp_every_terminal_0123456789';
const ENVS = new ChildEnvironments();

function world(store = new MemoryEveryTerminalStore()) {
  const documents = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const directory = new SecretDirectory(documents, cipher, CLOCK);
  const secretVault = new SecretVault(documents, cipher);
  // The limits are the real adapter over a fake config service: `inEffect` is what is in force, `broken` names files that do not check.
  const broken: string[] = [];
  const limitsConfig = fakeLimitsConfig({}, broken);
  const limits = new ConfigSecretLimits(limitsConfig.config);
  const paused: (readonly string[])[] = [];
  const marks = new EveryTerminalMarks(
    store,
    async name => await secretVault.openEntry(name),
    name => hasAnyLimit(limits, name),
    names => paused.push(names),
    async name => (await directory.writeIdentity(name)) !== undefined,
  );
  const crypto = new WebCryptoCloneCrypto();
  const identity = { load: async () => undefined };
  let changes = 0;
  const handlers = secretRouteHandlers({
    directory,
    references: NO_REFERENCES,
    uses: new SecretUseService(secretVault, new EchoSecretChildRunner(ENVS, () => ''), ENVS),
    imports: new SecretImportService({ crypto, identity, directory, clock: CLOCK }),
    exports: new SecretExportService({ crypto, identity, vault: secretVault, clock: CLOCK }),
    everyTerminal: marks,
    limits,
    changed: () => {
      changes += 1;
    },
    callerFor: async () => ({}),
    projectOf: async () => undefined,
    scopeNoted: () => () => undefined,
  });
  return {
    directory,
    documents,
    marks,
    handlers,
    store,
    paused,
    broken,
    limits,
    limitsInEffect: limitsConfig.inEffect,
    changes: () => changes,
  };
}

function call(standing: ReturnType<typeof ownerStanding>, name: string): CallContext {
  return {
    request: {
      method: 'PUT',
      path: `/v1/secrets/${name}/every-terminal`,
      query: new Map(),
      headers: new Map(),
      arrival: { kind: 'local', privileged: false } as unknown as LocalArrival,
      text: async () => '',
    },
    params: new Map([['name', name]]),
    ...standing,
  } as CallContext;
}

async function refusal(work: Promise<ApiResponse>): Promise<ApiError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const descriptor = (key: string) => manifest.actions.routes.find(route => route.key === key);

describe('the marks: names in their own file', () => {
  it('turning it ON marks the secret, the listing says so, and the file holds the name and never the value', async () => {
    const { directory, handlers, store } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);

    const answer = await handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

    expect(JSON.parse(answer.body)).toEqual({ name: 'GITHUB_TOKEN', everyTerminal: true });
    expect(store.document).toEqual({ format: 1, names: ['GITHUB_TOKEN'] });
    expect(JSON.stringify(store.document)).not.toContain(TOKEN);
    const listing = SecretListSchema.parse(JSON.parse((await handlers['GET /v1/secrets']()).body));
    expect(listing.secrets.map(secret => [secret.name, secret.everyTerminal])).toEqual([['GITHUB_TOKEN', true]]);
  });

  it('turning it OFF is free and idempotent: the mark goes, a second off changes nothing', async () => {
    const { directory, handlers, store, changes } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

    const first = await handlers['DELETE /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));
    const before = changes();
    const second = await handlers['DELETE /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

    expect(JSON.parse(first.body)).toEqual({ name: 'GITHUB_TOKEN', everyTerminal: false });
    expect(JSON.parse(second.body)).toEqual({ name: 'GITHUB_TOKEN', everyTerminal: false });
    expect(store.document?.names).toEqual([]);
    expect(changes()).toBe(before);
    const listing = SecretListSchema.parse(JSON.parse((await handlers['GET /v1/secrets']()).body));
    expect(listing.secrets[0]?.everyTerminal).toBeUndefined();
  });

  it('is the owner’s alone: a ferret can neither turn it on nor off', async () => {
    const { directory, handlers, store } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    const ferret = ferretStanding('F1' as FerretId);

    const on = await refusal(handlers['PUT /v1/secrets/:name/every-terminal'](call(ferret, 'GITHUB_TOKEN')));
    const off = await refusal(handlers['DELETE /v1/secrets/:name/every-terminal'](call(ferret, 'GITHUB_TOKEN')));

    expect([on.status, off.status]).toEqual([403, 403]);
    expect(store.document).toBeUndefined();
  });

  it('refuses a secret the store does not hold, and a name no shell may carry', async () => {
    const { directory, handlers, store } = world();
    await directory.put('PATH' as SecretName, TOKEN);

    const unknown = await refusal(handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'NOPE')));
    const path = await refusal(handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'PATH')));

    expect([unknown.status, path.status]).toEqual([404, 400]);
    expect(path.message).toContain('PATH cannot be put in every terminal');
    expect(store.document).toBeUndefined();
  });

  it('removing a secret takes its mark with it', async () => {
    const { directory, handlers, store } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

    await handlers['DELETE /v1/secrets/:name'](call(ownerStanding(), 'GITHUB_TOKEN'));

    expect(store.document?.names).toEqual([]);
  });

  describe('turning it ON takes a passkey proved for the act; OFF takes none', () => {
    /** A governed device. `proved` is whether it holds a passkey proved for `loosen-config`; every claim is counted. */
    function governed(proved: boolean) {
      const claims: string[] = [];
      const claim = ((act?: string) => {
        claims.push(String(act));
        return proved && act === 'loosen-config';
      }) as NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>;
      const base = deviceStanding('phone', undefined, true);
      return {
        claims,
        standing: {
          ...base,
          governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' as const }) },
          claimFreshStepUp: claim,
        },
      };
    }

    it('a governed device without that passkey is answered 403 loosen-config and nothing is marked', async () => {
      const { directory, handlers, store } = world();
      await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
      const device = governed(false);

      const answer = await handlers['PUT /v1/secrets/:name/every-terminal'](call(device.standing, 'GITHUB_TOKEN'));

      expect(answer.status).toBe(403);
      expect(JSON.parse(answer.body)).toMatchObject({
        code: 'grant_step_up_required',
        demand: { act: 'loosen-config' },
      });
      expect(store.document).toBeUndefined();
    });

    it('a governed device that proved it marks the secret, and the proof is claimed exactly once', async () => {
      const { directory, handlers, store } = world();
      await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
      const device = governed(true);

      const answer = await handlers['PUT /v1/secrets/:name/every-terminal'](call(device.standing, 'GITHUB_TOKEN'));

      expect(answer.status).toBe(200);
      expect(store.document?.names).toEqual(['GITHUB_TOKEN']);
      expect(device.claims).toEqual(['loosen-config']);
    });

    it('the owner at the machine is asked for no passkey', async () => {
      const { directory, handlers, store } = world();
      await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);

      const answer = await handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

      expect(answer.status).toBe(200);
      expect(store.document?.names).toEqual(['GITHUB_TOKEN']);
    });

    it('turning it OFF from a governed device with no passkey just works, and claims nothing', async () => {
      const { directory, handlers, store } = world();
      await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
      await handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));
      const device = governed(false);

      const answer = await handlers['DELETE /v1/secrets/:name/every-terminal'](call(device.standing, 'GITHUB_TOKEN'));

      expect(answer.status).toBe(200);
      expect(store.document?.names).toEqual([]);
      expect(device.claims).toEqual([]);
    });

    it("both routes are a person's, on secrets.configure, in the manifest", () => {
      for (const key of ['PUT /v1/secrets/:name/every-terminal', 'DELETE /v1/secrets/:name/every-terminal']) {
        expect(descriptor(key)?.caller).toBe('person');
        expect(descriptor(key)?.capability).toMatchObject({ capability: 'secrets', axis: 'configure' });
      }
    });
  });
});

describe('a secret with limits never goes in every terminal (a terminal is an unrestricted shell)', () => {
  const PROGRAM_LIMIT = { hosts: [], programs: ['curl'] } as const;
  const HOST_LIMIT = { hosts: ['api.stripe.com'], programs: [] } as const;

  it('refuses to turn the mark ON for a secret with a program limit, naming it and the way out, and marks nothing', async () => {
    const { directory, handlers, store, limitsInEffect } = world();
    await directory.put('STRIPE_KEY' as SecretName, TOKEN);
    limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);

    const failure = await refusal(
      handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'STRIPE_KEY')),
    );

    expect(failure.status).toBe(409);
    expect(failure.message).toBe(
      "STRIPE_KEY has limits on which programs or sites may use it, so it can't go in every terminal; remove its limits first",
    );
    expect(store.document).toBeUndefined();
  });

  it('refuses a host limit the same way, and a secret whose limits cannot be read (fail closed)', async () => {
    const { directory, handlers, store, limitsInEffect, broken } = world();
    await directory.put('STRIPE_KEY' as SecretName, TOKEN);
    await directory.put('BROKEN_KEY' as SecretName, TOKEN);
    limitsInEffect.set('STRIPE_KEY', HOST_LIMIT);
    broken.push('BROKEN_KEY');

    const host = await refusal(handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'STRIPE_KEY')));
    const unreadable = await refusal(
      handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'BROKEN_KEY')),
    );

    expect([host.status, unreadable.status]).toEqual([409, 409]);
    expect(store.document).toBeUndefined();
  });

  it('answers the limit refusal BEFORE the passkey: a governed device with no proof is told about the limit, and no proof is spent', async () => {
    const { directory, handlers, limitsInEffect } = world();
    await directory.put('STRIPE_KEY' as SecretName, TOKEN);
    limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);
    const claims: string[] = [];
    const base = deviceStanding('phone', undefined, true);
    const standing = {
      ...base,
      governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' as const }) },
      claimFreshStepUp: ((act?: string) => {
        claims.push(String(act));
        return true;
      }) as NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>,
    };

    const failure = await refusal(handlers['PUT /v1/secrets/:name/every-terminal'](call(standing, 'STRIPE_KEY')));

    expect(failure.status).toBe(409);
    expect(claims).toEqual([]);
  });

  it('a limit added to an already marked secret PAUSES it: the open skips it, still gives the others, and says so once by name', async () => {
    const { directory, marks, paused, limitsInEffect } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await directory.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await marks.mark('GITHUB_TOKEN' as SecretName, true);
    await marks.mark('STRIPE_KEY' as SecretName, true);
    expect(await marks.environment()).toEqual({
      ok: true,
      value: { GITHUB_TOKEN: TOKEN, STRIPE_KEY: 'stripe-value-0123456789' },
    });

    limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);
    const first = await marks.environment();
    const second = await marks.environment();

    expect(first).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    expect(second).toEqual(first);
    expect(JSON.stringify(first)).not.toContain('stripe-value');
    expect(paused).toEqual([['STRIPE_KEY']]);
  });

  it('is said again only after the secret was last in effect: removing the limit resumes it, adding one again says it again', async () => {
    const { directory, marks, paused, limitsInEffect } = world();
    await directory.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await marks.mark('STRIPE_KEY' as SecretName, true);

    limitsInEffect.set('STRIPE_KEY', HOST_LIMIT);
    await marks.environment();
    limitsInEffect.delete('STRIPE_KEY');
    const resumed = await marks.environment();
    limitsInEffect.set('STRIPE_KEY', HOST_LIMIT);
    await marks.environment();

    expect(resumed).toEqual({ ok: true, value: { STRIPE_KEY: 'stripe-value-0123456789' } });
    expect(paused).toEqual([['STRIPE_KEY'], ['STRIPE_KEY']]);
  });

  it('a limit saved WHILE the Vault is being read still drops the secret: the limits are read again right before the snapshot is returned', async () => {
    const { directory, store, limits, limitsInEffect, paused } = world();
    await directory.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await store.update(() => ({ format: 1, names: ['GITHUB_TOKEN' as SecretName, 'STRIPE_KEY' as SecretName] }));
    // The limit lands between the first check (none yet) and the return: the fake store adds it during the read.
    const racing = new EveryTerminalMarks(
      store,
      async name => {
        if (name === 'STRIPE_KEY') limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);
        return { value: name === 'STRIPE_KEY' ? 'stripe-value-0123456789' : TOKEN };
      },
      name => hasAnyLimit(limits, name),
      names => paused.push(names),
    );

    const outcome = await racing.environment();

    expect(outcome).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    expect(JSON.stringify(outcome)).not.toContain('stripe-value');
    expect(paused).toEqual([['STRIPE_KEY']]);
  });

  it('settle() drops a secret limited after the environment was assembled, and says an already said name only once', async () => {
    const { marks, limitsInEffect, paused } = world();
    const assembled = { ok: true as const, value: { GITHUB_TOKEN: TOKEN, STRIPE_KEY: 'stripe-value-0123456789' } };

    limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);
    const first = marks.settle(assembled);
    const again = marks.settle(assembled);

    expect(first).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    expect(again).toEqual(first);
    expect(paused).toEqual([['STRIPE_KEY']]);
    expect(marks.settle({ ok: false, error: { kind: 'unreadable' } })).toEqual({
      ok: false,
      error: { kind: 'unreadable' },
    });
  });

  it('an unreadable limit pauses a mark too, so a later narrowing or a damaged limits file fails closed at every open', async () => {
    const { directory, marks, paused, broken } = world();
    await directory.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await marks.mark('STRIPE_KEY' as SecretName, true);

    broken.push('STRIPE_KEY');

    expect(await marks.environment()).toEqual({ ok: true, value: {} });
    expect(paused).toEqual([['STRIPE_KEY']]);
  });

  it('the listing shows the mark as paused, and turning the mark off still works (the way back needs no passkey)', async () => {
    const { directory, marks, handlers, store, limitsInEffect } = world();
    await directory.put('STRIPE_KEY' as SecretName, TOKEN);
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await marks.mark('STRIPE_KEY' as SecretName, true);
    await marks.mark('GITHUB_TOKEN' as SecretName, true);
    limitsInEffect.set('STRIPE_KEY', PROGRAM_LIMIT);

    const listing = SecretListSchema.parse(JSON.parse((await handlers['GET /v1/secrets']()).body));
    const off = await handlers['DELETE /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'STRIPE_KEY'));

    expect(listing.secrets.map(secret => [secret.name, secret.everyTerminal, secret.everyTerminalPaused])).toEqual([
      ['GITHUB_TOKEN', true, undefined],
      ['STRIPE_KEY', true, true],
    ]);
    expect(JSON.parse(off.body)).toEqual({ name: 'STRIPE_KEY', everyTerminal: false });
    expect(store.document?.names).toEqual(['GITHUB_TOKEN']);
  });
});

describe('the marked environment: one open', () => {
  it('has every marked secret by name and no unmarked one', async () => {
    const { directory, marks } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await directory.put('OTHER_KEY' as SecretName, 'other-value-0123456789');
    await marks.mark('GITHUB_TOKEN' as SecretName, true);

    const outcome = await marks.environment();

    expect(outcome).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
  });

  it('is empty when nothing is marked', async () => {
    expect(await world().marks.environment()).toEqual({ ok: true, value: {} });
  });

  it('refuses, naming the secret, when a marked one is no longer held', async () => {
    const { marks, directory } = world();
    await directory.put('GONE_KEY' as SecretName, TOKEN);
    await marks.mark('GONE_KEY' as SecretName, true);
    await directory.remove('GONE_KEY' as SecretName);

    const outcome = await marks.environment();

    expect(outcome).toEqual({ ok: false, error: { kind: 'missing', name: 'GONE_KEY' } });
  });

  it('refuses when the marks file cannot be read, and when the store cannot be opened', async () => {
    const damaged = world(new MemoryEveryTerminalStore(new Error('unreadable')));
    expect(await damaged.marks.environment()).toEqual({ ok: false, error: { kind: 'unreadable' } });

    const { directory, marks, documents } = world();
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await marks.mark('GITHUB_TOKEN' as SecretName, true);
    Object.assign(documents, {
      read: async () => {
        throw new Error('the vault cannot be opened');
      },
    });
    expect(await marks.environment()).toEqual({ ok: false, error: { kind: 'unreadable' } });
  });
});

describe('who is handed the marked environment: Terminals alone', () => {
  const MINTS: Pick<Permissions, 'network' | 'spawn' | 'secrets'> = { network: [], spawn: [], secrets: [] };
  const hosts: TestHost[] = [];
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
  });
  const tenant = (id: string) =>
    implementDaemon(
      definePlugin({
        id,
        title: id,
        version: '1.0.0',
        api: 5,
        core: false,
        kinds: [],
        needs: { vault: VaultPort },
        permissions: MINTS,
      }),
      { build: () => ({}) },
    );

  async function open() {
    const gate = new FakeGate();
    const host = await testHost({
      plugins: [vault, tenant(EVERY_TERMINAL_READER), tenant('rival')],
      fakes: { asks: new StubAsksV2(), gate },
    });
    hosts.push(host);
    await host.runJob('inputs-restore');
    return { host, gate, core: host.provided(VaultPort), of: (id: string) => host.provided(VaultPort, id) };
  }

  test('a name the final check withheld has ONLY its pause record; the delivered one has the success record', async () => {
    const { host, gate, core, of } = await open();
    await core.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await host.request('PUT', '/v1/secrets/STRIPE_KEY/every-terminal');
    await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');
    await host.request('PUT', '/v1/secrets/STRIPE_KEY/limits', { body: { programs: ['curl'] } });

    const outcome = await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.();

    expect(outcome).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    const rows = gate.audits.map(audit => [audit.subject, audit.outcome, audit.detail?.['action']]);
    expect(rows).toContainEqual(['GITHUB_TOKEN', 'succeeded', 'every-terminal']);
    expect(rows.filter(row => row[0] === 'STRIPE_KEY')).toEqual([['STRIPE_KEY', 'refused', 'every-terminal-paused']]);
  });

  test('a limit that takes effect between the Vault read and the outer final check: the withheld name has exactly ONE pause record and NO success record; the other keeps its success', async () => {
    // The overlap is made deterministic: a third name (PAUSED_AT_START) is paused by the inner check, whose pause record is
    // written synchronously from inside `environment()`, AFTER the inner check has passed STRIPE_KEY and BEFORE the outer
    // `settle()`. The gate stand-in saves STRIPE_KEY's limit at that very record (config in effect at once, no await).
    let host: TestHost | undefined;
    const limit = { hosts: [], programs: ['curl'] };
    class OverlapGate extends FakeGate {
      override async audit(draft: Parameters<FakeGate['audit']>[0]): Promise<void> {
        await super.audit(draft);
        if (draft.subject === 'PAUSED_AT_START')
          host?.setConfig('vault-limits', { PAUSED_AT_START: limit, STRIPE_KEY: limit });
      }
    }
    const gate = new OverlapGate();
    host = await testHost({ plugins: [vault, tenant(EVERY_TERMINAL_READER)], fakes: { asks: new StubAsksV2(), gate } });
    hosts.push(host);
    await host.runJob('inputs-restore');
    const core = host.provided(VaultPort);
    await core.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await core.put('PAUSED_AT_START' as SecretName, 'paused-value-0123456789');
    for (const name of ['STRIPE_KEY', 'GITHUB_TOKEN', 'PAUSED_AT_START'])
      await host.request('PUT', `/v1/secrets/${name}/every-terminal`);
    expect(
      (await host.request('PUT', '/v1/secrets/PAUSED_AT_START/limits', { body: { programs: ['curl'] } })).status,
    ).toBe(200);
    gate.audits.length = 0;

    const outcome = await host.provided(VaultPort, EVERY_TERMINAL_READER).everyTerminalEnvironment?.();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(outcome).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    const rows = gate.audits.map(audit => [audit.subject, audit.outcome, audit.detail?.['action']]);
    expect(rows.filter(row => row[0] === 'STRIPE_KEY')).toEqual([['STRIPE_KEY', 'refused', 'every-terminal-paused']]);
    expect(rows.filter(row => row[0] === 'PAUSED_AT_START')).toEqual([
      ['PAUSED_AT_START', 'refused', 'every-terminal-paused'],
    ]);
    expect(rows.filter(row => row[0] === 'GITHUB_TOKEN')).toEqual([['GITHUB_TOKEN', 'succeeded', 'every-terminal']]);
    expect(rows.filter(row => row[1] === 'succeeded').map(row => row[0])).toEqual(['GITHUB_TOKEN']);
  });

  test('a security log that never answers neither holds nor decides the open', async () => {
    class StuckGate extends FakeGate {
      override async audit(): Promise<void> {
        return await new Promise<void>(() => undefined);
      }
    }
    const host = await testHost({
      plugins: [vault, tenant(EVERY_TERMINAL_READER)],
      fakes: { asks: new StubAsksV2(), gate: new StuckGate() },
    });
    hosts.push(host);
    await host.runJob('inputs-restore');
    await host.provided(VaultPort).put('GITHUB_TOKEN' as SecretName, TOKEN);
    await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');

    expect(await host.provided(VaultPort, EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({
      ok: true,
      value: { GITHUB_TOKEN: TOKEN },
    });
  });

  test('ten long names paused by limits are ten bounded security-log rows, each name intact', async () => {
    const { host, gate, core, of } = await open();
    const names = Array.from({ length: 10 }, (_, at) => `LONG_SECRET_NAME_${at}_`.padEnd(64, 'X'));
    for (const name of names) {
      await core.put(name as SecretName, 'value-0123456789-' + name);
      await host.request('PUT', `/v1/secrets/${name}/every-terminal`);
    }
    for (const name of names)
      expect((await host.request('PUT', `/v1/secrets/${name}/limits`, { body: { programs: ['curl'] } })).status).toBe(
        200,
      );

    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({ ok: true, value: {} });

    const rows = gate.audits.filter(audit => audit.detail?.['action'] === 'every-terminal-paused');
    expect(rows.map(row => row.subject)).toEqual(names);
    expect(rows.map(row => row.detail?.['name'])).toEqual(names);
    expect(rows.every(row => JSON.stringify(row.detail).length < 160)).toBe(true);
    expect(JSON.stringify(gate.audits)).not.toContain('value-0123456789');
  });

  test('a limit set AFTER the mark pauses it at the very next open (Terminals gets the rest), says so once by name in the security log, and a new mark is refused', async () => {
    const { host, gate, core, of } = await open();
    await core.put('STRIPE_KEY' as SecretName, 'stripe-value-0123456789');
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await host.request('PUT', '/v1/secrets/STRIPE_KEY/every-terminal');
    await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');
    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({
      ok: true,
      value: { GITHUB_TOKEN: TOKEN, STRIPE_KEY: 'stripe-value-0123456789' },
    });

    const limited = await host.request('PUT', '/v1/secrets/STRIPE_KEY/limits', { body: { programs: ['curl'] } });
    const first = await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.();
    const second = await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.();

    expect(limited.status).toBe(200);
    expect(first).toEqual({ ok: true, value: { GITHUB_TOKEN: TOKEN } });
    expect(second).toEqual(first);
    const said = gate.audits.filter(audit => audit.detail?.['action'] === 'every-terminal-paused');
    expect(said.map(audit => [audit.subject, audit.detail])).toEqual([
      ['STRIPE_KEY', { action: 'every-terminal-paused', name: 'STRIPE_KEY', why: 'has limits' }],
    ]);
    expect(JSON.stringify(gate.audits)).not.toContain('stripe-value');
    const listing = SecretListSchema.parse(JSON.parse((await host.request('GET', '/v1/secrets')).body));
    expect(listing.secrets.find(secret => secret.name === 'STRIPE_KEY')).toMatchObject({
      everyTerminal: true,
      everyTerminalPaused: true,
    });
    await host.request('DELETE', '/v1/secrets/STRIPE_KEY/every-terminal');
    const again = await host.request('PUT', '/v1/secrets/STRIPE_KEY/every-terminal');
    expect(again.status).toBe(409);
    expect(again.body).toContain('remove its limits first');
  });

  test('the whole path: set a secret, mark it, and Terminals reads it; unmark and it does not; no other plugin has the method', async () => {
    const { host, core, of } = await open();
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await core.put('OTHER_KEY' as SecretName, 'other-value-0123456789');

    const marked = await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');
    expect(marked.status).toBe(200);
    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({
      ok: true,
      value: { GITHUB_TOKEN: TOKEN },
    });
    // The mark is a name in its own file, and no file of the Vault's state holds the value in the clear.
    const files = [...host.state('vault').files];
    expect(files.some(([path, text]) => path.endsWith('every-terminal.json') && text.includes('GITHUB_TOKEN'))).toBe(
      true,
    );
    expect(JSON.stringify(files)).not.toContain(TOKEN);

    expect((await host.request('DELETE', '/v1/secrets/GITHUB_TOKEN/every-terminal')).status).toBe(200);
    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({ ok: true, value: {} });

    expect(of('rival').everyTerminalEnvironment).toBeUndefined();
    expect(core.everyTerminalEnvironment).toBeUndefined();
  });

  test('a core removal of a marked secret takes its mark, so Terminals still opens', async () => {
    const { host, core, of } = await open();
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');

    await core.remove('GITHUB_TOKEN' as SecretName);

    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({ ok: true, value: {} });
  });
  test('a really damaged marks file: opens refuse, the listing and removals work, and turning a mark off repairs it', async () => {
    const { host, core, of } = await open();
    await core.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await core.put('OTHER_KEY' as SecretName, 'other-value-0123456789');
    await host.request('PUT', '/v1/secrets/GITHUB_TOKEN/every-terminal');
    const path = [...host.state('vault').files.keys()].find(file => file.endsWith('every-terminal.json'));
    host.state('vault').files.set(path ?? '', '{ not json');

    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({
      ok: false,
      error: { kind: 'unreadable' },
    });
    const listing = SecretListSchema.parse(JSON.parse((await host.request('GET', '/v1/secrets')).body));
    expect(listing.secrets.map(secret => secret.name)).toEqual(['GITHUB_TOKEN', 'OTHER_KEY']);
    expect(listing.marksProblem).toBeDefined();
    expect((await host.request('DELETE', '/v1/secrets/OTHER_KEY')).status).toBe(200);

    expect((await host.request('DELETE', '/v1/secrets/GITHUB_TOKEN/every-terminal')).status).toBe(200);

    expect(await of(EVERY_TERMINAL_READER).everyTerminalEnvironment?.()).toEqual({ ok: true, value: {} });
    expect(JSON.parse(host.state('vault').files.get(path ?? '') ?? '')).toMatchObject({ names: [] });
  });
});

describe('a damaged marks file never blocks the way back', () => {
  const unreadable = () => new MemoryEveryTerminalStore(new Error('the every-terminal marks could not be read'));

  it('still lists every secret, marks none, and says the marks could not be read (S141)', async () => {
    const { directory, handlers } = world(unreadable());
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);
    await directory.put('OTHER_KEY' as SecretName, 'other-value-0123456789');

    const listing = SecretListSchema.parse(JSON.parse((await handlers['GET /v1/secrets']()).body));

    expect(listing.health).toBe('ready');
    expect(listing.secrets.map(secret => secret.name)).toEqual(['GITHUB_TOKEN', 'OTHER_KEY']);
    expect(listing.secrets.some(secret => secret.everyTerminal === true)).toBe(false);
    expect(listing.marksProblem).toContain('state/vault/every-terminal.json');
  });

  it('removes a secret anyway: the removal never depends on reading the marks', async () => {
    const { directory, handlers, marks } = world(unreadable());
    await directory.put('GITHUB_TOKEN' as SecretName, TOKEN);

    const answer = await handlers['DELETE /v1/secrets/:name'](call(ownerStanding(), 'GITHUB_TOKEN'));

    expect(JSON.parse(answer.body)).toEqual({ name: 'GITHUB_TOKEN', removed: true });
    expect(await directory.list()).toEqual([]);
    await expect(marks.forget('GITHUB_TOKEN' as SecretName)).resolves.toBeUndefined();
  });

  it('turning a mark off writes a fresh empty document, with no passkey, and the next read works', async () => {
    const store = unreadable();
    const { handlers, marks, changes } = world(store);
    await expect(marks.names()).rejects.toThrow();

    const answer = await handlers['DELETE /v1/secrets/:name/every-terminal'](call(ownerStanding(), 'GITHUB_TOKEN'));

    expect(JSON.parse(answer.body)).toEqual({ name: 'GITHUB_TOKEN', everyTerminal: false });
    expect(store.document).toEqual({ format: 1, names: [] });
    expect([...(await marks.names())]).toEqual([]);
    expect(changes()).toBe(1);
  });

  it('a failed write over a READABLE file clears nothing and is raised as it was', async () => {
    const document = { format: 1 as const, names: ['GITHUB_TOKEN' as SecretName] };
    let reset = false;
    const marks = new EveryTerminalMarks(
      {
        read: async () => document,
        update: async () => {
          throw new Error('disk full');
        },
        reset: async () => {
          reset = true;
        },
      },
      async () => undefined,
      () => false,
    );

    await expect(marks.unmark('GITHUB_TOKEN' as SecretName)).rejects.toThrow('disk full');
    expect(reset).toBe(false);
  });

  it('keeps refusing every open until the owner acts: the environment stays unreadable, then empty after the reset', async () => {
    const { marks } = world(unreadable());
    expect(await marks.environment()).toEqual({ ok: false, error: { kind: 'unreadable' } });

    await marks.unmark('GITHUB_TOKEN' as SecretName);

    expect(await marks.environment()).toEqual({ ok: true, value: {} });
  });
});

test('a mark queued during automatic deletion cannot leave a mark for the deleted value', async () => {
  const w = world();
  const name = 'GITHUB_TOKEN' as SecretName;
  await w.directory.put(name, TOKEN);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deleting = w.marks.withTurn(async () => {
    entered.resolve();
    await release.promise;
    return await w.directory.remove(name);
  });
  await entered.promise;
  let settled = false;
  const marking = refusal(w.handlers['PUT /v1/secrets/:name/every-terminal'](call(ownerStanding(), name))).then(
    result => {
      settled = true;
      return result;
    },
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(settled).toBe(false);
  release.resolve();
  expect(await deleting).toBe(true);
  expect((await marking).status).toBe(404);
  expect(await w.marks.names()).toEqual(new Set());
  expect(await w.directory.list()).toEqual([]);
});
