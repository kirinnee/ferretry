import { describe, expect, test } from 'bun:test';
import type { BusError, BusPeer } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { entry } from '../daemon/tail-log/support.ts';
import { nextId, tailRig } from './support.ts';

const ID = 'c'.repeat(16);
const KINDS = ['user', 'assistant-text', 'tool-call', 'tool-result'] as const;
const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);
const ids = (records: readonly { recordId: string }[]): string[] => records.map(record => record.recordId);

/** A host over a log of 40 lines, one record each: even lines say "needle", line n starts at (n - 1) * 100. */
async function logged(over: Parameters<typeof tailRig>[0] = {}, wrap?: Parameters<typeof tailRig>[1]) {
  const rig = tailRig(over, wrap);
  for (let n = 1; n <= 40; n += 1)
    await rig.writer.append(
      entry({
        n,
        kind: n === 40 ? 'turn' : 'assistant-text',
        body: JSON.stringify({ text: n % 2 === 0 ? `a Needle on line ${n}` : `line ${n}` }),
        place: { identity: ID, start: (n - 1) * 100 },
      }),
    );
  await rig.writer.flush();
  rig.host.start();
  const conn = await rig.connect();
  return { rig, peer: conn.peer };
}
const search = (peer: BusPeer<TailsApi>, body: Record<string, unknown> = {}) =>
  peer.call(nextId(), 'tails.search', {
    ferretId: 'oak',
    query: 'needle',
    kinds: [...KINDS],
    before: null,
    ...body,
  } as never);
const around = (peer: BusPeer<TailsApi>, body: Record<string, unknown>) =>
  peer.call(nextId(), 'tails.around', { ferretId: 'oak', before: 2, after: 2, ...body } as never);

describe('tails.search: one bounded look through the log, newest first', () => {
  test('the rows that may hold the words, newest first, with where the look ended', async () => {
    const { peer } = await logged();
    const found = await search(peer);
    if (!found.ok) throw new Error(errorOf(found));
    // Line 40 is a turn: never a hit.
    expect(ids(found.value.records)).toEqual([
      'r38',
      'r36',
      'r34',
      'r32',
      'r30',
      'r28',
      'r26',
      'r24',
      'r22',
      'r20',
      'r18',
      'r16',
      'r14',
      'r12',
      'r10',
      'r8',
      'r6',
      'r4',
      'r2',
    ]);
    expect(found.value.more).toBeNull();
    expect(found.value.scanned).toBe(40);
    expect(found.value.records[0]).toMatchObject({
      recordId: 'r38',
      kind: 'assistant-text',
      text: 'a Needle on line 38',
    });
  });

  test('`before` starts the look below a version', async () => {
    const { peer } = await logged();
    const found = await search(peer, { before: { epoch: 1, seq: 10 } });
    expect(found.ok && ids(found.value.records)).toEqual(['r8', 'r6', 'r4', 'r2']);
  });

  test('a request that is not a search, an unreadable log and masks that are not ready are each said', async () => {
    const { peer } = await logged();
    for (const bad of [
      { query: '' },
      { query: 'x'.repeat(201) },
      { kinds: [] },
      { kinds: ['turn'] },
      { before: { epoch: 1 } },
      { before: { recordId: 'r1' } },
      { ferretId: '' },
    ])
      expect([bad, errorOf(await search(peer, bad))]).toEqual([bad, 'refused:bad-request']);
    const reads = await logged({}, reader => ({
      ...reader,
      search: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await search(reads.peer))).toBe('refused:log-unreadable');
    const throws = await logged({}, reader => ({ ...reader, search: async () => Promise.reject(new Error('x')) }));
    expect(errorOf(await search(throws.peer))).toBe('refused:log-unreadable');
    const masks = await logged({ masker: { mask: (text: string) => text, ready: () => false } as never });
    expect(errorOf(await search(masks.peer))).toBe('refused:masks-unavailable');
  });

  test('a row too big to carry has no words to match and is passed over', async () => {
    const { peer } = await logged({}, reader => ({
      ...reader,
      search: async (...args) => {
        const answer = await reader.search(...args);
        return answer.ok
          ? {
              ok: true,
              value: {
                ...answer.value,
                rows: answer.value.rows.map(row =>
                  row.recordId === 'r36' ? { ...row, body: '', oversize: true as const } : row,
                ),
              },
            }
          : answer;
      },
    }));
    const found = await search(peer, { before: { epoch: 1, seq: 39 } });
    expect(found.ok && ids(found.value.records).slice(0, 3)).toEqual(['r38', 'r34', 'r32']);
  });
});

describe('tails.around by record id', () => {
  test('the record, its neighbours, and no file place needed', async () => {
    const { peer } = await logged();
    const found = await around(peer, { recordId: 'r16' });
    expect(
      found.ok && {
        hit: found.value.hit,
        records: ids(found.value.records),
        below: found.value.below,
        above: found.value.above,
      },
    ).toEqual({ hit: 'r16', records: ['r14', 'r15', 'r16', 'r17', 'r18'], below: 'more', above: 'more' });
    expect(found.ok && found.value.head).toEqual({ epoch: 1, seq: 40 });
  });

  test('an id the log never stored has no hit', async () => {
    const { peer } = await logged();
    const none = await around(peer, { recordId: 'nope' });
    expect(none.ok && none.value).toMatchObject({ hit: null, records: [] });
  });

  test('a body that names a record AND a place, or neither, is refused', async () => {
    const { peer } = await logged();
    for (const bad of [
      { recordId: 'r16', identity: ID, offset: 100 },
      { recordId: '' },
      { recordId: 'x'.repeat(513) },
      {},
    ])
      expect([bad, errorOf(await around(peer, bad))]).toEqual([bad, 'refused:bad-request']);
  });

  test('an unreadable log and masks that are not ready are each said', async () => {
    const reads = await logged({}, reader => ({
      ...reader,
      aroundRecord: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await around(reads.peer, { recordId: 'r1' }))).toBe('refused:log-unreadable');
    const masks = await logged({ masker: { mask: (text: string) => text, ready: () => false } as never });
    expect(errorOf(await around(masks.peer, { recordId: 'r1' }))).toBe('refused:masks-unavailable');
  });
});

describe('the mirror searches and goes around a record', () => {
  const wire = (seq: number): WireRecord => ({
    recordId: `r${seq}`,
    epoch: 1,
    seq,
    kind: 'assistant-text',
    text: `t${seq}`,
  });
  const okay = (value: unknown) => ({ ok: true, value }) as never;
  const mirrorOver = async (
    answers: Record<string, (body: unknown) => unknown>,
    over: Parameters<typeof createTailMirror>[0] extends infer D ? Partial<D> : never = {},
  ) => {
    const calls: { method: string; body: unknown }[] = [];
    const peer = {
      call: async (_id: unknown, method: string, body: unknown) => {
        calls.push({ method, body });
        return (answers[method] ?? (() => okay({ boot: 'b', ferrets: [] })))(body);
      },
      cancel: () => undefined,
      onEvent: () => () => undefined,
      open: () => () => undefined,
    } as unknown as BusPeer<TailsApi>;
    const mirror = createTailMirror({ newId: nextId, clock: fixedClock(), ...over });
    await mirror.link(peer);
    return { mirror, calls };
  };
  const QUERY = { text: 'needle', kinds: KINDS, before: undefined };

  test('search: whole records newest first and the cursor; a malformed answer is a refusal; no link, no call', async () => {
    const { mirror, calls } = await mirrorOver({
      'tails.search': () => okay({ records: [wire(9), wire(7)], more: { epoch: 1, seq: 7 }, scanned: 12 }),
    });
    expect(await mirror.search('oak', { ...QUERY, before: { epoch: 1, seq: 30 } })).toEqual({
      ok: true,
      value: {
        records: [
          { recordId: 'r9', version: { epoch: 1, seq: 9 }, kind: 'assistant-text', text: 't9' },
          { recordId: 'r7', version: { epoch: 1, seq: 7 }, kind: 'assistant-text', text: 't7' },
        ],
        more: { epoch: 1, seq: 7 },
        scanned: 12,
      },
    });
    expect(calls.at(-1)?.body).toEqual({
      ferretId: 'oak',
      query: 'needle',
      kinds: [...KINDS],
      before: { epoch: 1, seq: 30 },
    });
    await mirror.search('oak', QUERY);
    expect(calls.at(-1)?.body).toMatchObject({ before: null });
    const end = await mirrorOver({ 'tails.search': () => okay({ records: [], more: null, scanned: 0 }) });
    expect(await end.mirror.search('oak', QUERY)).toEqual({ ok: true, value: { records: [], more: null, scanned: 0 } });
    const bad = await mirrorOver({ 'tails.search': () => okay({ records: 1 }) });
    expect(await bad.mirror.search('oak', QUERY)).toMatchObject({ ok: false, why: 'host-refused' });
    const refused = await mirrorOver({
      'tails.search': () => ({ ok: false, error: { code: 'refused', reason: 'masks-unavailable', sentence: 's' } }),
    });
    expect(await refused.mirror.search('oak', QUERY)).toMatchObject({ ok: false, why: 'masks-unavailable' });
    const down = createTailMirror({ newId: nextId, clock: fixedClock() });
    expect(await down.search('oak', QUERY)).toMatchObject({ ok: false, why: 'host-down' });
    const far = await mirrorOver({}, { onThisMachine: () => false });
    expect(await far.mirror.search('oak', QUERY)).toMatchObject({ ok: false, why: 'not-on-this-machine' });
  });

  test('around a record: asks by record id; an id the log does not hold is unknown-row, not unknown-place', async () => {
    const found = { records: [wire(4), wire(5)], hit: 'r5', below: 'more', above: 'head', head: { epoch: 1, seq: 5 } };
    const { mirror, calls } = await mirrorOver({ 'tails.around': () => okay(found) });
    expect(await mirror.around('oak', { recordId: 'r5' }, 2, 1)).toMatchObject({ ok: true, value: { hit: 'r5' } });
    expect(calls.at(-1)?.body).toEqual({ ferretId: 'oak', recordId: 'r5', before: 2, after: 1 });
    const none = await mirrorOver({
      'tails.around': () => okay({ records: [], hit: null, below: 'start', above: 'head', head: null }),
    });
    expect(await none.mirror.around('oak', { recordId: 'zz' }, 2, 1)).toMatchObject({ ok: false, why: 'unknown-row' });
    expect(await none.mirror.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({
      ok: false,
      why: 'unknown-place',
    });
  });
});
