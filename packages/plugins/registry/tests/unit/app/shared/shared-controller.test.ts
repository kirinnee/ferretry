/**
 * Everything a member does in this browser, behind fake ports: a key saved only after `joined`, a
 * refusal that marks and never deletes, and nothing shown before it verifies.
 */

import { beforeAll, describe, expect, it } from 'bun:test';
import {
  RegistryShareCodeSchema,
  formatShareFragment,
  type JoinProofOptions,
  type MemberJoinedResponse,
  type MemberJoinProof,
  type SharedRegistryItem,
  SharedRegistryItemSchema,
  type SharedRegistryManifest,
  type ShareLinkSeed,
  type SignedRegistryItemVersions,
} from '../../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import type { DaemonIdentity } from '../../../../daemon/lib/relay-wire/kernel-wire/index.ts';
import should from 'should';
import type { z } from 'zod';
import {
  ITEM_NOT_THE_LISTED_ONE,
  PASSKEY_NOT_USABLE,
  type SharedBrowse,
  SharedController,
  type SharedControllerPorts,
  type UpdateSource,
  VERSIONS_NOT_THE_LISTED_ONES,
} from '../../../../app/features/shared/shared-controller.ts';
import {
  JOIN_REFUSED_SENTENCE,
  NOT_A_SHARE_LINK,
  NOT_SHOWN_SENTENCE,
} from '../../../../app/features/shared/shared-model.ts';
import { type MemberClient, MemberRefusedError, MemberUnreachableError } from '../../../../app/lib/member-client.ts';
import { MemberKeyUnsupportedError, type MemberSubscription } from '../../../../app/lib/member-keys.ts';
import { type CredentialsPort, passkeySentence } from '@ferretry/app';
import type { JoinOptionsResult, JoinResult } from '../../../../app/lib/member-transport.ts';
import {
  crypto,
  mcpItem,
  newIdentity,
  SKILL_ITEM_ID,
  signedFile,
  signedVersionsOf,
  skillItem,
} from '../support/registry-files.ts';
import { MemoryMemberKeyStore, testMemberKeys, testSubscription } from '../support/member-keys.ts';
import { olderCopySentence, SavedCopies } from '../../../../app/lib/saved-copies.ts';
import { MemorySavedCopyDatabase } from '../support/saved-copies.ts';
import { signRegistryManifest } from '../../../support/registry-crypto.ts';
import { previewRequest } from '../../../../app/features/registries/registry-install-model.ts';
import { verifySharedRegistryFile } from '../../../../app/lib/registry-signature.ts';

const NOW = new Date('2026-10-31T10:00:00.000Z');
const ORIGIN = 'https://app.ferretry.test';
const CODE = RegistryShareCodeSchema.parse('fy_share_FAKEFAKEFAKEFAKEFAKEFA');
const buffer = (...values: number[]) => Uint8Array.from(values).buffer as ArrayBuffer;
const http = (code: string, status = 409) => new DaemonCallError(status, code, 'refused');

let publisher: DaemonIdentity;
let seed: ShareLinkSeed;
let item: SharedRegistryItem;

beforeAll(async () => {
  publisher = await newIdentity();
  seed = { daemonUrl: 'https://studio.example.test', daemonId: publisher.daemonId, code: CODE };
  item = skillItem(publisher.daemonId);
});

const credentials = (): CredentialsPort => ({
  create: async () =>
    ({
      type: 'public-key',
      rawId: buffer(0xaa),
      response: { clientDataJSON: buffer(0x7b), attestationObject: buffer(0xa0) },
    }) as unknown as Credential,
  get: async () =>
    ({
      type: 'public-key',
      rawId: buffer(0xaa),
      response: { clientDataJSON: buffer(0x7b), authenticatorData: buffer(1), signature: buffer(2) },
    }) as unknown as Credential,
});

type Handler = (init: RequestInit | undefined) => unknown;

class FakeClient implements MemberClient {
  closed = 0;
  readonly seen: string[] = [];
  constructor(private readonly handlers: Readonly<Record<string, Handler>>) {}
  async request<T extends z.ZodType>(path: string, _schema: T, init?: RequestInit): Promise<z.infer<T>> {
    const key = `${init?.method ?? 'GET'} ${path}`;
    this.seen.push(key);
    const handler = this.handlers[key];
    if (handler === undefined) throw new Error(`no handler for ${key}`);
    return handler(init) as z.infer<T>;
  }
  close(): void {
    this.closed += 1;
  }
}

const joinedResponse = (overrides: Partial<MemberJoinedResponse> = {}): MemberJoinedResponse => ({
  memberId: 'mbr_AAAAAAAAAAAAAAAAAAAAAA',
  keyId: 'mk_AAAAAAAAAAAAAAAAAAAAAA',
  label: 'Alice',
  daemonId: publisher.daemonId,
  daemonName: 'Studio',
  registryCount: 1,
  carriers: [],
  passkeyWindowEndsAt: '2026-10-31T10:10:00.000Z',
  memberUnlockDays: 30,
  ...overrides,
});

interface Rig {
  readonly controller: SharedController;
  readonly keys: MemoryMemberKeyStore;
  readonly opened: MemberSubscription[];
  readonly joins: number[];
  readonly passkeys: (MemberJoinProof | undefined)[];
  readonly clients: FakeClient[];
}

const rig = (
  handlers: Readonly<Record<string, Handler>> = {},
  overrides: Omit<Partial<SharedControllerPorts>, 'join'> & { join?: JoinResult } = {},
): Rig => {
  const keys = new MemoryMemberKeyStore();
  const opened: MemberSubscription[] = [];
  const joins: number[] = [];
  const passkeys: (MemberJoinProof | undefined)[] = [];
  const clients: FakeClient[] = [];
  const { join: joinResult, ...ports } = overrides;
  const controller = new SharedController({
    keys,
    mint: testMemberKeys,
    join: async ({ passkey }) => {
      joins.push(1);
      passkeys.push(passkey);
      return (
        joinResult ?? {
          kind: 'joined',
          response: joinedResponse(),
          carrier: { kind: 'direct', daemonUrl: seed.daemonUrl },
        }
      );
    },
    openClient: async subscription => {
      opened.push(subscription);
      const client = new FakeClient(handlers);
      clients.push(client);
      return client;
    },
    credentials: credentials(),
    origin: ORIGIN,
    crypto,
    now: () => NOW,
    clientName: () => 'Alice’s phone',
    passkeysSupported: true,
    ...ports,
  });
  return { controller, keys, opened, joins, passkeys, clients };
};

describe('begin', () => {
  it('should say a fragment that is not a share link is not one, and touch nothing', async () => {
    const { controller, keys } = rig();
    const result = await controller.begin('v1;url=nope');
    should(result).match({ kind: 'invalid', sentence: NOT_A_SHARE_LINK });
    should(keys.saved).be.empty();
  });

  it('should read a new publisher, and a known one by its fingerprint', async () => {
    const { controller, keys } = rig();
    const fragment = `#${formatShareFragment(seed)}`;
    should(await controller.begin(fragment)).match({ kind: 'new', seed: { daemonId: publisher.daemonId } });
    const known = await testSubscription(publisher.daemonId);
    keys.subscriptions.set(known.daemonId, known);
    should(await controller.begin(fragment)).match({ kind: 'known', subscription: { keyId: known.keyId } });
  });
});

describe('join', () => {
  it('should save the keys only after the publisher said joined, under the verified fingerprint', async () => {
    const { controller, keys } = rig();
    const outcome = await controller.join(seed);
    should(outcome.kind).equal('joined');
    should(keys.saved).deepEqual([publisher.daemonId]);
    const saved = keys.subscriptions.get(publisher.daemonId);
    should(saved).match({
      ownLabel: 'Studio',
      memberLabel: 'Alice',
      status: 'active',
      daemonUrl: seed.daemonUrl,
      joinedAt: NOW.toISOString(),
      unlockDays: 30,
    });
    should(saved?.signingKey).be.instanceof(CryptoKey);
  });

  it('should remember the address that answered when it was the direct one, else the link’s', async () => {
    const direct = rig(
      {},
      {
        join: {
          kind: 'joined',
          response: joinedResponse(),
          carrier: { kind: 'direct', daemonUrl: 'https://other.test' },
        },
      },
    );
    await direct.controller.join(seed);
    should(direct.keys.subscriptions.get(publisher.daemonId)?.daemonUrl).equal('https://other.test');

    const relayed = rig(
      {},
      {
        join: {
          kind: 'joined',
          response: joinedResponse(),
          carrier: { kind: 'relay', relayUrl: 'wss://relay.ferretry.test' },
        },
      },
    );
    await relayed.controller.join(seed);
    should(relayed.keys.subscriptions.get(publisher.daemonId)?.daemonUrl).equal(seed.daemonUrl);
  });

  it('should save nothing and say the one refusal sentence when the publisher refuses', async () => {
    const { controller, keys } = rig({}, { join: { kind: 'refused', maybeSpentUnheard: false } });
    should(await controller.join(seed)).match({ kind: 'refused', sentence: JOIN_REFUSED_SENTENCE });
    should(keys.saved).be.empty();
  });

  it('should not believe a publisher that answers as a different fingerprint', async () => {
    const other = await newIdentity();
    const { controller, keys } = rig(
      {},
      {
        join: {
          kind: 'joined',
          response: joinedResponse({ daemonId: other.daemonId }),
          carrier: { kind: 'direct', daemonUrl: seed.daemonUrl },
        },
      },
    );
    should(await controller.join(seed)).match({ kind: 'refused', sentence: JOIN_REFUSED_SENTENCE });
    should(keys.saved).be.empty();
  });

  it('should save nothing when no carrier answers, and warn if the code may be spent', async () => {
    const plain = rig({}, { join: { kind: 'unreachable', maybeSpentUnheard: false, tried: 2 } });
    const spent = rig({}, { join: { kind: 'unreachable', maybeSpentUnheard: true, tried: 2 } });
    const first = await plain.controller.join(seed);
    const second = await spent.controller.join(seed);
    should(first.kind).equal('unreachable');
    should(second.kind).equal('unreachable');
    should((second as { sentence: string }).sentence).not.equal((first as { sentence: string }).sentence);
    should(plain.keys.saved).be.empty();
    should(spent.keys.saved).be.empty();
  });

  it('should send nothing when this browser cannot make the keys', async () => {
    const unsupported = rig(
      {},
      {
        mint: async () => {
          throw new MemberKeyUnsupportedError();
        },
      },
    );
    const outcome = await unsupported.controller.join(seed);
    should(outcome.kind).equal('unsupported');
    should(unsupported.joins).be.empty();

    const odd = rig(
      {},
      {
        mint: async () => {
          throw 'nope';
        },
      },
    );
    should(await odd.controller.join(seed)).match({ kind: 'unsupported', sentence: 'This browser cannot join.' });
  });

  it('should close a pooled client for the publisher it replaces', async () => {
    const stale = await testSubscription(publisher.daemonId, { status: 'refused' });
    const { controller, clients } = rig({
      'GET /v1/shared/me': () => {
        throw new MemberUnreachableError(1);
      },
    });
    await controller.browse(stale);
    should(clients[0]?.closed).equal(0);
    await controller.join(seed);
    await Promise.resolve();
    should(clients[0]?.closed).equal(1);
  });
});

const CHALLENGE: JoinProofOptions = {
  challenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  rpId: 'app.ferretry.test',
  allowCredentials: [{ type: 'public-key', id: 'qg' }],
  timeout: 60_000,
};
const DIRECT = { kind: 'direct', daemonUrl: 'https://studio.example.test' } as const;
const answer = (a: Extract<JoinOptionsResult, { kind: 'answer' }>['answer']): JoinOptionsResult => ({
  kind: 'answer',
  answer: a,
  carrier: DIRECT,
});
const challenge = (): JoinOptionsResult => answer({ kind: 'challenge', memberLabel: 'Alice', options: CHALLENGE });
const failingCredentials = (error: unknown): CredentialsPort => ({
  create: credentials().create,
  get: async () => {
    throw error;
  },
});
const named = (name: string) => Object.assign(new Error(name), { name });

describe('join when the publisher asks for a passkey first', () => {
  it('should join as it always did when the publisher says no proof is wanted', async () => {
    const { controller, joins, passkeys } = rig(
      {},
      { joinOptions: async () => answer({ kind: 'open', why: 'first-browser' }) },
    );
    should(await controller.join(seed)).match({ kind: 'joined', proved: false });
    should(joins).have.length(1);
    should(passkeys).eql([undefined]);
  });

  it('should say the one refusal and send no join when the options ask is refused', async () => {
    const { controller, joins } = rig({}, { joinOptions: async () => ({ kind: 'refused' }) });
    should(await controller.join(seed)).match({ kind: 'refused', sentence: JOIN_REFUSED_SENTENCE });
    should(joins).be.empty();
  });

  it('should say it could not reach the publisher, and send no join, when no carrier answers the options ask', async () => {
    const { controller, joins } = rig({}, { joinOptions: async () => ({ kind: 'unreachable' }) });
    should(await controller.join(seed)).match({ kind: 'unreachable' });
    should(joins).be.empty();
  });

  it('should hold the join until the person taps, then join with their passkey and save the keys', async () => {
    const { controller, joins, keys, passkeys } = rig({}, { joinOptions: async () => challenge() });
    const step = await controller.join(seed);
    if (step.kind !== 'prove') throw new Error('expected a prove step');
    should(step.memberLabel).equal('Alice');
    should(joins).be.empty();
    should(keys.saved).be.empty();
    const ended = await step.prove();
    should(ended).match({ kind: 'joined', proved: true });
    should(joins).have.length(1);
    should(passkeys[0]).match({ credentialId: 'qg' });
    should(keys.saved).deepEqual([publisher.daemonId]);
  });

  it('should say no passkey here, and join nothing, when the person dismisses or has none', async () => {
    for (const error of [named('NotAllowedError'), named('AbortError')]) {
      const { controller, joins } = rig(
        {},
        { joinOptions: async () => challenge(), credentials: failingCredentials(error) },
      );
      const step = await controller.join(seed);
      if (step.kind !== 'prove') throw new Error('expected a prove step');
      should(await step.prove()).eql({ kind: 'no-passkey', memberLabel: 'Alice' });
      should(joins).be.empty();
    }
    const none = rig(
      {},
      {
        joinOptions: async () =>
          answer({
            kind: 'challenge',
            memberLabel: 'Alice',
            options: { ...CHALLENGE, allowCredentials: [] } as unknown as JoinProofOptions,
          }),
      },
    );
    const step = await none.controller.join(seed);
    if (step.kind !== 'prove') throw new Error('expected a prove step');
    should(await step.prove()).eql({ kind: 'no-passkey', memberLabel: 'Alice' });
  });

  it('should say why when the passkey ceremony cannot run here', async () => {
    const insecure = rig(
      {},
      { joinOptions: async () => challenge(), credentials: failingCredentials(named('SecurityError')) },
    );
    const first = await insecure.controller.join(seed);
    if (first.kind !== 'prove') throw new Error('expected a prove step');
    should(await first.prove()).match({ kind: 'unsupported', sentence: passkeySentence('insecure-origin', ORIGIN) });

    const old = rig({}, { joinOptions: async () => challenge(), passkeysSupported: false });
    const second = await old.controller.join(seed);
    if (second.kind !== 'prove') throw new Error('expected a prove step');
    should(await second.prove()).match({ kind: 'unsupported', sentence: passkeySentence('unsupported', ORIGIN) });

    const odd = rig({}, { joinOptions: async () => challenge(), credentials: failingCredentials(new Error('boom')) });
    const third = await odd.controller.join(seed);
    if (third.kind !== 'prove') throw new Error('expected a prove step');
    should(await third.prove()).match({ kind: 'unsupported', sentence: PASSKEY_NOT_USABLE });
  });

  it('should send the person to try again when the publisher refuses the proof, and keep nothing', async () => {
    const { controller, keys } = rig(
      {},
      { joinOptions: async () => challenge(), join: { kind: 'refused', maybeSpentUnheard: false } },
    );
    const step = await controller.join(seed);
    if (step.kind !== 'prove') throw new Error('expected a prove step');
    should(await step.prove()).eql({ kind: 'no-passkey', memberLabel: 'Alice' });
    should(keys.saved).be.empty();
  });

  it('should pass on a publisher that cannot be reached once the proof is signed', async () => {
    const { controller } = rig(
      {},
      { joinOptions: async () => challenge(), join: { kind: 'unreachable', maybeSpentUnheard: false, tried: 2 } },
    );
    const step = await controller.join(seed);
    if (step.kind !== 'prove') throw new Error('expected a prove step');
    should(await step.prove()).match({ kind: 'unreachable' });
  });
});

const me = (registryId: string) => ({
  memberId: 'mbr_AAAAAAAAAAAAAAAAAAAAAA',
  keyId: 'mk_AAAAAAAAAAAAAAAAAAAAAA',
  label: 'Alice',
  daemonId: publisher.daemonId,
  daemonName: 'Studio',
  registries: [{ registryId, name: "Kirin's registry", revision: 1 }],
  carriers: [],
  unlockExpiresAt: '2026-11-30T10:00:00.000Z',
  passkeys: 1,
});

describe('passkey and unlock', () => {
  it('should create the passkey and register it', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, clients } = rig({
      'POST /v1/shared/passkeys/options': () => ({
        challenge: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA',
        rp: { id: 'app.ferretry.test', name: 'Ferretry' },
        user: { id: 'CQk', name: 'Alice', displayName: 'Alice' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: 60000,
        excludeCredentials: [],
      }),
      'POST /v1/shared/passkeys': () => ({ id: 'AA', origin: ORIGIN, createdAt: NOW.toISOString() }),
    });
    should((await controller.addPasskey(sub)).kind).equal('ok');
    should(clients[0]?.seen).deepEqual(['POST /v1/shared/passkeys/options', 'POST /v1/shared/passkeys']);
  });

  it('should say the window is closed in a sentence, and not mark the key', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, keys } = rig({
      'POST /v1/shared/passkeys/options': () => {
        throw http('member_registration_closed');
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    const result = await controller.addPasskey(sub);
    should(result).match({ kind: 'failed', problem: { kind: 'window-closed' } });
    should(keys.refused).be.empty();
  });

  it('should mark a refused key, keep it, and say it was refused', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, keys, clients } = rig({
      'POST /v1/shared/passkeys/options': () => {
        throw new MemberRefusedError();
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.addPasskey(sub)).kind).equal('refused');
    should(keys.refused).deepEqual([publisher.daemonId]);
    should(keys.forgotten).be.empty();
    should(keys.subscriptions.get(publisher.daemonId)).match({ status: 'refused', refusedAt: NOW.toISOString() });
    await Promise.resolve();
    should(clients[0]?.closed).equal(1);
  });

  it('should ask once more with the kept key and take the refused mark off when the publisher answers', async () => {
    const sub = await testSubscription(publisher.daemonId, { status: 'refused' });
    const { controller, keys, clients } = rig({ 'GET /v1/shared/me': () => me(`cat_${'a'.repeat(22)}`) });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.tryAgain(sub)).kind).equal('ok');
    should(clients[0]?.seen).deepEqual(['GET /v1/shared/me']);
    should(keys.subscriptions.get(publisher.daemonId)?.status).equal('active');
    should(keys.forgotten).be.empty();
  });

  it('should take the mark off when the publisher answers locked, because the key was accepted', async () => {
    const sub = await testSubscription(publisher.daemonId, { status: 'refused' });
    const { controller, keys } = rig({
      'GET /v1/shared/me': () => {
        throw http('member_locked', 403);
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.tryAgain(sub)).kind).equal('ok');
    should(keys.subscriptions.get(publisher.daemonId)?.status).equal('active');
    should(keys.forgotten).be.empty();
  });

  it('should leave the mark on, and delete nothing, when the publisher still refuses the key', async () => {
    const sub = await testSubscription(publisher.daemonId, { status: 'refused' });
    const { controller, keys } = rig({
      'GET /v1/shared/me': () => {
        throw new MemberRefusedError();
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.tryAgain(sub)).kind).equal('refused');
    should(keys.subscriptions.get(publisher.daemonId)?.status).equal('refused');
    should(keys.forgotten).be.empty();
  });

  it('should keep the mark when the publisher cannot be reached, and say why', async () => {
    const sub = await testSubscription(publisher.daemonId, { status: 'refused' });
    const { controller, keys } = rig({
      'GET /v1/shared/me': () => {
        throw new MemberUnreachableError(1);
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.tryAgain(sub)).kind).equal('failed');
    should(keys.subscriptions.get(publisher.daemonId)?.status).equal('refused');
  });

  it('should unlock with the passkey and return when it ends', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller } = rig({
      'POST /v1/shared/unlock/options': () => ({
        challenge: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA',
        rpId: 'app.ferretry.test',
        allowCredentials: [{ type: 'public-key', id: 'qg' }],
        timeout: 60000,
      }),
      'POST /v1/shared/unlock': () => ({ unlockedUntil: '2026-11-30T10:00:00.000Z' }),
    });
    should(await controller.unlock(sub)).match({ kind: 'ok', value: '2026-11-30T10:00:00.000Z' });
  });
});

describe('redeem', () => {
  const redeemWith = async (handler: Handler) => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller } = rig({ 'POST /v1/shared/redeem': handler });
    return await controller.redeem(sub, CODE);
  };

  it('should add the registries a code gives', async () => {
    const result = await redeemWith(() => ({ added: [{ registryId: item.registryId, name: 'Tools' }] }));
    should(result).match({ kind: 'ok', value: { kind: 'added', response: { added: [{ name: 'Tools' }] } } });
  });

  it('should answer a code made for someone else, or for a new person, with a sentence each', async () => {
    const other = await redeemWith(() => {
      throw http('share_other_member');
    });
    const fresh = await redeemWith(() => {
      throw http('share_new_member');
    });
    should(other).match({ kind: 'ok', value: { kind: 'refused', sentence: /someone else/u } });
    should(fresh).match({ kind: 'ok', value: { kind: 'refused', sentence: /already a member/u } });
  });

  it('should let any other error through as a failure', async () => {
    const result = await redeemWith(() => {
      throw new MemberUnreachableError(1);
    });
    should(result).match({ kind: 'failed', problem: { kind: 'unreachable' } });
  });
});

describe('browse and openItem', () => {
  const browsed = async (signedOf: () => unknown, sub?: MemberSubscription) => {
    const file = await signedFile(publisher, [item]);
    const subscription = sub ?? (await testSubscription(publisher.daemonId));
    const handlers = {
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => signedOf() ?? file.signedManifest,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/1`]: () => item,
    };
    const rigged = rig(handlers);
    const result = await rigged.controller.browse(subscription);
    return { file, subscription, result, ...rigged };
  };

  it('should show a registry only after its manifest verifies', async () => {
    const { result } = await browsed(() => undefined);
    const value = (result as { value: SharedBrowse }).value;
    should(value.registries[0]?.manifest?.publisher).equal(publisher.daemonId);
    should(value.registries[0]?.problem).be.undefined();
  });

  it('should not show a manifest signed by a publisher other than the one joined', async () => {
    const other = await newIdentity();
    const otherFile = await signedFile(other, [skillItem(other.daemonId)]);
    const { result } = await browsed(() => otherFile.signedManifest);
    const view = (result as { value: SharedBrowse }).value.registries[0];
    should(view?.problem).equal(NOT_SHOWN_SENTENCE);
    should(view?.manifest).be.undefined();
  });

  it('should not show a manifest for a different registry than the one listed', async () => {
    const file = await signedFile(publisher, [item]);
    const subscription = await testSubscription(publisher.daemonId);
    const { controller } = rig({
      'GET /v1/shared/me': () => me(`cat_${'z'.repeat(22)}`),
      [`GET /v1/shared/registries/cat_${'z'.repeat(22)}/manifest`]: () => file.signedManifest,
    });
    const result = await controller.browse(subscription);
    should((result as { value: SharedBrowse }).value.registries[0]?.problem).equal(NOT_SHOWN_SENTENCE);
  });

  it('should fetch an item at the listed version, verify it, and hand back a file for the install preview', async () => {
    const { controller, result, subscription, file } = await browsed(() => undefined);
    const view = (result as { value: SharedBrowse }).value.registries[0];
    if (view?.manifest === undefined) throw new Error('registry was not shown');
    const entry = view.manifest.items[0];
    if (entry === undefined) throw new Error('no entry');
    const opened = await controller.openItem(subscription, view, entry);
    should(opened.kind).equal('ok');
    const value = (opened as { value: { opened: { file: { items: unknown[]; signedManifest: unknown } } } }).value;
    should(value.opened.file.signedManifest).deepEqual(file.signedManifest);
    should(value.opened.file.items).have.length(1);
  });

  it('should never show an item that does not verify against the manifest', async () => {
    const file = await signedFile(publisher, [item]);
    const subscription = await testSubscription(publisher.daemonId);
    const tampered = { ...item, summary: 'Something else' };
    const { controller } = rig({
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => file.signedManifest,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/1`]: () => tampered,
    });
    const browse = await controller.browse(subscription);
    const view = (browse as { value: SharedBrowse }).value.registries[0];
    const entry = view?.manifest?.items[0];
    if (view === undefined || entry === undefined) throw new Error('registry was not shown');
    const opened = await controller.openItem(subscription, view, entry);
    should(opened).match({ kind: 'failed', problem: { kind: 'gone' } });
  });

  it('should not open another listed item that was served under the tapped item', async () => {
    const other = mcpItem(publisher.daemonId);
    const file = await signedFile(publisher, [item, other]);
    const subscription = await testSubscription(publisher.daemonId);
    const { controller } = rig({
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => file.signedManifest,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/1`]: () => other,
    });
    const browse = await controller.browse(subscription);
    const view = (browse as { value: SharedBrowse }).value.registries[0];
    const tapped = view?.manifest?.items.find(entry => entry.itemId === SKILL_ITEM_ID);
    if (view === undefined || tapped === undefined) throw new Error('registry was not shown');
    const opened = await controller.openItem(subscription, view, tapped);
    should(opened).match({ kind: 'failed', problem: { kind: 'gone', sentence: ITEM_NOT_THE_LISTED_ONE } });
  });

  it('should show the verified manifest line, not the one that was tapped', async () => {
    const { controller, result, subscription } = await browsed(() => undefined);
    const view = (result as { value: SharedBrowse }).value.registries[0];
    const listed = view?.manifest?.items[0];
    if (view === undefined || listed === undefined) throw new Error('registry was not shown');
    const opened = await controller.openItem(subscription, view, { ...listed });
    should((opened as { value: { entry: unknown } }).value.entry).eql(listed);
  });

  it('should refuse to open an item of a registry that was not shown', async () => {
    const { controller } = rig();
    const subscription = await testSubscription(publisher.daemonId);
    const file = await signedFile(publisher, [item]);
    const entry = await import('../../../../app/lib/registry-signature.ts').then(relay =>
      relay.verifySignedRegistryManifest(crypto, file.signedManifest),
    );
    if (!entry.ok) throw new Error('did not verify');
    const first = entry.value.items[0];
    if (first === undefined) throw new Error('no entry');
    const result = await controller.openItem(
      subscription,
      { registryId: item.registryId, name: 'x', revision: 1, problem: NOT_SHOWN_SENTENCE },
      first,
    );
    should(result).match({ kind: 'failed', problem: { kind: 'gone', sentence: NOT_SHOWN_SENTENCE } });
  });

  it('should reuse one client across calls to the same publisher', async () => {
    const { opened, controller, subscription } = await browsed(() => undefined);
    await controller.browse(subscription);
    should(opened).have.length(1);
  });
});

describe('versions and openVersion', () => {
  let v2: SharedRegistryItem;
  let signedVersions: SignedRegistryItemVersions;
  beforeAll(async () => {
    v2 = SharedRegistryItemSchema.parse({ ...item, itemVersion: 2 });
  });

  const shown = async (offer: (manifest: SharedRegistryManifest) => Promise<SignedRegistryItemVersions>) => {
    const file = await signedFile(publisher, [v2]);
    const subscription = await testSubscription(publisher.daemonId);
    const probe = rig({
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => file.signedManifest,
    });
    const view = ((await probe.controller.browse(subscription)) as { value: SharedBrowse }).value.registries[0];
    const manifest = view?.manifest;
    const entry = manifest?.items[0];
    if (view === undefined || manifest === undefined || entry === undefined) throw new Error('registry was not shown');
    signedVersions = await offer(manifest);
    const served: Record<string, Handler> = {
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => file.signedManifest,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/versions`]: () => signedVersions,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/1`]: () => item,
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/2`]: () => v2,
    };
    return { view, manifest, entry, subscription, file, ...rig(served) };
  };
  const offerBoth = (manifest: SharedRegistryManifest) => signedVersionsOf(publisher, manifest, [item, v2], 2);

  it('should hand back the signed list only when it is the publisher’s, for this registry, item and revision', async () => {
    const { controller, view, subscription } = await shown(offerBoth);
    const result = await controller.versions(subscription, view, SKILL_ITEM_ID);
    should(result.kind).equal('ok');
    should((result as { value: SignedRegistryItemVersions }).value.versions.offered).have.length(2);
  });

  it('should not use a list signed by someone else, or for another revision or item', async () => {
    const other = await newIdentity();
    const foreign = await shown(manifest =>
      signedVersionsOf(other, { ...manifest, publisher: other.daemonId }, [item, v2], 2),
    );
    should(await foreign.controller.versions(foreign.subscription, foreign.view, SKILL_ITEM_ID)).match({
      kind: 'failed',
      problem: { kind: 'gone', sentence: VERSIONS_NOT_THE_LISTED_ONES },
    });
    const stale = await shown(manifest =>
      signedVersionsOf(publisher, { ...manifest, revision: manifest.revision + 1 }, [item, v2], 2),
    );
    should(await stale.controller.versions(stale.subscription, stale.view, SKILL_ITEM_ID)).match({
      kind: 'failed',
      problem: { sentence: VERSIONS_NOT_THE_LISTED_ONES },
    });
  });

  it('should not use a list the signature of which does not hold', async () => {
    const { controller, view, subscription } = await shown(async manifest => {
      const real = await signedVersionsOf(publisher, manifest, [item, v2], 2);
      return { ...real, versions: { ...real.versions, current: 1 } };
    });
    should((await controller.versions(subscription, view, SKILL_ITEM_ID)).kind).equal('failed');
  });

  it('should not open or list versions of a registry that was not shown', async () => {
    const { controller, entry, subscription } = await shown(offerBoth);
    const unshown = { registryId: item.registryId, name: 'x', revision: 1, problem: NOT_SHOWN_SENTENCE };
    const gone = { kind: 'failed', problem: { kind: 'gone', sentence: NOT_SHOWN_SENTENCE } };
    should(await controller.versions(subscription, unshown, SKILL_ITEM_ID)).match(gone);
    should(await controller.openVersion(subscription, unshown, entry, 2)).match(gone);
  });

  it('should open the listed version as a store row opens it, with the digest the manifest lists', async () => {
    const { controller, view, entry, manifest, subscription } = await shown(offerBoth);
    const result = await controller.openVersion(subscription, view, entry, 2);
    const value = (result as { value: UpdateSource }).value;
    should(value.item).deepEqual(v2);
    should(value.expectedDigest).equal(entry.digest);
    should(value.signedManifest).deepEqual(view.signed);
    should(value.manifest).deepEqual(manifest);
    should(value.signedVersions).be.undefined();
  });

  it('should open another offered version only against the signed list, with the digest the list gives', async () => {
    const { controller, view, entry, subscription } = await shown(offerBoth);
    const result = await controller.openVersion(subscription, view, entry, 1, signedVersions);
    const value = (result as { value: UpdateSource }).value;
    should(value.item).deepEqual(item);
    should(value.signedVersions).deepEqual(signedVersions);
    should(value.expectedDigest).equal(signedVersions.versions.offered.find(line => line.version === 1)?.digest);
  });

  it('should refuse another version without the list, or one the list does not offer or the publisher served wrongly', async () => {
    const { controller, view, entry, subscription } = await shown(offerBoth);
    should(await controller.openVersion(subscription, view, entry, 1)).match({
      kind: 'failed',
      problem: { sentence: VERSIONS_NOT_THE_LISTED_ONES },
    });
    should((await controller.openVersion(subscription, view, entry, 3, signedVersions)).kind).equal('failed');
    const wrong = await shown(offerBoth);
    const swapped = rig({
      'GET /v1/shared/me': () => me(item.registryId),
      [`GET /v1/shared/registries/${item.registryId}/items/${SKILL_ITEM_ID}/1`]: () => v2,
    });
    should(
      (await swapped.controller.openVersion(wrong.subscription, wrong.view, wrong.entry, 1, signedVersions)).kind,
    ).equal('failed');
  });
});

describe('leave, forget, rename, list, closeAll', () => {
  it('should forget the key only after the leave was answered', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, keys } = rig({ 'DELETE /v1/shared/me/keys/self': () => ({ keyId: sub.keyId }) });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.leave(sub)).kind).equal('ok');
    should(keys.forgotten).deepEqual([publisher.daemonId]);
  });

  it('should not forget when the leave failed', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, keys } = rig({
      'DELETE /v1/shared/me/keys/self': () => {
        throw new MemberUnreachableError(1);
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    should((await controller.leave(sub)).kind).equal('failed');
    should(keys.forgotten).be.empty();
  });

  it('should rename, list and forget on the person’s own tap, and close every open client', async () => {
    const sub = await testSubscription(publisher.daemonId);
    const { controller, keys, clients } = rig({
      'GET /v1/shared/me': () => {
        throw new MemberUnreachableError(1);
      },
    });
    keys.subscriptions.set(sub.daemonId, sub);
    await controller.browse(sub);
    should(await controller.rename(sub.daemonId, 'Work')).be.true();
    should((await controller.list())[0]?.ownLabel).equal('Work');
    controller.closeAll();
    await Promise.resolve();
    should(clients[0]?.closed).equal(1);
    await controller.forget(sub.daemonId);
    should(keys.forgotten).deepEqual([publisher.daemonId]);
    should(await controller.list()).be.empty();
  });
});

describe('saved copies through the member lifecycle', () => {
  const savedRig = async () => {
    const file = await signedFile(publisher, [item]);
    const db = new MemorySavedCopyDatabase();
    let clock = NOW;
    const savedCopies = new SavedCopies(db, crypto, () => clock);
    let failure: unknown;
    let grant = true;
    let manifest = file.signedManifest;
    const answer = <T>(value: T): T => {
      if (failure !== undefined) throw failure;
      return value;
    };
    const scene = rig(
      {
        'GET /v1/shared/me': () =>
          answer({ ...me(item.registryId), registries: grant ? me(item.registryId).registries : [] }),
        [`GET /v1/shared/registries/${item.registryId}/manifest`]: () => answer(manifest),
        [`GET /v1/shared/registries/${item.registryId}/items/${item.itemId}/1`]: () => answer(item),
        'DELETE /v1/shared/me/keys/self': () => answer({ keyId: 'mk_AAAAAAAAAAAAAAAAAAAAAA' }),
      },
      { savedCopies, now: () => clock },
    );
    const sub = await testSubscription(publisher.daemonId);
    await scene.keys.save(sub);
    const browse = async () => {
      const attempt = await scene.controller.browse(sub);
      if (attempt.kind !== 'ok' || attempt.value.registries[0] === undefined) throw new Error('no registry');
      return attempt.value.registries[0];
    };
    return {
      ...scene,
      sub,
      db,
      savedCopies,
      file,
      browse,
      tick: (next: Date) => {
        clock = next;
      },
      fail: (error: unknown) => {
        failure = error;
      },
      deny: () => {
        grant = false;
      },
      allow: () => {
        grant = true;
      },
      manifest: (signed: typeof manifest) => {
        manifest = signed;
      },
    };
  };

  it('reads live, saves only opened items, then opens a verified signed file while the publisher is off', async () => {
    const scene = await savedRig();
    const view = await scene.browse();
    expect(scene.db.bodies.size).toBe(0);
    const entry = scene.file.signedManifest.manifest.items[0]!;
    expect((await scene.controller.openItem(scene.sub, view, entry)).kind).toBe('ok');
    expect(scene.db.bodies.size).toBe(1);
    scene.fail(new MemberUnreachableError(1));
    const offline = await scene.browse();
    expect(offline.offline).toBe(true);
    expect(offline.saved?.checkedAt).toBe(NOW.toISOString());
    const opened = await scene.controller.openItem(scene.sub, offline, entry);
    if (opened.kind !== 'ok') throw new Error('no saved item');
    expect((await verifySharedRegistryFile(crypto, opened.value.opened.file)).ok).toBe(true);
    const request = previewRequest(
      opened.value.opened,
      item.itemId,
      { scope: 'project', projectRoot: '/fake-project', harness: 'claude' },
      false,
    );
    expect(request?.signedManifest).toEqual(scene.file.signedManifest);
    expect(request?.item).toEqual(item);
    scene.controller.closeItem(publisher.daemonId, item.registryId, item.itemId);
    await scene.controller.removeSavedCopy(publisher.daemonId, item.registryId);
    expect(scene.db.bodies.size).toBe(0);
  });

  it('savedBrowse shows only this phone’s allowed copies, with their age, and asks the publisher nothing', async () => {
    const scene = await savedRig();
    expect(await scene.controller.savedBrowse(scene.sub)).toBeUndefined();
    await scene.browse();
    scene.fail(new MemberUnreachableError(1));
    const shown = await scene.controller.savedBrowse(scene.sub);
    if (shown?.kind !== 'ok') throw new Error('no saved list');
    expect(shown.value.registries[0]).toMatchObject({ offline: true, saved: { checkedAt: NOW.toISOString() } });
    expect(shown.value.me).toBeUndefined();
  });

  it('savedBrowse never shows a copy of a registry that was left, no longer granted, or whose key is gone', async () => {
    const left = await savedRig();
    await left.browse();
    await left.controller.leave(left.sub);
    expect(await left.controller.savedBrowse(left.sub)).toEqual({ kind: 'refused' });
    const denied = await savedRig();
    await denied.browse();
    denied.deny();
    await denied.controller.browse(denied.sub);
    expect(await denied.controller.savedBrowse(denied.sub)).toBeUndefined();
    const forgotten = await savedRig();
    await forgotten.browse();
    await forgotten.keys.forget(publisher.daemonId);
    expect(await forgotten.controller.savedBrowse(forgotten.sub)).toEqual({ kind: 'refused' });
  });

  it('savedBrowse says so when this browser cannot read its saved copies, and is silent without a place to keep them', async () => {
    const broken = await savedRig();
    broken.db.fail = true;
    expect(await broken.controller.savedBrowse(broken.sub)).toMatchObject({
      kind: 'failed',
      problem: { kind: 'unreachable' },
    });
    const bare = rig({}, {});
    expect(await bare.controller.savedBrowse(await testSubscription(publisher.daemonId))).toBeUndefined();
  });

  it('a carrier 401 cannot delete a private copy; verified publisher refusal deletes it and retains the member key evidence', async () => {
    const scene = await savedRig();
    await scene.browse();
    scene.fail(new DaemonCallError(401, 'unauthorized', 'carrier refused', undefined, true));
    expect((await scene.controller.browse(scene.sub)).kind).toBe('ok');
    expect((await scene.savedCopies.list(publisher.daemonId)).value.length).toBe(1);
    scene.fail(new MemberRefusedError(true));
    expect(await scene.controller.browse(scene.sub)).toEqual({ kind: 'refused' });
    expect((await scene.savedCopies.list(publisher.daemonId)).value.length).toBe(0);
    expect((await scene.keys.load(publisher.daemonId))?.status).toBe('refused');
  });

  it('a reachable locked member never falls back, and a successful grant list removes registries no longer granted', async () => {
    const scene = await savedRig();
    await scene.browse();
    scene.fail(http('member_locked', 403));
    expect(await scene.controller.browse(scene.sub)).toMatchObject({ kind: 'failed', problem: { kind: 'locked' } });
    expect((await scene.savedCopies.list(publisher.daemonId)).value.length).toBe(1);
    scene.fail(undefined);
    scene.deny();
    expect(await scene.controller.browse(scene.sub)).toMatchObject({ kind: 'ok', value: { registries: [] } });
    expect((await scene.savedCopies.list(publisher.daemonId)).value).toEqual([]);
  });

  it('never presents an older live list as current and removal clears its watermark', async () => {
    const scene = await savedRig();
    const next = await signRegistryManifest(crypto, publisher, { ...scene.file.signedManifest.manifest, revision: 2 });
    if (!next.ok) throw new Error(next.reason);
    scene.manifest(next.value);
    await scene.browse();
    scene.manifest(scene.file.signedManifest);
    expect(await scene.browse()).toMatchObject({ problem: olderCopySentence('Studio') });
    await scene.controller.removeSavedCopy(publisher.daemonId, item.registryId);
    expect((await scene.browse()).manifest?.revision).toBe(1);
  });

  it('lost membership and user leave/forget remove copies without removing installed items', async () => {
    const missing = await savedRig();
    const view = await missing.browse();
    await missing.keys.forget(publisher.daemonId);
    expect(
      await missing.controller.openItem(missing.sub, view, missing.file.signedManifest.manifest.items[0]!),
    ).toEqual({ kind: 'refused' });
    expect((await missing.savedCopies.list(publisher.daemonId)).value).toEqual([]);
    const leave = await savedRig();
    await leave.browse();
    expect((await leave.controller.leave(leave.sub)).kind).toBe('ok');
    expect((await leave.savedCopies.list(publisher.daemonId)).value).toEqual([]);
    const forget = await savedRig();
    await forget.browse();
    await forget.controller.forget(publisher.daemonId);
    expect((await forget.savedCopies.list(publisher.daemonId)).value).toEqual([]);
  });

  it('unavailable storage preserves live browsing and puts a sentence on the item', async () => {
    const scene = await savedRig();
    scene.db.fail = true;
    const view = await scene.browse();
    expect(view.manifest).toBeDefined();
    expect(view.notice).toContain('could not keep');
    const opened = await scene.controller.openItem(scene.sub, view, scene.file.signedManifest.manifest.items[0]!);
    expect(opened).toMatchObject({ kind: 'ok', value: { notice: expect.stringContaining('could not keep') } });
  });

  it('older versions are a declared gap and offline name the publisher they need', async () => {
    const scene = await savedRig();
    await scene.browse();
    scene.fail(new MemberUnreachableError(1));
    const offline = await scene.browse();
    const entry = scene.file.signedManifest.manifest.items[0];
    if (entry === undefined) throw new Error('no entry');
    const needs = {
      kind: 'failed',
      problem: { kind: 'unreachable', sentence: 'Needs Studio. Older versions are not saved on this browser.' },
    } as const;
    expect(await scene.controller.versions(scene.sub, offline, entry.itemId)).toEqual(needs);
    expect(await scene.controller.openVersion(scene.sub, offline, entry, 2)).toEqual(needs);
  });

  it('a plain 4403 refusal hides the copy, preserves it through list and blocked reads, and a good answer restores it', async () => {
    const scene = await savedRig();
    const view = await scene.browse();
    const entry = scene.file.signedManifest.manifest.items[0];
    if (entry === undefined) throw new Error('no entry');
    await scene.controller.openItem(scene.sub, view, entry);
    scene.fail(new MemberRefusedError());
    expect(await scene.controller.browse(scene.sub)).toEqual({ kind: 'refused' });
    await scene.controller.list();
    expect((await scene.savedCopies.list(publisher.daemonId)).value.length).toBe(1);
    expect(await scene.controller.openItem(scene.sub, view, entry)).toEqual({ kind: 'refused' });
    expect(scene.db.bodies.size).toBe(1);
    scene.fail(undefined);
    expect((await scene.controller.tryAgain(scene.sub)).kind).toBe('ok');
    expect((await scene.browse()).saved?.itemIds).toEqual([entry.itemId]);
  });

  it('seven days of refusal deletes copies on the next read without resetting the first refusal date', async () => {
    const scene = await savedRig();
    await scene.browse();
    scene.fail(new MemberRefusedError());
    await scene.controller.browse(scene.sub);
    scene.tick(new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000 - 1));
    await scene.controller.tryAgain(scene.sub);
    expect((await scene.keys.load(publisher.daemonId))?.refusedAt).toBe(NOW.toISOString());
    await scene.controller.list();
    expect((await scene.savedCopies.list(publisher.daemonId)).value.length).toBe(1);
    scene.tick(new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000));
    await scene.controller.list();
    expect((await scene.savedCopies.list(publisher.daemonId)).value).toEqual([]);
    expect((await scene.keys.load(publisher.daemonId))?.status).toBe('refused');
  });

  it('remembers a removed grant before trying a refused cache write, including across a new controller', async () => {
    const scene = await savedRig();
    const view = await scene.browse();
    const entry = scene.file.signedManifest.manifest.items[0];
    if (entry === undefined) throw new Error('no entry');
    await scene.controller.openItem(scene.sub, view, entry);
    scene.db.fail = true;
    scene.deny();
    expect((await scene.controller.browse(scene.sub)).kind).toBe('ok');
    expect((await scene.keys.load(publisher.daemonId))?.removedRegistryIds).toEqual([item.registryId]);
    scene.db.fail = false;
    const next = rig(
      {},
      {
        keys: scene.keys,
        savedCopies: scene.savedCopies,
        openClient: async () => {
          throw new MemberUnreachableError(1);
        },
      },
    );
    expect((await next.controller.browse(scene.sub)).kind).toBe('failed');
    expect((await next.controller.openItem(scene.sub, { ...view, offline: true }, entry)).kind).toBe('failed');
    scene.allow();
    await scene.browse();
    expect((await scene.keys.load(publisher.daemonId))?.removedRegistryIds).toEqual([]);
  });

  it('a replacement member must receive verified grants before an older saved list can be used', async () => {
    const scene = await savedRig();
    await scene.browse();
    scene.db.fail = true;
    await scene.savedCopies.remove(publisher.daemonId);
    const replacement = await testSubscription(publisher.daemonId, { keyId: `mk_${'z'.repeat(22)}` });
    await scene.keys.save(replacement);
    scene.db.fail = false;
    const next = rig(
      {},
      {
        keys: scene.keys,
        savedCopies: scene.savedCopies,
        openClient: async () => {
          throw new MemberUnreachableError(1);
        },
      },
    );
    expect((await next.controller.browse(replacement)).kind).toBe('failed');
  });
});
