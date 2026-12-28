/**
 * THE TALK OF AN ITEM (History): every answer its ferret wrote is kept and read back in order with the owner's replies, however often the item was
 * written since, and what the owner said yes to stays whole. No table of its own: an older program must go on reading the store.
 */
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ItemTalkSchema, MAX_KEPT_ANSWERS } from '../../../../contract/v2/index.ts';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';
import { fitsFrom, type SaidRow, talkCount, talkOf } from '../../../../daemon/lib/topics/talk.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const LEAD = 'f-lead';
const masks = new Set<string>();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeEach(async () => {
  masks.clear();
  let tick = Date.parse('2026-12-28T20:00:00.000Z');
  const now = (): string => {
    tick += 1_000;
    return new Date(tick).toISOString();
  };
  rig = await asksRig({ now });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: () => undefined },
    mask: async texts => {
      if (masks.has('BROKEN')) throw new Error('the mask did not answer');
      return texts.map(text => [...masks].reduce((all, one) => all.replaceAll(one, '[saved secret]'), text));
    },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterEach(async () => await rig.dispose());

const send = async (method: string, path: string, headers: typeof human, body?: unknown) =>
  await call({ method, path, query: [], headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const item = (where: string, over: Record<string, unknown> = {}) =>
  itemFile({
    title: 'The bus to the museum',
    type: 'got-it',
    about: 'How the bus goes to the museum.',
    where,
    need: 'Press Got it.',
    tabs: 'not-needed',
    after: 'Nothing more.',
    ...over,
  });
const make = async (where: string, over: Record<string, unknown> = {}): Promise<string> =>
  (
    jsonBody(
      await send('POST', '/v1/agendas', agentIn(LEAD), {
        item: { newTopic: 'Museum', ...item(where, over) },
        newItem: { reason: 'fixture' },
      }),
    ) as { id: string }
  ).id;
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string): Promise<any> => jsonBody(await send('GET', `/v1/agendas/${id}`, human));
const write = async (id: string, where: string, over: Record<string, unknown> = {}): Promise<void> => {
  const { etag, topic } = await read(id);
  const done = await send('PUT', `/v1/agendas/${id}`, agentIn(LEAD), { etag, item: { topic, ...item(where, over) } });
  expect(done.status, JSON.stringify(jsonBody(done))).toBe(200);
};
const reply = async (id: string, text: string): Promise<void> => {
  const { etag } = await read(id);
  const done = await send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'words', text } });
  expect(done.status, JSON.stringify(jsonBody(done))).toBe(200);
};
const talk = async (id: string) => ItemTalkSchema.parse(jsonBody(await send('GET', `/v1/agendas/${id}/talk`, human)));
/** The talk in short: `0: words` for an answer, `> 1` for a reply. */
const said = async (id: string): Promise<readonly string[]> =>
  (await talk(id)).entries.map(each =>
    each.kind === 'answer'
      ? `${each.round}: ${each.words}`
      : each.kind === 'reply'
        ? `> ${each.round}`
        : `? ${each.round}`,
  );
const stored = async (id: string) =>
  (await rig
    .db()
    .read<{ v: number; content_json: string }>('SELECT v, content_json FROM ask_versions WHERE ask_id = ? ORDER BY v', [
      Number(id.slice(1)),
    ])) as unknown as
    | { ok: true; value: readonly { v: number; content_json: string }[] }
    | readonly { v: number; content_json: string }[];
const rowsOf = async (id: string) => {
  const got = await stored(id);
  return ('value' in got ? got.value : got).map(row => ({ v: row.v, content: JSON.parse(row.content_json) }));
};

describe('the talk of an item', () => {
  test('both sides stand in order, and two answers after one reply are both there', async () => {
    const id = await make('Bus 12, every 20 minutes.');
    expect((await read(id)).talk).toBeUndefined();
    expect(await said(id)).toEqual([]);
    await reply(id, 'and on Sundays?');
    await write(id, 'I look it up.');
    await write(id, 'On Sundays every hour.');
    expect(await said(id)).toEqual([
      '0: Bus 12, every 20 minutes.',
      '> 1',
      '1: I look it up.',
      '1: On Sundays every hour.',
    ]);
    expect((await read(id)).talk).toBe(4);
    const [first] = (await talk(id)).entries;
    expect(first).toMatchObject({ kind: 'answer', by: LEAD });
  });

  test('a write that says the same again is one answer: only a link moved', async () => {
    const id = await make('Bus 12.');
    await reply(id, 'and on Sundays?');
    await write(id, 'Every hour.');
    await write(id, 'Every hour.', { after: 'I watch the timetable.' });
    expect(await said(id)).toEqual(['0: Bus 12.', '> 1', '1: Every hour.']);
    expect((await read(id)).talk).toBe(3);
  });

  test('what was needed belongs to the answer; the sentence for the press does not', async () => {
    const id = await make('Two buses go there.', { need: 'Look at both times. Press Got it.' });
    await reply(id, 'the first');
    await write(id, 'Bus 12 it is.');
    expect(await said(id)).toEqual([
      '0: Two buses go there.\n\nLook at both times. Press Got it.',
      '> 1',
      '1: Bus 12 it is.',
    ]);
  });

  test('no answer is lost after more writes than versions are kept whole, and the count stays right', async () => {
    const id = await make('Answer 0.');
    await reply(id, 'go on');
    for (let n = 1; n <= 45; n += 1) await write(id, `Answer ${n}.`);
    const entries = await said(id);
    expect(entries).toHaveLength(47);
    expect(entries.slice(0, 4)).toEqual(['0: Answer 0.', '> 1', '1: Answer 1.', '1: Answer 2.']);
    expect(entries.at(-1)).toBe('1: Answer 45.');
    expect((await read(id)).talk).toBe(47);
    expect((await talk(id)).older).toBe(false);
    const rows = await rowsOf(id);
    // The newest 20 are whole. Of the older ones only the version the owner answered is (the first).
    expect(rows.filter(row => row.content.said === undefined)).toHaveLength(21);
    expect(rows[0]?.content.document.rounds).toHaveLength(1);
    expect(rows[1]?.content.said).toMatchObject({ round: 1 });
  });

  test('past the most that are kept the oldest go, and the talk says so', async () => {
    const id = await make('Answer 0.');
    await rig.db().mutate({
      request: { caller: 'test', requestId: 'many', digest: 'x', result: '{}' },
      statements: [
        { sql: 'UPDATE asks SET version = 500 WHERE id = ?', params: [Number(id.slice(1))] },
        ...Array.from({ length: MAX_KEPT_ANSWERS + 30 }, (_, n) => ({
          sql: `INSERT INTO ask_versions (ask_id, v, at, summary, content_json)
                SELECT ask_id, ?, at, summary, json_set(content_json, '$.document.whereWeAre', ?) FROM ask_versions WHERE ask_id = ? AND v = 1`,
          params: [n + 2, `Said ${n}.`, Number(id.slice(1))],
        })),
      ],
    });
    await write(id, 'The last.');
    const { entries, older } = await talk(id);
    expect(older).toBe(true);
    expect(entries).toHaveLength(MAX_KEPT_ANSWERS);
    expect(entries.at(-1)).toMatchObject({ words: 'The last.' });
  });

  /** Versions put in by hand after the last one, each with these words: as many writes would leave them. */
  const putIn = async (id: string, words: readonly string[]) => {
    const last = (await rowsOf(id)).at(-1)?.v ?? 0;
    const statements = words.map((each, n) => ({
      sql: `INSERT INTO ask_versions (ask_id, v, at, summary, content_json)
            SELECT ask_id, ?, at, summary, json_set(content_json, '$.document.whereWeAre', ?) FROM ask_versions WHERE ask_id = ? AND v = ?`,
      params: [last + n + 1, each, Number(id.slice(1)), last],
    }));
    const next = {
      sql: 'UPDATE asks SET version = ? WHERE id = ?',
      params: [last + words.length, Number(id.slice(1))],
    };
    for (const [at, statement] of [...statements, next].entries())
      await rig.db().mutate({
        request: { caller: 'test', requestId: `put-${id}-${String(last)}-${String(at)}`, digest: 'x', result: '{}' },
        statements: [statement],
      });
  };

  test('the newest answer is always there: many answered rounds and more writes than are kept', async () => {
    const id = await make('Answer 0.');
    for (let round = 1; round <= 20; round += 1) {
      await reply(id, `go on ${round}`);
      await write(id, `Round ${round}.`);
    }
    await putIn(
      id,
      Array.from({ length: MAX_KEPT_ANSWERS + 20 }, (_, n) => `Said ${n}.`),
    );
    await write(id, 'What it says today.');
    const { entries, left, older } = await talk(id);
    expect(entries.at(-1)).toMatchObject({ kind: 'answer', round: 20, words: 'What it says today.' });
    // Each answered round keeps the version that was answered: none of them is said to be lost.
    expect(entries.filter(each => each.kind === 'not-kept')).toEqual([]);
    expect(entries.filter(each => each.kind === 'reply')).toHaveLength(20);
    expect((await read(id)).talk).toBe(entries.length + left);
    expect(older).toBe(false);
  });

  test('answers of 60,000 characters are read in smaller parts, and what does not fit is said', async () => {
    const id = await make('Answer 0.');
    await putIn(
      id,
      Array.from({ length: 5 }, (_, n) => `${n} ${'x'.repeat(60_000)}`),
    );
    const { entries, left } = await talk(id);
    expect(entries.length + left).toBe(6);
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expect(entries.at(-1)).toMatchObject({ kind: 'answer', words: expect.stringMatching(/^4 x/u) });
  });

  test('a mask that does not answer gives no words at all', async () => {
    const id = await make('Bus 12.');
    await reply(id, 'go on');
    await write(id, 'It is hunter2-secret.');
    masks.add('BROKEN');
    const answer = await call({ method: 'GET', path: `/v1/agendas/${id}/talk`, query: [], headers: human }).then(
      got => JSON.stringify(jsonBody(got)),
      error => String(error),
    );
    expect(answer).not.toContain('hunter2-secret');
  });

  test('an archived item keeps its talk and what was answered', async () => {
    const id = await make('Bus 12.');
    await write(id, 'Bus 12, every 20 minutes.');
    await reply(id, 'thanks, and back?');
    await write(id, 'The same bus.');
    const { etag } = await read(id);
    expect((await send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'got-it' } })).status).toBe(
      200,
    );
    const before = await said(id);
    expect((await new AsksRetentionDb(rig.store()).archive({ id })).result).toBe('archived');
    expect(await said(id)).toEqual(before);
    expect(before).toEqual(['0: Bus 12.', '0: Bus 12, every 20 minutes.', '> 1', '1: The same bus.', '> 2']);
  });

  test('no table was added: the store of the program before is the store of this one', () => {
    expect(ASKS_SCHEMA.join('\n')).not.toContain('ask_said');
    expect(ASKS_SCHEMA).toHaveLength(39);
  });

  test('a saved secret a ferret wrote back does not leave with its words', async () => {
    const id = await make('Bus 12.');
    await reply(id, 'go on');
    await write(id, 'I signed in with hunter2-secret and it works.');
    masks.add('hunter2-secret');
    expect((await said(id)).at(-1)).toBe('1: I signed in with [saved secret] and it works.');
  });

  test('there is no talk of an item that is not there', async () => {
    expect((await send('GET', '/v1/agendas/A999/talk', human)).status).toBe(404);
  });
});

describe('the order of a talk (pure)', () => {
  const row = (v: number, round: number | null, words: string): SaidRow => ({
    v,
    at: `2026-12-28T20:00:${String(v).padStart(2, '0')}.000Z`,
    words,
    need: null,
    round,
    by: null,
  });
  const answered = { reply: { answer: { effect: 'clarify' } } } as never;
  const putAway = { reply: { answer: { effect: 'dismiss' } } } as never;
  const open = {} as never;

  test('a reply whose answer was not kept says so, never a guess; the count is the same', () => {
    const rounds = [answered, answered, open];
    const entries = talkOf([row(9, 2, 'New.')], rounds, LEAD);
    expect(entries[1]).toEqual({ kind: 'not-kept', round: 1, by: LEAD });
    expect(entries.map(each => `${each.kind} ${each.round}`)).toEqual(['reply 1', 'not-kept 1', 'reply 2', 'answer 2']);
    expect(talkCount([{ round: 2, n: 1 }], rounds)).toBe(entries.length);
  });

  test('the reply to a Request for a code is held, in every round', () => {
    const entries = talkOf([row(1, 0, 'The code?'), row(2, 1, 'Again, please.')], [answered, answered], LEAD, true);
    expect(entries.filter(each => each.kind === 'reply')).toEqual([
      { kind: 'reply', round: 1, held: true },
      { kind: 'reply', round: 2, held: true },
    ]);
  });

  test('one answer of the route carries so much and no more, the newest first', () => {
    const entries = talkOf([row(1, 0, 'aaaa'), row(2, 0, 'bbbb'), row(3, 0, 'cc')], [open], LEAD);
    expect(fitsFrom(entries, 100)).toBe(0);
    expect(fitsFrom(entries, 6)).toBe(1);
    expect(fitsFrom(entries, 1)).toBe(3);
  });

  test('a round that was put away gave no answer', () => {
    const rounds = [putAway, open];
    expect(talkOf([row(1, 0, 'Old.'), row(2, 1, 'New.')], rounds, LEAD).map(each => each.kind)).toEqual([
      'answer',
      'answer',
    ]);
    expect(
      talkCount(
        [
          { round: 0, n: 1 },
          { round: 1, n: 1 },
        ],
        rounds,
      ),
    ).toBe(2);
  });
});

test('a reader leaves out a kind it does not know', () => {
  expect(
    ItemTalkSchema.parse({
      entries: [
        { kind: 'act', round: 1 },
        { kind: 'reply', round: 1 },
      ],
      left: 0,
      older: false,
    }).entries,
  ).toEqual([{ kind: 'reply', round: 1 }]);
});
