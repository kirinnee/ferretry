/** What is written from a ferret's terminal is that ferret's, with its rules; an answer there stays the owner's (docs/agenda.md). */
import { afterEach, describe, expect, test } from 'bun:test';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { type CallContext, NoEffectError, queryValue } from '@ferretry/kernel/contract';
import type { AgendaFerretsContext } from '../../../contract/index.ts';
import type { AgendaRead, TopicRead } from '../../../contract/v2/index.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const ME = 'f-me';
const HELPER = 'f-helper';
const ITEM = itemFile({
  type: 'got-it',
  title: 'The garden gate is mended',
  where: 'It shuts again.',
  need: 'Press Got it.',
  tabs: 'not-needed',
  after: 'Nothing more.',
});
/** A notice as `fy notify` sends it. */
const RAIN = { action: 'add', subject: 'It rains', why: 'It rains', howToResolve: 'Press Got it.', notice: true };
const NOTE = 'POST /v1/ferrets/:ferretId/agenda';

/** Whose hand each terminal is in: a name of none of these is known to nobody. */
const HANDS: Readonly<Record<string, string | undefined>> = { shed: ME, porch: undefined, loft: HELPER };
const ferrets: AgendaFerretsContext = {
  has: async () => true,
  leadOf: async id => (id === HELPER ? ME : undefined),
  addressOf: async id => id,
  get: async () => undefined,
  all: async () => [ME, HELPER],
  typedIn: async (call: CallContext) => {
    const terminal = queryValue(call.request, 'terminal');
    if (terminal === undefined) return undefined;
    if (!Object.hasOwn(HANDS, terminal)) throw new NoEffectError(409, 'nobody knows it', 'terminal_unknown');
    return HANDS[terminal];
  },
};

let half: Awaited<ReturnType<typeof asksHalf>> | undefined;
afterEach(async () => {
  await half?.close();
  half = undefined;
});
const world = async () => {
  const made = await asksHalf({ 'agenda.context:ferrets': ferrets });
  half = made;
  /** A call with this computer's own token, typed in that terminal. */
  const typed = async (terminal: string | undefined, route: string, params: Record<string, string>, body?: unknown) =>
    await made.call(
      route,
      params,
      body,
      ownerStanding('cli'),
      undefined,
      terminal === undefined ? {} : { terminal },
    );
  const item = async (id: string) => (await made.call('GET /v1/agendas/:id', { id })).json<AgendaRead>();
  const added = async (terminal: string | undefined): Promise<string> => {
    const answer = await typed(terminal, 'POST /v1/agendas', {}, { item: ITEM });
    expect(answer.status, answer.body).toBe(200);
    return answer.json<{ id: string }>().id;
  };
  return { typed, item, added };
};

describe('a call typed in a terminal', () => {
  test('an item and a topic are the ferret’s in whose terminal they were written, and a person’s from a person’s', async () => {
    const { typed, item, added } = await world();
    const topic = { title: 'Garden', premise: 'A garden.', context: '', tabs: [] };
    const made = await typed('shed', 'POST /v1/topics', {}, { topic });
    expect(made.status, made.body).toBe(200);
    const { id } = made.json<{ id: string }>();
    expect((await half?.call('GET /v1/topics/:id', { id }))?.json<TopicRead>().lead).toBe(ME);
    expect((await item(await added('shed'))).lead).toBe(ME);
    expect((await item(await added('porch'))).lead).toBeUndefined();
    expect((await item(await added(undefined))).lead).toBeUndefined();
  });

  test('a note is the ferret’s, and its own item is changed and done as its own', async () => {
    const { typed, item, added } = await world();
    const noted = await typed('shed', NOTE, { ferretId: ME }, RAIN);
    expect(noted.status, noted.body).toBe(200);
    const note = noted.json<{ added: string }>().added;
    expect((await half?.asksV2For('agenda').show(note as never))?.from).toBe(ME as never);

    const id = await added('shed');
    const { etag } = await item(id);
    const put = await typed('shed', 'PUT /v1/agendas/:id', { id }, { etag, item: { ...ITEM, title: 'The gate shuts' } });
    expect(put.status, put.body).toBe(200);
    const done = await typed('shed', NOTE, { ferretId: ME }, { action: 'resolve', id, note: 'no more to do' });
    expect(done.status, done.body).toBe(200);
    // Taken back by its ferret: nobody answered it.
    const closed = await half?.asksV2For('agenda').show(id as never);
    expect([closed?.state, closed?.answer]).toEqual(['dismissed', undefined]);
  });

  test('a ferret’s rules hold there: a helper raises nothing', async () => {
    const { typed } = await world();
    const refused = await typed('loft', 'POST /v1/agendas', {}, { item: ITEM });
    expect([refused.status, refused.json<{ code: string }>().code]).toEqual([403, 'forbidden']);
  });

  test('an answer there is the owner’s, as from any shell', async () => {
    const { typed, item, added } = await world();
    const id = await added('shed');
    const { etag } = await item(id);
    const reply = { etag, reply: { type: 'got-it' } };
    const answered = await typed('shed', 'POST /v1/agendas/:id/answer', { id }, reply);
    expect(answered.status, answered.body).toBe(200);
    expect((await half?.asksV2For('agenda').show(id as never))?.state).toBe('answered');
  });

  test('where nobody can say whose terminal it is, nothing is written', async () => {
    const { typed } = await world();
    for (const [route, params, body] of [
      ['POST /v1/agendas', {}, { item: ITEM }],
      [NOTE, { ferretId: ME }, RAIN],
    ] as const) {
      const refused = await typed('ruin', route, params, body);
      expect([refused.status, refused.json<{ code: string }>().code]).toEqual([409, 'terminal_unknown']);
    }
    expect((await half?.asksV2For('agenda').find({ state: ['open'] }))?.rows).toEqual([]);
  });
});
