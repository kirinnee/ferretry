import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { commandOverrules } from '../../daemon/adapters/command-overrules.ts';
import type { CommandOverrules } from '../../daemon/lib/command-overrules.ts';
import { commandOverruleRoutes } from '../../daemon/adapters/command-overrule-routes.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { fakeKernel } from '../support/kernel.ts';
import manifest from '../../manifest.ts';
import { SecretRedactor } from '../../../../core/vault/daemon/lib/secrets/redaction.ts';

/** The production scrub: the vault's own redactor over one saved secret, not a stub. */
const SECRET = 's3cr3t-token-value-0123456789';
const redactor = new SecretRedactor({ values: async () => new Map([['TOKEN', SECRET]]) });

/** A prompt observed now: its launch count is read with it, as the prompt handler does. */
const remember = (service: CommandOverrules, ferret: string, launch: string, text: string, masked = false) =>
  service.remember(ferret, launch, text, masked, service.generation(ferret));

function fixture() {
  const f = fakeKernel();
  const kernel = {
    ...f.kernel,
    redaction: {
      ...f.kernel.redaction,
      read: async (work: (scope: never) => Promise<unknown>) => await redactor.scoped(work as never),
    },
  } as typeof f.kernel;
  const sent: unknown[] = [];
  /** The Mailbox's own records of the sends, by send id: only the fate matters here. */
  const conversation: Pick<ConversationApi, 'send' | 'sendRecord'> = {
    send: async (ferret, caller, request) => {
      sent.push({ ferret, caller, request });
      return { ok: true, value: { ferret, disposition: 'queued' } };
    },
    sendRecord: async (_ferret, sendId) => mailboxRecord(sendId),
  };
  const ferrets = { handle: async () => 'launch-1' as RunnerHandle };
  const service = commandOverrules(kernel, () => performance.now(), ferrets, conversation);
  return {
    ...f,
    kernel,
    service,
    ferrets,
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
  expect(JSON.parse(response.body)).toEqual({ refusal: id, state: 'allowed', told: true });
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
  expect(body).toMatchObject({ state: 'allowed', told: false, message: expect.stringContaining('could not be told') });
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

/** A record of the Mailbox's own contract (`sendRecord`), by default this send's own, accepted. */
type MailboxRecord = NonNullable<Awaited<ReturnType<ConversationApi['sendRecord']>>>;
const mailboxRecord = (sendId: string, over: Partial<MailboxRecord> = {}): MailboxRecord => ({
  v: 1,
  sendId,
  acceptedAt: '2026-12-20T00:00:00.000Z' as unknown as MailboxRecord['acceptedAt'],
  acceptedTurn: 1,
  path: 'channel',
  message: 'note',
  attachmentIds: [],
  fate: 'accepted',
  ...over,
});

test("only this send's own accepted, undeleted record is told; anything else is told:false and the allowance still runs", async () => {
  const cases: readonly [string, (sendId: string) => MailboxRecord | undefined, boolean][] = [
    ['accepted', sendId => mailboxRecord(sendId), true],
    ['queued', sendId => mailboxRecord(sendId, { fate: 'queued' }), true],
    ['delivered', sendId => mailboxRecord(sendId, { fate: 'delivered' }), true],
    ['withdrawn', sendId => mailboxRecord(sendId, { withdrawn: true }), false],
    ['timed out', sendId => mailboxRecord(sendId, { fate: 'timed_out' }), false],
    ['unaccounted', sendId => mailboxRecord(sendId, { fate: 'unaccounted' }), false],
    ['cancelled', sendId => mailboxRecord(sendId, { fate: 'cancelled' }), false],
    [
      "a combined delivery's row under another id",
      () => mailboxRecord('combined-send-1', { fate: 'delivered' }),
      false,
    ],
    ['no record at all', () => undefined, false],
  ];
  for (const [label, record, told] of cases) {
    const f = fixture();
    const id = (await remember(f.service, 'ferret-1', 'launch-1', 'git push origin'))!;
    f.conversation.sendRecord = async (_ferret, sendId) => record(sendId);
    const answer = await f.service.allow(id);
    expect([label, answer.told]).toEqual([label, told]);
    expect(await f.service.matching('ferret-1', 'launch-1', 'git push origin')).toBe(id);
  }
});
