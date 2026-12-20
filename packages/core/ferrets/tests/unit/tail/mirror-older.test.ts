import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import { OLDER_DEADLINE_MS, createTailMirror } from '../../../tail/lib/mirror.ts';
import { nextId } from './support.ts';

type Answer = (body: unknown) => BusResult<unknown> | Promise<BusResult<unknown>>;
const okay = (value: unknown): BusResult<unknown> => ({ ok: true, value }) as never;
const refused = (reason: string): BusResult<unknown> =>
  ({ ok: false, error: { code: 'refused', reason, sentence: 's' } }) as never;
const coded = (code: string): BusResult<unknown> => ({ ok: false, error: { code, sentence: 's' } }) as never;

const wire = (seq: number, epoch = 1): WireRecord => ({
  recordId: `r${seq}`,
  epoch,
  seq,
  kind: 'assistant-text',
  text: `t${seq}`,
});

function peerOf(answers: Record<string, Answer>) {
  const calls: { method: string; body: unknown; options: unknown }[] = [];
  const peer = {
    call: async (_id: unknown, method: string, body: unknown, options?: unknown) => {
      calls.push({ method, body, options });
      return await (answers[method] ?? (() => okay({ boot: 'b', ferrets: [] })))(body);
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  } as unknown as BusPeer<TailsApi>;
  return { peer, calls };
}

const mirrorOver = async (answers: Record<string, Answer>) => {
  const mirror = createTailMirror({ newId: nextId, clock: fixedClock() });
  const rig = peerOf(answers);
  await mirror.link(rig.peer);
  return { mirror, ...rig };
};
const PAGE = { records: [wire(2), wire(3)], below: 'more', head: { epoch: 1, seq: 9 } };

describe('the mirror reads old rows from the host log', () => {
  test('a ferret whose log is on another machine is said so in words, with no call to the host', async () => {
    const mirror = createTailMirror({ newId: nextId, clock: fixedClock(), onThisMachine: ferret => ferret !== 'far' });
    const rig = peerOf({});
    await mirror.link(rig.peer);
    const before = rig.calls.length;
    for (const answer of [await mirror.page('far', undefined, 10), await mirror.record('far', 'r1')])
      expect(answer).toMatchObject({
        ok: false,
        why: 'not-on-this-machine',
        sentence: expect.stringContaining('another machine'),
      });
    expect(rig.calls).toHaveLength(before);
  });

  test('a page: the request is the cursor and the bound, the answer is whole records, with its head and what lies below', async () => {
    const { mirror, calls } = await mirrorOver({ 'tails.page': () => okay(PAGE) });
    const answer = await mirror.page('oak', { epoch: 1, seq: 4 }, 2);
    expect(answer).toEqual({
      ok: true,
      value: {
        records: [
          { recordId: 'r2', version: { epoch: 1, seq: 2 }, kind: 'assistant-text', text: 't2' },
          { recordId: 'r3', version: { epoch: 1, seq: 3 }, kind: 'assistant-text', text: 't3' },
        ],
        below: 'more',
        head: { epoch: 1, seq: 9 },
      },
    });
    expect(calls.at(-1)).toMatchObject({
      method: 'tails.page',
      body: { ferretId: 'oak', before: { epoch: 1, seq: 4 }, max: 2 },
      options: { deadlineMs: OLDER_DEADLINE_MS },
    });
    await mirror.page('oak', undefined, 50);
    expect(calls.at(-1)?.body).toEqual({ ferretId: 'oak', before: null, max: 50 });
  });

  test('a record: whole, and a cut text says how long the original was; an id never stored is null', async () => {
    const { mirror, calls } = await mirrorOver({
      'tails.record': body =>
        (body as { recordId: string }).recordId === 'r2'
          ? okay({ record: wire(2), shortened: { length: 90_000 } })
          : okay({ record: null }),
    });
    expect(await mirror.record('oak', 'r2')).toEqual({
      ok: true,
      value: {
        record: { recordId: 'r2', version: { epoch: 1, seq: 2 }, kind: 'assistant-text', text: 't2' },
        shortened: { length: 90_000 },
      },
    });
    expect(await mirror.record('oak', 'zz')).toEqual({ ok: true, value: { record: null } });
    expect(calls.filter(call => call.method === 'tails.record')).toHaveLength(2);
  });

  test('no link is a sentence at once, never a wait; a host that does not answer is one request, said, not five', async () => {
    const down = createTailMirror({ newId: nextId, clock: fixedClock() });
    expect(await down.page('oak', undefined, 5)).toMatchObject({ ok: false, why: 'host-down' });
    expect(await down.record('oak', 'r1')).toMatchObject({
      ok: false,
      why: 'host-down',
      sentence: expect.stringContaining('not answering'),
    });
    for (const [answer, why] of [
      [coded('closed'), 'host-down'],
      [coded('busy'), 'host-busy'],
      [coded('timeout'), 'host-busy'],
      [refused('log-unreadable'), 'log-unreadable'],
      [refused('masks-unavailable'), 'masks-unavailable'],
      [refused('record-too-large'), 'record-too-large'],
      [refused('something-new'), 'host-refused'],
    ] as const) {
      const { mirror, calls } = await mirrorOver({ 'tails.page': () => answer, 'tails.record': () => answer });
      expect(await mirror.page('oak', undefined, 5)).toMatchObject({ ok: false, why });
      expect(await mirror.record('oak', 'r1')).toMatchObject({ ok: false, why });
      expect(calls.filter(call => call.method === 'tails.page')).toHaveLength(1);
    }
  });

  test('an answer that is not what the host promised is a refusal, never half-read', async () => {
    const { mirror } = await mirrorOver({
      'tails.page': () => okay({ records: 'no', below: 'more', head: null }),
      'tails.record': () => okay({ record: { nope: 1 } }),
    });
    expect(await mirror.page('oak', undefined, 5)).toMatchObject({ ok: false, why: 'host-refused' });
    expect(await mirror.record('oak', 'r1')).toMatchObject({ ok: false, why: 'host-refused' });
  });
});
