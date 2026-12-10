import { afterAll, expect, test } from 'bun:test';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { ask, readerOf, write } from '../../../support/daemon/find-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

test('messages page by their key: 500 rows, no gap, no repeat, at most 100 a page whatever the limit', async () => {
  const ref = await rig.service().view('plugin-a').raise(ask(1), { requestId: 'c1' });
  const id = Number(ref.slice(1));
  for (let from = 1; from <= 500; from += 100)
    await write(
      rig,
      Array.from({ length: 100 }, (_, i) => ({
        sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, ?, ?, ?, ?)',
        params: [id, from + i, 'host', `m${from + i}`, '2026-12-08T00:00:00.000Z'],
      })),
    );
  const reader = readerOf(rig);
  const seqs: number[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await reader.child(ref, 'messages', { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    expect(page.rows.length).toBeLessThanOrEqual(100);
    seqs.push(...page.rows.map(row => (row as { seq: number }).seq));
    cursor = page.next ?? undefined;
    pages += 1;
  } while (cursor !== undefined);
  expect(pages).toBe(5);
  expect(seqs).toEqual(Array.from({ length: 500 }, (_, i) => i + 1));
});

test('tabs come a page at a time within a byte budget, in order', async () => {
  const body = (c: string) => c.repeat(30_000);
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(2, { tabs: ['a', 'b', 'c', 'd', 'e', 'f'].map(name => ({ name, body: body(name) })) }), {
      requestId: 'c2',
    });
  const reader = readerOf(rig, undefined, { pageBytes: 70_000 });
  const names: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await reader.child(ref, 'tabs', cursor === undefined ? {} : { cursor });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(70_000 + 31_000);
    names.push(...page.rows.map(row => (row as { tab: string }).tab));
    cursor = page.next ?? undefined;
    pages += 1;
  } while (cursor !== undefined);
  expect(names).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  expect(pages).toBeGreaterThanOrEqual(2);
});

test('versions page by their key, and an ask with no children answers an empty last page', async () => {
  const ref = await rig.service().view('plugin-a').raise(ask(3), { requestId: 'c3' });
  const page = await readerOf(rig).child(ref, 'versions', { limit: 1 });
  expect(page.rows).toHaveLength(1);
  expect((await readerOf(rig).child(ref, 'messages')).rows).toEqual([]);
  expect((await readerOf(rig).child(ref, 'messages')).next).toBeNull();
});

test('L1: the tab budget counts the masked, JSON-escaped bytes sent, and stops before the tab that would cross it', async () => {
  // A `"` is one byte raw and two escaped: four 30,000-quote tabs are 120 KB raw but 240 KB on the wire.
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(4, { tabs: ['a', 'b', 'c', 'd'].map(name => ({ name, body: '"'.repeat(30_000) })) }), {
      requestId: 'c4',
    });
  const reader = readerOf(rig, undefined, { pageBytes: 100_000 });
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await reader.child(ref, 'tabs', cursor === undefined ? {} : { cursor });
    expect(Buffer.byteLength(JSON.stringify(page.rows))).toBeLessThanOrEqual(100_000);
    names.push(...page.rows.map(row => (row as { tab: string }).tab));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  expect(names).toEqual(['a', 'b', 'c', 'd']);
});
