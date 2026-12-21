import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { commandOverrules } from '../../daemon/adapters/command-overrules.ts';
import type { CommandOverrules } from '../../daemon/lib/command-overrules.ts';
import { sendRecordFor } from '../../../../core/mailbox/contract/index.ts';
import { commandOverruleRoutes } from '../../daemon/adapters/command-overrule-routes.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { fakeKernel } from '../support/kernel.ts';
import manifest from '../../manifest.ts';
import { secretMask, type SecretName } from '@ferretry/core-vault/contract';

/**
 * A scrub over one saved secret that writes the Vault CONTRACT's own mask (`secretMask`), the one the production scrub writes: another
 * package is reached through its contract, never its daemon code.
 */
const SECRET = 's3cr3t-token-value-0123456789';
const mask = secretMask('TOKEN' as SecretName);
const scrub = {
  text: (text: string) => text.replaceAll(SECRET, mask),
  textAsync: async (text: string) => text.replaceAll(SECRET, mask),
};

/** A prompt observed now: its launch count is read with it, as the prompt handler does. */
const remember = (service: CommandOverrules, ferret: string, launch: string, text: string, masked = false) =>
  service.remember(ferret, launch, text, masked, service.generation(ferret));

function fixture() {
  const f = fakeKernel();
  const kernel = {
    ...f.kernel,
    redaction: {
      ...f.kernel.redaction,
      read: async (work: (scope: never) => Promise<unknown>) => await work(scrub as never),
    },
  } as typeof f.kernel;
  const sent: unknown[] = [];
  /** The Mailbox's own records of the sends, by send id: only the fate matters here. */
  const conversation: Pick<ConversationApi, 'send' | 'sendRecord'> = {
    send: async (ferret, caller, request) => {
      sent.push({ ferret, caller, request });
      return { ok: true, value: { ferret, disposition: 'queued' } };
    },
    sendRecord: async (_ferret, sendId) => sendRecordFor([row(sendId)], [], sendId),
  };
  let handle: RunnerHandle | undefined = 'launch-1' as RunnerHandle;
  const ferrets = { handle: async () => handle };
  const service = commandOverrules(kernel, () => performance.now(), ferrets, conversation);
  return {
    ...f,
    kernel,
    service,
    ferrets,
    setHandle: (value: RunnerHandle | undefined) => {
      handle = value;
    },
    conversation,
    sent,
    members: new StateMachineMembers(kernel.state, 'warden:command-overrules'),
  };
}

test('receipts survive a daemon reload but are never allowable after it; exact digests match and the ordinary mailbox receives one stable send id', async () => {
  const f = fixture();
  const hidden = (await remember(f.service, 'ferret-1', 'launch-1', `git push ${SECRET}`))!;
  expect(JSON.stringify(await f.members.read())).not.toContain(SECRET);
  await expect(f.service.allow(hidden)).rejects.toThrow('gone');
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  expect(id).toMatch(/^[a-f0-9-]{36}$/u);
  const raw = await f.members.read();
  expect(JSON.parse(raw[id]![0]!).digest).toMatch(/^[a-f0-9]{64}$/u);
  const restarted = commandOverrules(f.kernel, () => performance.now(), f.ferrets, f.conversation);
  expect((await restarted.list()).map(row => [row.command, row.state])).toEqual([
    ['git push [redacted:TOKEN]', 'masked'],
    ['git push origin', 'expired'],
  ]);
  await expect(restarted.allow(id)).rejects.toThrow('gone');
  await f.service.allow(id);
  expect(f.sent).toEqual([
    {
      ferret: 'ferret-1',
      caller: { kind: 'warden' },
      request: {
        message: expect.stringContaining('git push origin'),
        sendId: `warden-overrule-${id}`,
        label: 'action',
      },
    },
  ]);
  expect(await restarted.matching('ferret-1', 'launch-1', 'git push origin')).toBeUndefined();
  expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  expect(await f.service.matching('ferret-1', 'launch-1', 'git  push origin')).toBeUndefined();
  expect(await f.service.take(id, 'ferret-1', 'launch-1', 'git push origin')).toBe(true);
  expect(
    await commandOverrules(f.kernel, () => performance.now(), f.ferrets, f.conversation).matching(
      'ferret-1',
      'launch-1',
      'git push origin',
    ),
  ).toBeUndefined();
});

for (const value of [['one', 'two'], ['invalid JSON'], ['{}']]) {
  test(`a malformed saved refusal is never reconstructed as a permission (${value.length})`, async () => {
    const f = fixture();
    await f.members.write({ invalid: value });
    await expect(f.service.list()).rejects.toThrow('could not be read');
  });
}

test('a refused ordinary mailbox note leaves the single saved permission running, and there is no resend', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  f.conversation.send = async () => ({ ok: false, error: { code: 'held', message: 'held' } });
  expect(await f.service.allow(id)).toMatchObject({ told: false });
  expect((await f.service.list())[0]).toMatchObject({ state: 'allowed' });
  await expect(f.service.allow(id)).rejects.toThrow('gone');
  expect(f.sent).toEqual([]);
});

const call = (credential: CallContext['credential'], body: unknown = {}, actor = 'admin-ui'): CallContext => ({
  credential,
  actor: actor as CallContext['actor'],
  params: new Map(),
  request: { text: async () => JSON.stringify(body) } as CallContext['request'],
});
const owner = { kind: 'authenticated', tokenClass: 'admin' } as const;

test('the owner route accepts only the immutable refusal id and reads no command or launch from its request', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  const routes = commandOverruleRoutes(f.service);
  const post = routes['POST /v1/warden/command-overrule']!;
  for (const injected of [
    { refusal: id, command: 'ls' },
    { refusal: id, ferret: 'other' },
    { refusal: id, launch: 'other' },
    { refusal: 'not-an-id' },
  ])
    await expect(post(call(owner, injected))).rejects.toMatchObject({ status: 400 });
  expect(f.sent).toEqual([]);
  const response = await post(call(owner, { refusal: id }));
  expect(JSON.parse(response.body)).toEqual({ refusal: id, state: 'allowed', told: true, until: expect.any(Number) });
  const listed = await routes['GET /v1/warden/command-refusals']!(call(owner));
  expect(JSON.parse(listed.body)[0]).toMatchObject({ id, command: 'git push origin', state: 'allowed' });
  expect(listed.body).not.toContain('digest');
  expect(listed.body).not.toContain('launch');
  await expect(post(call(owner, { refusal: crypto.randomUUID() }))).rejects.toMatchObject({
    status: 409,
    code: 'overrule_refused',
  });
});

for (const [label, credential, actor] of [
  ['anonymous', undefined, 'owner'],
  ['ferret', { kind: 'authenticated', tokenClass: 'ferret', ferret: 'ferret-1' }, 'ferret:ferret-1'],
  ['lead', { kind: 'authenticated', tokenClass: 'ferret', ferret: 'lead-1' }, 'ferret:lead-1'],
  ['connector', { kind: 'authenticated', tokenClass: 'connector', grant: 'grant-1' }, 'owner'],
  ['warden', { kind: 'authenticated', tokenClass: 'warden' }, 'warden'],
  ['admin acting as a ferret', owner, 'session:ferret-1'],
  ['legacy admin connector', owner, 'connector:grant-1'],
] as const) {
  test(`${label} can neither read refusal commands nor allow one`, async () => {
    const f = fixture();
    const routes = commandOverruleRoutes(f.service);
    for (const route of Object.values(routes))
      await expect(
        route(call(credential as CallContext['credential'], { refusal: crypto.randomUUID() }, actor)),
      ).rejects.toMatchObject({ status: 403, code: 'owner_only' });
    expect(f.sent).toEqual([]);
  });
}

test('the write uses the house person-only warden.configure step-up and an ids-only audited request', () => {
  const post = manifest.actions.routes.find(
    route => route.method === 'POST' && route.path === '/v1/warden/command-overrule',
  );
  expect(post).toMatchObject({
    minimum: 'operator',
    caller: 'person',
    capability: { capability: 'warden', axis: 'configure' },
    audit: { record: 'warden.command-overruled' },
    noStore: true,
  });
});

test('the owner route tells the truth when the ferret could not be told, and keeps the grant', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  f.conversation.send = async () => ({ ok: false, error: { code: 'held', message: 'held' } });
  const post = commandOverruleRoutes(f.service)['POST /v1/warden/command-overrule']!;
  const body = JSON.parse((await post(call(owner, { refusal: id }))).body);
  expect(body).toMatchObject({ state: 'allowed', told: false, until: expect.any(Number) });
});

test('text the production scrub already marked, and an unscrubbed secret, are both hidden and never offered', async () => {
  const f = fixture();
  const marked = (await remember(f.service, 'ferret-1', 'launch-1', 'echo [redacted:TOKEN]'))!;
  const leaked = (await remember(f.service, 'ferret-1', 'launch-1', `echo ${SECRET}`))!;
  expect(JSON.stringify(await f.members.read())).not.toContain(SECRET);
  expect((await f.service.list()).map(row => [row.id, row.state])).toEqual([
    [marked, 'masked'],
    [leaked, 'masked'],
  ]);
  await expect(f.service.allow(marked)).rejects.toThrow('gone');
  await expect(f.service.allow(leaked)).rejects.toThrow('gone');
});

/**
 * What the REAL Mailbox view answers for a send id (`sendRecordFor` over its ledger rows and queued messages), by default this
 * send's own row, accepted: a member of a combined delivery is answered with the turn's row under the id asked about.
 */
type Ledger = Parameters<typeof sendRecordFor>[0][number];
const row = (sendId: string, over: Partial<Ledger> = {}): Ledger => ({
  sendId,
  acceptedAt: '2026-12-20T00:00:00.000Z',
  acceptedTurn: 1,
  path: 'channel',
  message: 'note',
  fate: 'accepted',
  ...over,
});

test('what the real Mailbox view answers decides told: accepted, queued and delivered, own or as a combined delivery member', async () => {
  const cases: readonly [string, (sendId: string) => ReturnType<typeof sendRecordFor>, boolean][] = [
    ['accepted', sendId => sendRecordFor([row(sendId)], [], sendId), true],
    ['queued', sendId => sendRecordFor([row(sendId, { fate: 'queued' })], [], sendId), true],
    ['delivered', sendId => sendRecordFor([row(sendId, { fate: 'delivered' })], [], sendId), true],
    [
      'a member of a combined delivery',
      sendId =>
        sendRecordFor([row('lead-send', { fate: 'delivered' })], [{ id: sendId, deliveredAs: 'lead-send' }], sendId),
      true,
    ],
    ['withdrawn', sendId => sendRecordFor([row(sendId, { fate: 'withdrawn' })], [], sendId), false],
    ['timed out', sendId => sendRecordFor([row(sendId, { fate: 'timed_out' })], [], sendId), false],
    ['unaccounted', sendId => sendRecordFor([row(sendId, { fate: 'unaccounted' })], [], sendId), false],
    ['cancelled', sendId => sendRecordFor([row(sendId, { fate: 'cancelled' })], [], sendId), false],
    [
      'a member whose lead row is gone',
      sendId => sendRecordFor([], [{ id: sendId, deliveredAs: 'lead-send' }], sendId),
      false,
    ],
    ['no record at all', sendId => sendRecordFor([], [], sendId), false],
  ];
  for (const [label, view, told] of cases) {
    const f = fixture();
    const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
    f.conversation.sendRecord = async (_ferret, sendId) => view(sendId);
    const answer = await f.service.allow(id);
    expect([label, answer.told]).toEqual([label, told]);
    expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  }
});

test('the owner route says the ferret was relaunched, never that the allowance still runs, when a launch took the grant meanwhile', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  f.conversation.sendRecord = async (_ferret, sendId) => {
    f.service.dropFerret('ferret-1');
    return sendRecordFor([row(sendId)], [], sendId);
  };
  const post = commandOverruleRoutes(f.service)['POST /v1/warden/command-overrule']!;
  await expect(post(call(owner, { refusal: id }))).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('relaunched'),
  });
});

test('the route says why it is not allowed once the Mailbox settled: stopped, expired or relaunched', async () => {
  const f = fixture();
  const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
  f.conversation.sendRecord = async (_ferret, sendId) => {
    f.setHandle(undefined);
    return sendRecordFor([row(sendId)], [], sendId);
  };
  const post = commandOverruleRoutes(f.service)['POST /v1/warden/command-overrule']!;
  await expect(post(call(owner, { refusal: id }))).rejects.toMatchObject({
    status: 409,
    message: 'Not allowed: the ferret stopped.',
  });
  const stub = (standing: 'expired') =>
    ({ allow: async () => ({ told: true, until: 1, standing }) }) as unknown as CommandOverrules;
  await expect(
    commandOverruleRoutes(stub('expired'))['POST /v1/warden/command-overrule']!(call(owner, { refusal: id })),
  ).rejects.toMatchObject({ status: 409, message: 'Not allowed: the allowance expired.' });
});
