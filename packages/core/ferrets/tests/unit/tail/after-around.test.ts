import { describe, expect, test } from 'bun:test';
import type { BusError, BusPeer } from '@ferretry/kernel/contract/bus';
import type { TailsApi, WireRecord } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { entry } from '../daemon/tail-log/support.ts';
import { nextId, tailRig } from './support.ts';

const ID = 'c'.repeat(16);
const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);
const ids = (records: readonly { recordId: string }[]): string[] => records.map(record => record.recordId);

/** A host over a log of 40 lines of one file, one record each, line n starting at (n - 1) * 100. */
async function placed(over: Parameters<typeof tailRig>[0] = {}, wrap?: Parameters<typeof tailRig>[1]) {
  const rig = tailRig(over, wrap);
  for (let n = 1; n <= 40; n += 1)
    await rig.writer.append(
      entry({ n, body: JSON.stringify({ text: `line ${n}` }), place: { identity: ID, start: (n - 1) * 100 } }),
    );
  await rig.writer.flush();
  rig.host.start();
  const conn = await rig.connect();
  return { rig, peer: conn.peer };
}
const after = (peer: BusPeer<TailsApi>, cursor: unknown, max = 50) =>
  peer.call(nextId(), 'tails.after', { ferretId: 'oak', after: cursor, max } as never);
const around = (peer: BusPeer<TailsApi>, offset: number, before = 2, count = 2, identity = ID) =>
  peer.call(nextId(), 'tails.around', { ferretId: 'oak', identity, offset, before, after: count });

describe('tails.after: the rows after a version, from the log', () => {
  test('reads down from a version or a row id, oldest first, to the head', async () => {
    const { peer } = await placed();
    const first = await after(peer, { epoch: 1, seq: 10 }, 5);
    expect(first.ok && ids(first.value.records)).toEqual(['r11', 'r12', 'r13', 'r14', 'r15']);
    expect(first.ok && first.value.above).toBe('more');
    expect(first.ok && first.value.head).toEqual({ epoch: 1, seq: 40 });
    const byId = await after(peer, { recordId: 'r38' }, 5);
    expect(byId.ok && ids(byId.value.records)).toEqual(['r39', 'r40']);
    expect(byId.ok && byId.value.above).toBe('head');
    expect(errorOf(await after(peer, { recordId: 'nope' }))).toBe('refused:unknown-row');
  });

  test('a bad request, an unreadable log, masks that are not ready and a row too big to carry are each said', async () => {
    const { peer } = await placed();
    for (const bad of [{ epoch: 1 }, { epoch: -1, seq: 1 }, { recordId: '' }, null])
      expect(errorOf(await after(peer, bad))).toBe('refused:bad-request');
    expect(errorOf(await after(peer, { epoch: 1, seq: 1 }, 51))).toBe('refused:bad-request');
    const reads = await placed({}, reader => ({
      ...reader,
      after: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await after(reads.peer, { epoch: 1, seq: 1 }))).toBe('refused:log-unreadable');
    const place = await placed({}, reader => ({
      ...reader,
      placeOf: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await after(place.peer, { recordId: 'r1' }))).toBe('refused:log-unreadable');
    const noHead = await placed({}, reader => ({
      ...reader,
      head: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await after(noHead.peer, { epoch: 1, seq: 1 }))).toBe('refused:log-unreadable');
    const throws = await placed({}, reader => ({ ...reader, after: async () => Promise.reject(new Error('x')) }));
    expect(errorOf(await after(throws.peer, { epoch: 1, seq: 1 }))).toBe('refused:log-unreadable');
    const masks = await placed({ masker: { mask: (text: string) => text, ready: () => false } as never });
    expect(errorOf(await after(masks.peer, { epoch: 1, seq: 1 }))).toBe('refused:masks-unavailable');
    const big = await placed({}, reader => ({
      ...reader,
      after: async (...args) => {
        const answer = await reader.after(...args);
        return answer.ok
          ? {
              ok: true,
              value: {
                ...answer.value,
                rows: answer.value.rows.map(row =>
                  row.recordId === 'r3' ? { ...row, body: '', oversize: true as const } : row,
                ),
              },
            }
          : answer;
      },
    }));
    const stood = await after(big.peer, { epoch: 1, seq: 1 }, 3);
    expect(stood.ok && ids(stood.value.records)).toEqual(['r2', 'gap:too-large:r3', 'r4']);
  });
});

describe('tails.around: the line that starts at a place of a file', () => {
  test('the hit is the line that STARTS there, with its neighbours; the place is the file named, never an offset alone', async () => {
    const { peer } = await placed();
    const found = await around(peer, 1_500, 2, 2);
    expect(
      found.ok && {
        hit: found.value.hit,
        records: ids(found.value.records),
        below: found.value.below,
        above: found.value.above,
      },
    ).toEqual({
      hit: 'r16',
      records: ['r14', 'r15', 'r16', 'r17', 'r18'],
      below: 'more',
      above: 'more',
    });
    expect(found.ok && found.value.head).toEqual({ epoch: 1, seq: 40 });
    const none = await around(peer, 1_550);
    expect(none.ok && none.value).toMatchObject({ hit: null, records: [] });
    const other = await around(peer, 1_500, 2, 2, 'd'.repeat(16));
    expect(other.ok && other.value).toMatchObject({ hit: null, records: [] });
  });

  test('a request that is not a place, an unreadable log and masks that are not ready are each said', async () => {
    const { peer } = await placed();
    for (const bad of [
      { ferretId: 'oak', identity: 'XYZ', offset: 1, before: 1, after: 1 },
      { ferretId: 'oak', identity: ID, offset: -1, before: 1, after: 1 },
      { ferretId: 'oak', identity: ID, offset: 1, before: 0, after: 1 },
      { ferretId: 'oak', identity: ID, offset: 1, before: 26, after: 1 },
      { ferretId: 'oak', identity: ID, offset: 1, before: 1, after: 26 },
    ])
      expect(errorOf(await peer.call(nextId(), 'tails.around', bad as never))).toBe('refused:bad-request');
    const reads = await placed({}, reader => ({
      ...reader,
      around: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await around(reads.peer, 0))).toBe('refused:log-unreadable');
    const noHead = await placed({}, reader => ({
      ...reader,
      head: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
    }));
    expect(errorOf(await around(noHead.peer, 0))).toBe('refused:log-unreadable');
    const throws = await placed({}, reader => ({ ...reader, around: async () => Promise.reject(new Error('x')) }));
    expect(errorOf(await around(throws.peer, 0))).toBe('refused:log-unreadable');
    const masks = await placed({ masker: { mask: (text: string) => text, ready: () => false } as never });
    expect(errorOf(await around(masks.peer, 0))).toBe('refused:masks-unavailable');
  });

  test('a row too big to carry stands in as a gap row', async () => {
    const { peer } = await placed({}, reader => ({
      ...reader,
      around: async (...args) => {
        const answer = await reader.around(...args);
        return answer.ok
          ? {
              ok: true,
              value: {
                ...answer.value,
                rows: answer.value.rows.map(row =>
                  row.recordId === 'r15' ? { ...row, body: '', oversize: true as const } : row,
                ),
              },
            }
          : answer;
      },
    }));
    const found = await around(peer, 1_500, 2, 0);
    expect(found.ok && ids(found.value.records)).toEqual(['r14', 'gap:too-large:r15', 'r16']);
  });
});

describe('the mirror reads after and around', () => {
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

  test('after: whole records and where it ends; failures are words, a malformed answer is a refusal', async () => {
    const { mirror, calls } = await mirrorOver({
      'tails.after': () => okay({ records: [wire(5)], above: 'head', head: { epoch: 1, seq: 5 } }),
    });
    expect(await mirror.after('oak', { recordId: 'r4' }, 3)).toEqual({
      ok: true,
      value: {
        records: [{ recordId: 'r5', version: { epoch: 1, seq: 5 }, kind: 'assistant-text', text: 't5' }],
        above: 'head',
        head: { epoch: 1, seq: 5 },
      },
    });
    expect(calls.at(-1)?.body).toEqual({ ferretId: 'oak', after: { recordId: 'r4' }, max: 3 });
    const empty = await mirrorOver({ 'tails.after': () => okay({ records: [], above: 'head', head: null }) });
    expect(await empty.mirror.after('oak', { epoch: 1, seq: 9 }, 3)).toMatchObject({ ok: true, value: { head: null } });
    const bad = await mirrorOver({ 'tails.after': () => okay({ nope: 1 }) });
    expect(await bad.mirror.after('oak', { epoch: 1, seq: 1 }, 3)).toMatchObject({ ok: false, why: 'host-refused' });
    const refused = await mirrorOver({
      'tails.after': () => ({ ok: false, error: { code: 'refused', reason: 'unknown-row', sentence: 's' } }),
    });
    expect(await refused.mirror.after('oak', { recordId: 'x' }, 3)).toMatchObject({ ok: false, why: 'unknown-row' });
  });

  test('around: the hit and its neighbours; a place the log does not hold is unknown-place; no link, no call', async () => {
    const found = { records: [wire(4), wire(5)], hit: 'r5', below: 'more', above: 'head', head: { epoch: 1, seq: 5 } };
    const { mirror, calls } = await mirrorOver({ 'tails.around': () => okay(found) });
    const answer = await mirror.around('oak', { identity: ID, offset: 1_500 }, 2, 1);
    expect(answer).toMatchObject({
      ok: true,
      value: { hit: 'r5', below: 'more', above: 'head', head: { epoch: 1, seq: 5 } },
    });
    expect(calls.at(-1)?.body).toEqual({ ferretId: 'oak', identity: ID, offset: 1_500, before: 2, after: 1 });
    const none = await mirrorOver({
      'tails.around': () => okay({ records: [], hit: null, below: 'start', above: 'head', head: null }),
    });
    expect(await none.mirror.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({
      ok: false,
      why: 'unknown-place',
    });
    const noHead = await mirrorOver({ 'tails.around': () => okay({ ...found, head: null }) });
    expect(await noHead.mirror.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({
      ok: true,
      value: { head: null },
    });
    const bad = await mirrorOver({ 'tails.around': () => okay({ records: 1 }) });
    expect(await bad.mirror.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({
      ok: false,
      why: 'host-refused',
    });
    const down = createTailMirror({ newId: nextId, clock: fixedClock() });
    expect(await down.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({ ok: false, why: 'host-down' });
    expect(await down.after('oak', { epoch: 1, seq: 1 }, 2)).toMatchObject({ ok: false, why: 'host-down' });
    const far = await mirrorOver({}, { onThisMachine: () => false });
    expect(await far.mirror.around('oak', { identity: ID, offset: 1 }, 2, 1)).toMatchObject({
      ok: false,
      why: 'not-on-this-machine',
    });
    expect(await far.mirror.after('oak', { epoch: 1, seq: 1 }, 2)).toMatchObject({
      ok: false,
      why: 'not-on-this-machine',
    });
  });
});
