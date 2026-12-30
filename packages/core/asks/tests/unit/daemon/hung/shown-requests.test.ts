/**
 * A REQUEST ON AN ITEM, over the real store: an item of a ferret shows a Request of its own by its number (`from-request`). The Request stays what it is, in
 * its own list and with its own answer; the item only counts it, takes no Got it while it waits, and goes back to its ferret when it is over.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type AskId, nameTheFerret, requestSaid } from '../../../../contract/v2/index.ts';
import { putInChat } from '../../../../daemon/lib/chats/statements.ts';
import { RequestsService } from '../../../../daemon/lib/requests/service.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
const now = (): Instant => '2026-12-28T20:00:00.000Z' as Instant;
let rig: AsksRig;
let topics: TopicsService;
let requests: RequestsService;
beforeEach(async () => {
  rig = await asksRig({ now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
    isLeadOf: async (lead, ferret) => rig.leads.get(ferret) === lead,
  });
  requests = new RequestsService({
    store: rig.store(),
    topics,
    asks: rig.service(),
    lineage: { isLeadOf: async (lead, ferret) => rig.leads.get(ferret) === lead },
    clock: { now },
    publish: { changed: () => undefined, answered: () => undefined },
  });
});
afterEach(async () => await rig.dispose());
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });

let nth = 0;
/** A command that stands at Ask me: `ferret` waits for the yes to it. */
const request = async (ferret = WREN, raiseKey?: string): Promise<AskId> => {
  nth += 1;
  return (await rig.service().raise(
    'git-accounts',
    {
      kind: 'choice',
      title: `Push the garden, number ${String(nth)}`,
      why: 'It goes to everybody.',
      about: { kind: 'ferret', ref: ferret },
      raisedBy: 'daemon',
      options: [{ label: 'Allow once' }, { label: 'No' }],
    } as never,
    { requestId: crypto.randomUUID(), raiseKey: raiseKey ?? `gh-ask:ab${String(nth)}:1` } as never,
  )) as AskId;
};
const answer = async (id: AskId, choice: string) =>
  await rig.service().answer('asks', id, { effect: 'choose', choice, version: 1 } as never, {
    requestId: crypto.randomUUID(),
    by: 'device:phone',
  });
const item = (requests: readonly string[], over: Record<string, unknown> = {}) => ({
  title: 'The garden can go out',
  type: 'got-it',
  overview: [{ label: 'You wanted', text: 'The garden for everybody' }],
  now: 'All of it is checked.\n\nAllow the push.',
  after: 'Then it is out.',
  tabs: requests.map((ref, at) => ({ id: `r${String(at)}`, 'from-request': ref })),
  ...over,
});
const write = async (requests: readonly string[], over: Record<string, unknown> = {}, by = WREN): Promise<AskId> =>
  (await topics.createItem('asks', { item: item(requests, over) } as never, meta(by), { near: false, topicsOff: true }))
    .id;
const read = async (id: AskId, inChat = false) => await topics.readAgenda(id, { existing: false, inChat });
const gotIt = async (id: AskId) =>
  await topics.answerAgenda(
    'asks',
    id,
    { etag: (await read(id))?.etag, reply: { type: 'got-it' } } as never,
    meta('device:phone'),
  );
const row = async (id: AskId) =>
  (await rig.service().find('agenda', { state: ['open', 'answered'] })).rows.find(each => each.id === id);
const inbox = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(each => each.id);
const refusal = async (work: Promise<unknown>) =>
  await work.then(
    () => undefined,
    (error: unknown) => error as { code?: string; message: string },
  );

describe('which Request an item may show', () => {
  test('its ferret writes "waiting" and the item holds the number of the one that waits', async () => {
    const asked = await request();
    const host = await write(['waiting']);
    expect((await read(host))?.requests).toEqual([{ id: asked, state: 'open' }]);
    expect((await read(host))?.agenda.context).toContain(`See ^${asked}`);
  });
  test('none waits, or several: one sentence that says what to write', async () => {
    expect((await refusal(write(['waiting'])))?.message).toContain('no Request of yours waits');
    const [first, second] = [await request(), await request()];
    const said = (await refusal(write(['waiting'])))?.message;
    expect([said?.includes(first), said?.includes(second)]).toEqual([true, true]);
  });
  test("its own and its helper's; another ferret's, a plain item and a number nobody has are refused with one and the same sentence", async () => {
    rig.leads.set('f-helper', WREN);
    const [own, helpers, others] = [await request(), await request('f-helper'), await request('f-finch')];
    const plain = await write([], { tabs: 'not-needed' });
    expect(await refusal(write([own, helpers]))).toBeUndefined();
    const said = async (ref: string) => (await refusal(write([ref], { title: `Try ${ref}` })))?.message;
    expect((await said(others))?.replace(others, 'X')).toBe((await said('A999'))?.replace('A999', 'X') as string);
    expect(await said(plain)).toContain('no Request of yours');
    expect((await refusal(write([await request('f-lone'), 'waiting'], {}, 'f-lone')))?.message).toContain('one tab');
  });
});

/** The ways the program names the ferret of a Request: each stands in that ferret's chat, so each may stand on its item. */
const WAYS: Readonly<Record<string, (ferret: string) => Promise<AskId>>> = {
  'about the ferret (a command, a merge)': async ferret => await request(ferret),
  'only in the list of who waits (a setting it asked for, a change of its own that is held)': async ferret => {
    nth += 1;
    const key = `ferret-ask:${String(nth)}`;
    const raised = await requests.raise(
      'kernel',
      {
        title: `Allow a setting, number ${String(nth)}?`,
        premise: 'A ferret asks for it.',
        round: {
          action: {
            type: 'choice',
            options: [
              { id: 'allow', label: 'Allow' },
              { id: 'refuse', label: 'Refuse' },
            ],
            recommended: 'refuse',
            why: 'Allow it only if you want it.',
          },
          after: 'Nothing else changes.',
        },
        request: {
          place: 'request',
          kind: 'loosened-limit',
          default: 'wait-for-reset',
          problemKey: key,
          yes: ['allow'],
        },
        raiseKey: key,
        waiting: ferret,
      } as never,
      { requestId: crypto.randomUUID() },
    );
    return raised.id as AskId;
  },
  'about a task that this ferret leads, in its chat': async ferret => {
    nth += 1;
    const asked = await rig.service().raise(
      'git-accounts',
      {
        kind: 'reply',
        title: `Something of a task, number ${String(nth)}`,
        why: 'It is about the task.',
        about: { kind: 'task', ref: `F${String(nth)}` },
        raisedBy: 'daemon',
      } as never,
      { requestId: crypto.randomUUID(), raiseKey: `gh-ask:ab${String(nth)}:1` } as never,
    );
    await rig.store().commit({
      request: { caller: 'asks', requestId: crypto.randomUUID(), digest: 'chat', result: '{}' },
      statements: [...putInChat(Number(asked.slice(1)), ferret)],
      changes: [],
    });
    return asked as AskId;
  },
};

describe('whose a Request is: one rule for the chat, for the item and for "waiting"', () => {
  for (const [way, raise] of Object.entries(WAYS))
    test(`named ${way}`, async () => {
      rig.leads.set('f-helper', WREN);
      const asked = await raise(WREN);
      const host = await write(['waiting']);
      expect((await read(host))?.requests).toEqual([{ id: asked, state: 'open' }]);
      const helpers = await raise('f-helper');
      const inChat = async (ferret: string) => (await requests.ferretRequests(ferret)).requests.map(each => each.id);
      expect([await inChat(WREN), await inChat('f-helper'), await inChat('f-finch')]).toEqual([[asked], [helpers], []]);
      expect(await refusal(write([asked], { title: 'By its number' }))).toBeUndefined();
      expect(await refusal(write([helpers], { title: 'The one of my helper' }))).toBeUndefined();
      for (const [ferret, ref] of [
        ['f-finch', asked],
        ['f-finch', 'waiting'],
        ['f-helper', asked],
      ] as const)
        expect((await refusal(write([ref], { title: `${ferret} tries ${ref}` }, ferret)))?.message).toContain(
          'no Request of yours',
        );
    });
});

describe('while it waits', () => {
  test('it stays a row of its own; the item counts it, takes no Got it, and is not answered in a chat outside the app', async () => {
    const asked = await request();
    const host = await write([asked]);
    expect(await inbox()).toEqual(expect.arrayContaining([asked, host]));
    expect((await row(host))?.acts).toBe(1);
    expect(await refusal(gotIt(host))).toMatchObject({ code: 'acts_wait' });
    const outside = await read(host, true);
    expect([outside?.answeredInChat, outside?.requests]).toEqual([false, undefined]);
  });
  test('a word to the item puts no Request to rest, and the item that closes leaves it as it was', async () => {
    const asked = await request();
    const host = await write([asked]);
    await topics.answerAgenda(
      'asks',
      host,
      { etag: (await read(host))?.etag, reply: { type: 'words', text: 'Why now?' } } as never,
      meta('device:phone'),
    );
    expect(await inbox()).toContain(asked);
    expect((await read(host))?.requests).toEqual([{ id: asked, state: 'open' }]);
  });
});

describe('when it is over', () => {
  test('answered in its own window: the item says how and counts nothing, and stays with him until he read it: its Got it is free again', async () => {
    const asked = await request();
    const host = await write([asked]);
    await answer(asked, 'Allow once');
    expect((await read(host))?.requests).toMatchObject([{ id: asked, state: 'ended', ended: { said: 'yes' } }]);
    expect(await row(host)).toMatchObject({ waiting: 'owner' });
    expect((await row(host))?.acts).toBeUndefined();
    expect(await refusal(gotIt(host))).toBeUndefined();
    expect(await inbox()).not.toContain(host);
  });
  test('it ran out, or was taken back: nobody read the item, so it still waits for him', async () => {
    for (const [reason, said] of [
      ['expired', 'late'],
      ['withdrawn', 'other'],
      ['superseded', 'other'],
    ] as const) {
      const asked = await request();
      const host = await write([asked], { title: `The garden, ${reason}` });
      await rig
        .service()
        .close('git-accounts', asked, { reason } as never, { requestId: crypto.randomUUID() } as never);
      expect((await read(host))?.requests).toMatchObject([{ state: 'ended', ended: { said } }]);
      expect(await inbox()).toContain(host);
      expect((await row(host))?.acts).toBeUndefined();
    }
  });
  test('one of two: the item still waits for him; a rewrite may go on showing the one that is over', async () => {
    const [first, second] = [await request(), await request()];
    const host = await write([first, second]);
    await answer(first, 'No');
    expect((await read(host))?.requests).toMatchObject([
      { id: first, state: 'ended', ended: { said: 'no' } },
      { id: second, state: 'open' },
    ]);
    expect(await row(host)).toMatchObject({ waiting: 'owner', acts: 1 });
    await topics.replaceItem(
      'asks',
      host,
      { etag: (await read(host))?.etag, item: item([first, second], { now: 'One is left.\n\nAllow it.' }) } as never,
      meta(WREN),
    );
    expect((await row(host))?.acts).toBe(1);
  });
  test('how it ended comes from the record alone', () => {
    const of = (answer: object | undefined, more: object = {}) =>
      requestSaid({ raiser: 'git-accounts', raiseKey: 'gh-ask:ab:1', answer, ...more });
    expect(of({ effect: 'choose', choice: 'Allow once' })).toBe('yes');
    expect(of({ effect: 'choose', choice: 'No' })).toBe('no');
    expect(of(undefined, { closeReason: 'approved' })).toBe('yes');
    // A value given to the Vault allows nothing: it is an answer, with nothing of the value in it. Any other yes of the Vault is one.
    const vault = { raiser: 'vault', raiseKey: 'vault.input:ab' };
    expect(of(undefined, { ...vault, closeReason: 'approved' })).toBe('answered');
    expect(of(undefined, { ...vault, closeReason: 'withdrawn' })).toBe('other');
    expect(of(undefined, { ...vault, closeReason: 'expired' })).toBe('late');
    expect(of(undefined, { raiser: 'vault', raiseKey: 'vault.view:ab', closeReason: 'approved' })).toBe('yes');
    expect(of(undefined, { closeReason: 'expired' })).toBe('late');
    expect(of(undefined, { closeReason: 'superseded' })).toBe('other');
    expect(of({ effect: 'reject', text: 'expired: deny was used' })).toBe('late');
    expect(of({ effect: 'choose', choice: 'allow' }, { raiser: 'kernel', yes: ['allow'] })).toBe('yes');
    // A choice nobody named as the yes is never "Allowed".
    for (const choice of ['stop', 'cancel', 'No, and tell it why', 'whatever'])
      for (const more of [{ raiser: 'kernel' }, { raiser: 'kernel', yes: ['allow'] }])
        expect(of({ effect: 'choose', choice }, more)).toBe('answered');
    expect(of({ effect: 'choose', choice: 'keep' }, { raiser: 'kernel', yes: ['allow'] })).toBe('no');
    expect(of({ effect: 'needs-info', text: 'why?' })).toBe('other');
  });

  test('a stored title that names no ferret takes the name the page knows, and nothing else changes', () => {
    expect(nameTheFerret('A ferret needs a password', 'Khyree')).toBe('Khyree needs a password');
    expect(nameTheFerret('A ferret signs in', 'Khyree')).toBe('Khyree signs in');
    expect(nameTheFerret('A ferret wants to paste a sealed value', ' Tal ')).toBe('Tal wants to paste a sealed value');
    // Without a name the words stay as the locked phone reads them; a title that is not of that shape is left alone.
    expect(nameTheFerret('A ferret needs a password', undefined)).toBe('A ferret needs a password');
    expect(nameTheFerret('A ferret needs a password', '  ')).toBe('A ferret needs a password');
    expect(nameTheFerret('Tal needs a password', 'Khyree')).toBe('Tal needs a password');
    expect(nameTheFerret('Is a ferret needs a thing', 'Khyree')).toBe('Is a ferret needs a thing');
    expect(nameTheFerret('A ferret farm needs a password', 'Khyree')).toBe('A ferret farm needs a password');
    // A name is text, never a pattern: a dollar sign and an ampersand come out as typed.
    expect(nameTheFerret('A ferret needs a password', 'Pa$&$1')).toBe('Pa$&$1 needs a password');
  });
});
