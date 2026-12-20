import { describe, expect, test } from 'bun:test';
import type { BusError, BusPeer } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { readRows } from '../../../../kernel/worker-db/ops.ts';
import { entry } from '../daemon/tail-log/support.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const FILE = '/h/oak.jsonl';
const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};
const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);
const ids = (records: readonly { recordId: string }[]): string[] => records.map(record => record.recordId);

const connected = async (rig = tailRig()) => {
  rig.host.start();
  const conn = await rig.connect();
  return { rig, peer: conn.peer };
};
const attach = (peer: BusPeer<TailsApi>, ferretId = 'oak') =>
  peer.call(nextId(), 'tails.attach', { ferretId, harness: 'fake', file: FILE });
const page = (peer: BusPeer<TailsApi>, before: { epoch: number; seq: number } | null, max = 50, ferretId = 'oak') =>
  peer.call(nextId(), 'tails.page', { ferretId, before, max });
const rows = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => line(`r${from + i}`)).join('');

describe('tails.page: the rows before a version, from the log', () => {
  test('pages back from the newest to the first record: oldest first inside a page, 0 double, 0 lost', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, rows(1, 120));
    await attach(peer);
    await catchUp();
    const seen: string[] = [];
    let before: { epoch: number; seq: number } | null = null;
    for (let pages = 0; pages < 10; pages += 1) {
      const answer = await page(peer, before);
      if (!answer.ok) throw new Error('refused');
      const first = answer.value.records[0];
      if (first === undefined) break;
      seen.unshift(...ids(answer.value.records));
      expect(answer.value.head).toEqual({ epoch: 1, seq: 120 });
      before = { epoch: first.epoch, seq: first.seq };
      if (answer.value.below !== 'more') {
        expect(answer.value.below).toBe('start');
        break;
      }
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => `r${i + 1}`));
  });

  test('a ferret that ended (detached, no tail) answers from the log; a ferret never logged answers an empty, whole log', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, rows(1, 3));
    await attach(peer);
    await catchUp();
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    const ended = await page(peer, null, 2);
    expect(ended.ok && ids(ended.value.records)).toEqual(['r2', 'r3']);
    expect(ended.ok && ended.value.below).toBe('more');
    const never = await page(peer, null, 2, 'elm');
    expect(never).toEqual({ ok: true, value: { records: [], below: 'start', head: null } });
  });

  test('rows that arrive while paging land above the cursor: the walk neither doubles nor loses one', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, rows(1, 6));
    await attach(peer);
    await catchUp();
    const first = await page(peer, null, 3);
    rig.files.append(FILE, rows(7, 9));
    await catchUp();
    const second = await page(
      peer,
      first.ok ? { epoch: first.value.records[0]?.epoch ?? 0, seq: first.value.records[0]?.seq ?? 0 } : null,
      3,
    );
    expect(first.ok && ids(first.value.records)).toEqual(['r4', 'r5', 'r6']);
    expect(second.ok && ids(second.value.records)).toEqual(['r1', 'r2', 'r3']);
    expect(second.ok && second.value.head).toEqual({ epoch: 1, seq: 9 });
  });

  test('a host that restarts between two pages continues from the same cursor: the log is the cursor', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, rows(1, 6));
    await attach(peer);
    await catchUp();
    const first = await page(peer, null, 3);
    await rig.restart('boot-2');
    rig.host.start();
    const again = await rig.connect();
    const cursor = first.ok ? first.value.records[0] : undefined;
    const second = await page(again.peer, { epoch: cursor?.epoch ?? 0, seq: cursor?.seq ?? 0 }, 3);
    expect(second.ok && ids(second.value.records)).toEqual(['r1', 'r2', 'r3']);
  });

  test('a row id is a cursor too, looked up in the LOG: a row the window let go of still works; an id the log never held is said', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, rows(1, 8));
    await attach(peer);
    await catchUp();
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    const answer = await peer.call(nextId(), 'tails.page', { ferretId: 'oak', before: { recordId: 'r5' }, max: 2 });
    expect(answer.ok && ids(answer.value.records)).toEqual(['r3', 'r4']);
    expect(
      errorOf(await peer.call(nextId(), 'tails.page', { ferretId: 'oak', before: { recordId: 'nope' }, max: 2 })),
    ).toBe('refused:unknown-row');
    const broken = await connected(
      tailRig({}, reader => ({
        ...reader,
        placeOf: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(
      errorOf(await broken.peer.call(nextId(), 'tails.page', { ferretId: 'oak', before: { recordId: 'r5' }, max: 2 })),
    ).toBe('refused:log-unreadable');
  });

  test('a request that is not a whole cursor, a ferret name or 1 to 50 rows is refused as a value, never read', async () => {
    const { peer } = await connected();
    for (const bad of [
      { ferretId: 'oak', before: { epoch: -1, seq: 1 }, max: 3 },
      { ferretId: 'oak', before: { epoch: 1.5, seq: 1 }, max: 3 },
      { ferretId: 'oak', before: { epoch: 1 }, max: 3 },
      { ferretId: 'oak', before: { epoch: 1, seq: 1, recordId: 'a' }, max: 3 },
      { ferretId: 'oak', before: { recordId: '' }, max: 3 },
      { ferretId: 'oak', before: null, max: 51 },
      { ferretId: 'oak', before: null, max: 0 },
      { ferretId: '', before: null, max: 3 },
    ])
      expect(errorOf(await peer.call(nextId(), 'tails.page', bad as never))).toBe('refused:bad-request');
  });

  test('a log that does not answer is said, never an empty page; masks that are not ready are said too', async () => {
    const broken = await connected(
      tailRig({}, reader => ({
        ...reader,
        before: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await page(broken.peer, null))).toBe('refused:log-unreadable');
    const noHead = await connected(
      tailRig({}, reader => ({
        ...reader,
        head: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await page(noHead.peer, null))).toBe('refused:log-unreadable');
    const throws = await connected(
      tailRig({}, reader => ({ ...reader, before: async () => Promise.reject(new Error('x')) })),
    );
    expect(errorOf(await page(throws.peer, null))).toBe('refused:log-unreadable');
    const masks = await connected(tailRig({ masker: { mask: (text: string) => text, ready: () => false } as never }));
    expect(errorOf(await page(masks.peer, null))).toBe('refused:masks-unavailable');
  });

  test('a row too big to carry stands in as a gap row that names it, so the walk steps over it', async () => {
    const stood = await connected(
      tailRig({}, reader => ({
        ...reader,
        before: async (...args) => {
          const answer = await reader.before(...args);
          return answer.ok
            ? {
                ok: true,
                value: {
                  ...answer.value,
                  rows: answer.value.rows.map(row =>
                    row.recordId === 'r2' ? { ...row, body: '', oversize: true as const } : row,
                  ),
                },
              }
            : answer;
        },
      })),
    );
    await stood.rig.writer.append(entry({ n: 1, body: JSON.stringify({ text: 'one' }) }));
    await stood.rig.writer.append(entry({ n: 2, body: JSON.stringify({ text: 'two' }) }));
    const answer = await page(stood.peer, null);
    expect(
      answer.ok &&
        answer.value.records.map(record => ({
          id: record.recordId,
          kind: record.kind,
          text: record.text,
          seq: record.seq,
        })),
    ).toEqual([
      { id: 'r1', kind: 'assistant-text', text: 'one', seq: 1 },
      { id: 'gap:too-large:r2', kind: 'turn', text: 'gap:too-large:r2', seq: 2 },
    ]);
  });
});

describe('the worst row through the store caps and the bus', () => {
  test('a body of the biggest size the writer takes, all quotes, is carried by a point read as a record and stands in as a gap row in a page', async () => {
    const rig = tailRig();
    const handle = {
      query: <R>(sql: string, params: readonly unknown[] = []) =>
        rig.db.raw.query(sql).all(...(params as never[])) as R[],
    } as never;
    for (const shape of ['page', 'read'] as const)
      rig.db[shape] = (async (sql: string, params: readonly unknown[] = []) => {
        try {
          return { ok: true, value: readRows(handle, sql, params, shape === 'page' ? 'page' : 'point') };
        } catch (error) {
          return { ok: false, error: (error as { failure: never }).failure };
        }
      }) as never;
    const worst = JSON.stringify({ text: '"'.repeat(65_520) });
    await rig.writer.append(entry({ n: 1, body: JSON.stringify({ text: 'one' }) }));
    await rig.writer.append(entry({ n: 2, body: worst }));
    await rig.writer.flush();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 2 });
    const { peer } = await connected(rig);
    const answer = await page(peer, null);
    // The page is the one row that cannot be carried, named; the walk goes on below it, so it never stops there for good.
    expect(answer.ok && answer.value.records.map(record => record.recordId)).toEqual(['gap:too-large:r2']);
    const next = await page(peer, { epoch: 1, seq: 2 });
    expect(next.ok && next.value.records.map(record => record.recordId)).toEqual(['r1']);
    const whole = await peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r2' });
    expect(whole.ok && whole.value.record?.text?.length).toBe(65_520);
  });
});

describe('tails.record: one whole record by id', () => {
  test('the stored words of an id, whole, for an ended ferret too; null for an id never stored', async () => {
    const { rig, peer } = await connected();
    rig.files.append(FILE, line('a', 'x'.repeat(300_000)) + line('b', 'short'));
    await attach(peer);
    await catchUp();
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    const found = await peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'b' });
    expect(found).toEqual({
      ok: true,
      value: { record: { recordId: 'b', epoch: 1, seq: 2, kind: 'assistant-text', text: 'short' } },
    });
    expect(await peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'nope' })).toEqual({
      ok: true,
      value: { record: null },
    });
  });

  test('a record whose stored text is a cut one says so: the original length, never read from the harness file', async () => {
    const { rig, peer } = await connected();
    await rig.writer.append(
      entry({
        n: 1,
        kind: 'tool-result',
        body: JSON.stringify({ text: 'head…tail', source: { via: 'transcript', offset: 0, length: 90_000 } }),
      }),
    );
    await rig.writer.flush();
    const found = await peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' });
    expect(found.ok && found.value).toMatchObject({ record: { text: 'head…tail' }, shortened: { length: 90_000 } });
    expect(rig.files.reads).toEqual([]);
  });

  test('a stored body that is not JSON has no source to name, and a reader that throws is an unreadable log', async () => {
    const odd = await connected();
    await odd.rig.writer.append(entry({ n: 1, body: 'not json at all' }));
    await odd.rig.writer.flush();
    const found = await odd.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' });
    expect(found.ok && found.value).toMatchObject({ record: { recordId: 'r1' } });
    expect(found.ok && found.value.shortened).toBeUndefined();
    const throws = await connected(
      tailRig({}, reader => ({ ...reader, byId: async () => Promise.reject(new Error('x')) })),
    );
    expect(errorOf(await throws.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' }))).toBe(
      'refused:log-unreadable',
    );
  });

  test('a record too big to carry, an unreadable log, bad requests and masks that are not ready are each said', async () => {
    const big = await connected(
      tailRig({}, reader => ({
        ...reader,
        byId: async (...args) => {
          const answer = await reader.byId(...args);
          return answer.ok && answer.value !== undefined
            ? { ok: true, value: { ...answer.value, body: '', oversize: true as const } }
            : answer;
        },
      })),
    );
    await big.rig.writer.append(entry({ n: 1 }));
    await big.rig.writer.flush();
    expect(errorOf(await big.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' }))).toBe(
      'refused:record-too-large',
    );
    const broken = await connected(
      tailRig({}, reader => ({
        ...reader,
        byId: async () => ({ ok: false, error: { kind: 'failed', message: 'x' } }),
      })),
    );
    expect(errorOf(await broken.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' }))).toBe(
      'refused:log-unreadable',
    );
    expect(errorOf(await broken.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: '' } as never))).toBe(
      'refused:bad-request',
    );
    const masks = await connected(tailRig({ masker: { mask: (text: string) => text, ready: () => false } as never }));
    expect(errorOf(await masks.peer.call(nextId(), 'tails.record', { ferretId: 'oak', recordId: 'r1' }))).toBe(
      'refused:masks-unavailable',
    );
  });
});
