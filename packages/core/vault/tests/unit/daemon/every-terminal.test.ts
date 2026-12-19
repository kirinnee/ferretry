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
import vault from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { secretRouteHandlers } from '../../../daemon/lib/runtime/mounts/secrets.ts';
import { ChildEnvironments } from '../../../daemon/lib/secrets/child-environments.ts';
import { EveryTerminalMarks } from '../../../daemon/lib/secrets/every-terminal.ts';
import { SecretExportService, SecretImportService } from '../../../daemon/lib/secrets/clone.ts';
import { SecretUseService } from '../../../daemon/lib/secrets/use.ts';
import { NO_REFERENCES } from '../../../daemon/lib/secrets/view.ts';
import { SecretDirectory, SecretVault } from '../../../daemon/lib/secrets/vault.ts';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { EchoSecretChildRunner, FakeSecretCipher, MemoryEveryTerminalStore, MemorySecretDocuments } from './support.ts';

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
  const marks = new EveryTerminalMarks(store, async name => await secretVault.openEntry(name));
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
    changed: () => {
      changes += 1;
    },
  });
  return { directory, documents, marks, handlers, store, changes: () => changes };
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
    const { marks } = world();
    await marks.mark('GONE_KEY' as SecretName, true);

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
    const host = await testHost({
      plugins: [vault, tenant(EVERY_TERMINAL_READER), tenant('rival')],
      fakes: { asks: new StubAsksV2(), gate: new FakeGate() },
    });
    hosts.push(host);
    await host.runJob('inputs-restore');
    return { host, core: host.provided(VaultPort), of: (id: string) => host.provided(VaultPort, id) };
  }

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
});
