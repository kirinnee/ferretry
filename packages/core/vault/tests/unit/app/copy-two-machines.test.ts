/**
 * THE PANEL'S OWN API CODE OVER THE REAL VAULT OF TWO MACHINES, with nothing between them but the browser's two clients.
 *
 * Each machine is the Vault's real route handlers over its real import and export services, its real store and clone crypto
 * (real Ed25519 identities, real X25519/AES sealing). The panel's `CopyRun` talks to them through `VaultClient.call`, which here
 * only dispatches a route key to that machine's handler and turns a refusal into the error the app's client would throw: no fake
 * between the run and a daemon, no hand-made offer or bundle. Only Accounts is a stand-in (it is another plugin: it files
 * create-only and honours the seeds flag exactly as the hook says), because the Vault never imports it.
 */
import { describe, expect, it } from 'bun:test';
import { governedDeviceStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallContext, type Clock, type LocalArrival } from '@ferretry/kernel/contract';
import { testArrival, device as testDevice } from '@ferretry/kernel/testing';
import { type DaemonIdentity, WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { createIdentitySigner, signerFor } from '../../../../kernel/host/session/signer.ts';
import { CopyRun } from '../../../app/features/copy/copy-run.ts';
import type { VaultClient } from '../../../app/shell.tsx';
import type { CloneSealer, DaemonId, SecretCloneAccounts } from '../../../contract/index.ts';
import { secretRouteHandlers } from '../../../daemon/lib/runtime/mounts/secrets.ts';
import {
  type SecretCloneIdentitySource,
  SecretExportService,
  SecretImportService,
} from '../../../daemon/lib/secrets/clone.ts';
import { ChildEnvironments } from '../../../daemon/lib/secrets/child-environments.ts';
import { SecretUseService } from '../../../daemon/lib/secrets/use.ts';
import { NO_REFERENCES } from '../../../daemon/lib/secrets/view.ts';
import { SecretDirectory, SecretVault } from '../../../daemon/lib/secrets/vault.ts';
import { ConfigSecretLimits } from '../../../daemon/adapters/secrets/config-secret-limits.ts';
import { EveryTerminalMarks } from '../../../daemon/lib/secrets/every-terminal.ts';
import type { SecretVaultDocument } from '../../../daemon/lib/secrets/types.ts';
import {
  cloneIdentity,
  EchoSecretChildRunner,
  FakeSecretCipher,
  fakeLimitsConfig,
  MemoryEveryTerminalStore,
  MemorySecretDocuments,
} from '../daemon/support.ts';
import { Refused } from '../../support/app/copy-fixtures.ts';

const CRYPTO = new WebCryptoCloneCrypto();
const CLOCK = { now: () => new Date(Date.now()).toISOString() } as unknown as Clock;
const ENVS = new ChildEnvironments();

async function makeIdentity(): Promise<DaemonIdentity> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return await CRYPTO.importDaemonIdentity(
    ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join('\n'),
  );
}

/** A store whose next write can be made to fail the way a full disk does (a raw error, never a store error). */
class FlakyDocuments extends MemorySecretDocuments {
  failNext = false;
  override async write(document: SecretVaultDocument): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("ENOSPC: no space left on device, write '/home/fy/state/vault/vault.json.tmp-1'");
    }
    await super.write(document);
  }
}

/** Accounts as the hook sees it: seals the handles it is asked for (and their seeds only when asked), files create-only. */
class FakeAccounts implements SecretCloneAccounts {
  readonly held = new Map<string, { site: string; seed: string | undefined }>();
  sealed = 0;
  constructor(private readonly carried: Record<string, { site: string; seed: string }> = {}) {}
  async seal(ask: { ids: readonly string[]; seeds: boolean }, sealer: CloneSealer) {
    this.sealed += 1;
    const body = ask.ids.map(id => ({
      id,
      site: this.carried[id]?.site,
      seed: ask.seeds ? this.carried[id]?.seed : undefined,
    }));
    return await sealer.seal(new TextEncoder().encode(JSON.stringify(body)));
  }
  async file(opened: Uint8Array, ask: { ids: readonly string[]; seeds: boolean }) {
    const body = JSON.parse(new TextDecoder().decode(opened)) as { id: string; site: string; seed?: string }[];
    const imported: string[] = [];
    const skipped: { id: string; as: string; why: 'already-here' }[] = [];
    for (const account of body) {
      const same = [...this.held].find(([, held]) => held.site === account.site);
      if (same !== undefined) skipped.push({ id: account.id, as: same[0], why: 'already-here' });
      else {
        this.held.set(account.id, { site: account.site, seed: ask.seeds ? account.seed : undefined });
        imported.push(account.id);
      }
    }
    return { imported, skipped };
  }
}

/**
 * THE KERNEL'S OWN SIGNER, as the Vault's daemon half wires it (`kernelCloneIdentity` in `daemon/index.ts`): the offer's fields go
 * to `kernel.signer.signSecretOffer` (the real `createIdentitySigner`, asked as the `vault` plugin), nothing else. `cloneIdentity`
 * in `../daemon/support.ts` is a STAND-IN that re-implements the signed bytes and has no refusals of its own, which is why a rule
 * the kernel refused (an offer with no names) was never reached by any test of a copy.
 */
function kernelSignedIdentity(identity: DaemonIdentity): SecretCloneIdentitySource {
  const signer = signerFor(
    'vault',
    createIdentitySigner({
      daemonId: identity.daemonId,
      publicKeySpki: identity.publicKeySpki,
      sign: async message => new Uint8Array(await crypto.subtle.sign('Ed25519', identity.privateKey, message)),
    }),
  );
  return {
    daemonId: async () => identity.daemonId as DaemonId,
    signOffer: async fields => {
      const signed = await signer.signSecretOffer({ ...fields }).catch(error => { console.error('SIGNER ERROR', String(error), JSON.stringify(Object.keys(fields)), JSON.stringify(fields.names), typeof fields.v, fields.scope); throw error; });
      return { ...signed, daemonId: signed.daemonId as DaemonId };
    },
  };
}

async function machine(
  identity: DaemonIdentity,
  accounts: FakeAccounts,
  documents = new FlakyDocuments(),
  signing: 'stand-in' | 'kernel' = 'stand-in',
) {
  const cipher = new FakeSecretCipher();
  const directory = new SecretDirectory(documents, cipher, CLOCK);
  const vault = new SecretVault(documents, cipher);
  const idSource = signing === 'kernel' ? kernelSignedIdentity(identity) : cloneIdentity(CRYPTO, identity);
  const handlers = secretRouteHandlers({
    directory,
    references: NO_REFERENCES,
    uses: new SecretUseService(vault, new EchoSecretChildRunner(ENVS), ENVS),
    imports: new SecretImportService({
      crypto: CRYPTO,
      identity: idSource,
      directory,
      clock: CLOCK,
      accounts: () => accounts,
    }),
    exports: new SecretExportService({
      crypto: CRYPTO,
      identity: idSource,
      vault,
      directory,
      clock: CLOCK,
      accounts: () => accounts,
    }),
    everyTerminal: new EveryTerminalMarks(
      new MemoryEveryTerminalStore(),
      async name => await vault.openEntry(name),
      () => false,
    ),
    limits: new ConfigSecretLimits(fakeLimitsConfig().config),
    changed: () => undefined,
    callerFor: async () => ({}),
    projectOf: async () => undefined,
    scopeNoted: () => () => undefined,
  });
  return { identity, directory, vault, handlers, accounts, documents };
}
type Machine = Awaited<ReturnType<typeof machine>>;

/** The passkey a person gives: `claim` says whether the prompt was answered. Only the act's own proof is ever consulted. */
function governed(claim: (act?: unknown) => boolean, body: unknown, params: Record<string, string>): CallContext {
  const standing = governedDeviceStanding('phone', {});
  const base = {
    request: {
      method: 'POST',
      path: '/v1/secrets',
      query: new Map(),
      headers: new Map(),
      arrival: { kind: 'local', privileged: false } as unknown as LocalArrival,
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    },
    params: new Map(Object.entries(params)),
    ...standing,
    claimFreshStepUp: claim as never,
  } as CallContext;
  const principal = standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined;
  return { ...base, request: { ...base.request, arrival: testArrival(testDevice('phone')), principal } } as CallContext;
}

/** The app's client for one machine: dispatches a route key to that machine's handler and throws what the app would throw. */
function clientOf(
  m: Machine,
  control: { claim: (act?: unknown) => boolean; lose?: (route: string) => boolean },
): VaultClient {
  return {
    call: (async (route: string, init?: { body?: unknown; params?: Record<string, string> }) => {
      const handler = (m.handlers as Record<string, (ctx?: CallContext) => Promise<{ status: number; body: string }>>)[
        route
      ];
      if (handler === undefined) throw new Error(`no route ${route}`);
      let answer: { status: number; body: string };
      try {
        answer = await handler(governed(control.claim, init?.body, init?.params ?? {}));
      } catch (error) {
        if (error instanceof ApiError)
          throw new Refused(error.status, error.code ?? 'error', error.message, undefined, error.extra);
        throw error;
      }
      if (control.lose?.(route) === true) throw new Refused(0, 'carrier_outage', 'gone', true);
      const body = JSON.parse(answer.body) as Record<string, unknown>;
      if (answer.status === 403 && body.demand !== undefined)
        throw new Refused(403, 'grant_step_up_required', 'Confirm it is you.');
      if (answer.status >= 400)
        throw new Refused(
          answer.status,
          String(body.code ?? 'error'),
          String(body.error ?? body.message ?? ''),
          undefined,
          body,
        );
      return body;
    }) as VaultClient['call'],
  };
}

const value = async (m: Machine, name: string): Promise<string | undefined> =>
  (await m.vault.openEntry(name as never))?.value;

async function world(
  options: { targetAccounts?: FakeAccounts; flaky?: boolean; signing?: 'stand-in' | 'kernel' } = {},
) {
  const [a, b] = await Promise.all([makeIdentity(), makeIdentity()]);
  const sourceAccounts = new FakeAccounts({
    GITHUB: { site: 'github.com', seed: 'JBSWY3DPEHPK3PXP' },
    GOOGLE: { site: 'google.com', seed: 'KRSXG5CTMVRXEZLU' },
  });
  const source = await machine(a, sourceAccounts);
  const target = await machine(b, options.targetAccounts ?? new FakeAccounts(), undefined, options.signing);
  await source.directory.put('API_KEY' as never, 'sk-live-source-api');
  await source.directory.put('DB_PASSWORD' as never, 'source-db-password');
  await source.directory.put('GROQ_API_KEY' as never, 'gsk-source-groq');
  await target.directory.put('DB_PASSWORD' as never, 'target-db-password');
  const control = {
    claim: (() => true) as (act?: unknown) => boolean,
    lose: undefined as undefined | ((route: string) => boolean),
  };
  const here = clientOf(source, control);
  const there = clientOf(target, control);
  const run = (ask: { names: string[]; accounts?: { ids: string[]; seeds: boolean } }) =>
    new CopyRun(
      {
        here,
        target: there,
        press: async act => await act(),
        ends: { picked: b.daemonId, pickedName: 'Home Desk', here: a.daemonId },
        now: Date.now,
      },
      ask,
    );
  return { source, target, control, run, sourceAccounts };
}

/** What a finished copy answered, as plain names, so a test compares it with plain strings. */
interface Answered {
  readonly imported: string[];
  readonly kept: string[];
  readonly accounts?: { readonly imported: string[]; readonly skipped: { id: string; as: string; why: string }[] };
}
const result = (state: { phase: string }): Answered => {
  expect(state.phase).toBe('done');
  return (state as unknown as { result: Answered }).result;
};

describe('a copy between two real Vaults, through the panel’s own API code', () => {
  it('secrets, accounts and seeds: new secrets arrive, one the other machine holds is kept, an account it holds is skipped', async () => {
    const targetAccounts = new FakeAccounts();
    targetAccounts.held.set('GOOGLE', { site: 'google.com', seed: undefined });
    const w = await world({ targetAccounts });
    const run = w.run({ names: ['API_KEY', 'DB_PASSWORD'], accounts: { ids: ['GITHUB', 'GOOGLE'], seeds: true } });

    await run.send();
    expect(run.state.phase).toBe('sealed');
    // Nothing is on the other machine until the second press.
    expect(await value(w.target, 'API_KEY')).toBeUndefined();
    expect(targetAccounts.held.has('GITHUB')).toBe(false);

    await run.save();
    const done = result(run.state);
    expect(done.imported).toEqual(['API_KEY']);
    expect(done.kept).toEqual(['DB_PASSWORD']);
    expect(done.accounts?.imported).toEqual(['GITHUB']);
    expect(done.accounts?.skipped).toEqual([{ id: 'GOOGLE', as: 'GOOGLE', why: 'already-here' }]);
    expect(await value(w.target, 'API_KEY')).toBe('sk-live-source-api');
    expect(await value(w.target, 'DB_PASSWORD')).toBe('target-db-password');
    expect(await value(w.target, 'GROQ_API_KEY')).toBeUndefined();
    expect(targetAccounts.held.get('GITHUB')).toEqual({ site: 'github.com', seed: 'JBSWY3DPEHPK3PXP' });
  });

  it('the 2FA seed stays behind when its tick is off', async () => {
    const targetAccounts = new FakeAccounts();
    const w = await world({ targetAccounts });
    const run = w.run({ names: [], accounts: { ids: ['GITHUB'], seeds: false } });
    await run.send();
    await run.save();
    expect(result(run.state).accounts?.imported).toEqual(['GITHUB']);
    expect(targetAccounts.held.get('GITHUB')).toEqual({ site: 'github.com', seed: undefined });
  });

  it('a copy of ACCOUNTS ALONE completes through the REAL kernel signer (the stand-in signer hid that the kernel refused an offer with no names)', async () => {
    const targetAccounts = new FakeAccounts();
    const w = await world({ targetAccounts, signing: 'kernel' });
    const run = w.run({ names: [], accounts: { ids: ['GITHUB'], seeds: false } });

    await run.send();
    if (run.state.phase === 'stopped') throw new Error(String((run.state as unknown as { says?: string }).says));
    expect(run.state.phase).toBe('sealed');
    expect(targetAccounts.held.has('GITHUB')).toBe(false);

    await run.save();
    const done = result(run.state);
    expect(done.imported).toEqual([]);
    expect(done.kept).toEqual([]);
    expect(done.accounts?.imported).toEqual(['GITHUB']);
    expect(targetAccounts.held.get('GITHUB')).toEqual({ site: 'github.com', seed: undefined });
  });

  it('a copy of secrets alone files no account and asks for none', async () => {
    const targetAccounts = new FakeAccounts();
    const w = await world({ targetAccounts });
    const run = w.run({ names: ['GROQ_API_KEY'] });
    await run.send();
    await run.save();
    const done = result(run.state);
    expect(done.imported).toEqual(['GROQ_API_KEY']);
    expect(done.accounts).toBeUndefined();
    expect(w.sourceAccounts.sealed).toBe(0);
    expect(targetAccounts.held.size).toBe(0);
  });

  it('PART-WAY, then the secrets again: the accounts are never sent twice, what landed is kept, the rest arrives', async () => {
    const targetAccounts = new FakeAccounts();
    const w = await world({ targetAccounts });
    const run = w.run({ names: ['API_KEY', 'GROQ_API_KEY'], accounts: { ids: ['GITHUB'], seeds: false } });
    await run.send();
    w.target.documents.failNext = true;
    await run.save();

    expect(run.state.phase).toBe('partway');
    const says = (run.state as { says: string }).says;
    expect(says).toContain('This copy stopped part-way');
    expect(says).toContain('These accounts were filed on this machine: GITHUB');
    expect(says).toContain('Do not copy the accounts again');
    expect(says).not.toContain('ENOSPC');
    // The facts arrive beside the sentence, through the real route, as names only.
    expect((run.state as { facts?: unknown }).facts).toEqual({
      accounts: { filed: ['GITHUB'], notConfirmed: [], skipped: [] },
      secrets: { held: [], notHeld: ['API_KEY', 'GROQ_API_KEY'], notConfirmed: [] },
    });
    expect(targetAccounts.held.has('GITHUB')).toBe(true);
    expect(await value(w.target, 'API_KEY')).toBeUndefined();

    // The panel's one button: the same secrets, no accounts.
    const again = w.run({ names: ['API_KEY', 'GROQ_API_KEY'] });
    await again.send();
    await again.save();
    const done = result(again.state);
    expect(done.imported).toEqual(['API_KEY', 'GROQ_API_KEY']);
    expect(done.accounts).toBeUndefined();
    expect(w.sourceAccounts.sealed).toBe(1);
    expect([...targetAccounts.held.keys()]).toEqual(['GITHUB']);
    expect(await value(w.target, 'GROQ_API_KEY')).toBe('gsk-source-groq');
  });

  it('a secrets copy that is run twice keeps what landed the first time', async () => {
    const w = await world();
    const first = w.run({ names: ['API_KEY'] });
    await first.send();
    await first.save();
    const second = w.run({ names: ['API_KEY', 'GROQ_API_KEY'] });
    await second.send();
    await second.save();
    const done = result(second.state);
    expect(done.imported).toEqual(['GROQ_API_KEY']);
    expect(done.kept).toEqual(['API_KEY']);
  });

  it('a cancelled passkey on this machine spends nothing: the same offer seals on the next press', async () => {
    const w = await world();
    const run = w.run({ names: ['API_KEY'] });
    let asked = 0;
    w.control.claim = () => ++asked > 1;
    await run.send();
    expect(run.state.phase).toBe('ready');
    await run.send();
    expect(run.state.phase).toBe('sealed');
    await run.save();
    expect(result(run.state).imported).toEqual(['API_KEY']);
  });

  it('a cancelled passkey on the other machine spends nothing: the same sealed copy saves on the next press', async () => {
    const targetAccounts = new FakeAccounts();
    const w = await world({ targetAccounts });
    const run = w.run({ names: [], accounts: { ids: ['GITHUB'], seeds: false } });
    await run.send();
    // The target asks for its own passkey for accounts; this press says no.
    w.control.claim = () => false;
    await run.save();
    expect(run.state.phase).toBe('sealed');
    expect(targetAccounts.held.size).toBe(0);
    w.control.claim = () => true;
    await run.save();
    expect(result(run.state).accounts?.imported).toEqual(['GITHUB']);
  });

  it('LOST ANSWER after the target filed it: not known, and the read-back shows what is there now', async () => {
    const w = await world();
    const run = w.run({ names: ['API_KEY'] });
    await run.send();
    w.control.lose = route => route === 'POST /v1/secrets/imports/:importId';
    await run.save();
    expect(run.state.phase).toBe('unknown');
    expect(run.state).toEqual({ phase: 'unknown', here: { secrets: ['API_KEY'], accounts: undefined } });
    expect(await value(w.target, 'API_KEY')).toBe('sk-live-source-api');
    // Nothing is sent again by itself, and the spent import refuses a second try.
    await run.save();
    expect(run.state.phase).toBe('unknown');
  });
});
