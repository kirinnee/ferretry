import { afterAll, expect, test } from 'bun:test';
import { type AskRef, AskQueryError, FIND_MAX_PAGE_BYTES } from '../../../../contract/v2/index.ts';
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

/** The whole body of one tab, read back page by page through `child(tabs)`: every page's JSON is checked against the contract cap. */
async function readTab(ref: AskRef, name: string, reader = readerOf(rig)): Promise<{ body: string; pages: number }> {
  let body = '';
  let pages = 0;
  let cursor: string | undefined;
  do {
    const page = await reader.child(ref, 'tabs', cursor === undefined ? {} : { cursor });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
    for (const row of page.rows as { tab: string; body: string; offset?: number }[]) {
      expect(row.tab).toBe(name);
      // Each part starts where the last one ended.
      expect(row.offset ?? 0).toBe(body.length);
      body += row.body;
    }
    cursor = page.next ?? undefined;
    pages += 1;
  } while (cursor !== undefined);
  return { body, pages };
}

test('M1: one 200,000-character tab of CJK text is several pages, each within the cap, and joins back whole', async () => {
  const text = '界'.repeat(200_000);
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(5, { tabs: [{ name: 'log', body: text }] }), { requestId: 'c5' });
  const read = await readTab(ref, 'log');
  expect(read.body).toBe(text);
  expect(read.pages).toBeGreaterThanOrEqual(3);
});

test('M1: one 200,000-character tab of control characters (1.2 MB of JSON) is readable, never a permanent too-large', async () => {
  const text = '\u0001'.repeat(200_000);
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(6, { tabs: [{ name: 'ansi', body: text }] }), { requestId: 'c6' });
  const read = await readTab(ref, 'ansi');
  expect(read.body).toBe(text);
  expect(read.pages).toBeGreaterThanOrEqual(6);
});

test('M1: astral characters are never split across parts, and a vault value across a cut is still masked', async () => {
  const secret = 'sk-live-0123456789abcdef';
  // The secret sits where the first cut falls (a part holds about 42,000 six-byte characters).
  const text = `${'😀'.repeat(60_000)}${secret}${'\u0001'.repeat(60_000)}`;
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(7, { tabs: [{ name: 'mix', body: text }] }), { requestId: 'c7' });
  const read = await readTab(ref, 'mix');
  expect(read.body).toBe(text.replace(secret, '[masked]'));
  expect(read.body).not.toContain(secret);
  expect(read.body).not.toContain('\ud83d\u0000');
});

test('a cursor that is not a tabs cursor is refused as a query error', async () => {
  const ref = await rig.service().view('plugin-a').raise(ask(8), { requestId: 'c8' });
  const err = await readerOf(rig)
    .child(ref, 'tabs', { cursor: 'not-a-cursor' })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AskQueryError);
});

test('H1: a 200,000-character tab is read through the scope’s textAsync, and through an unbounded text when a scope has none', async () => {
  const text = `${'x'.repeat(100_000)}sk-live-0123456789abcdef${'y'.repeat(99_900)}`;
  const ref = await rig
    .service()
    .view('plugin-a')
    .raise(ask(18, { tabs: [{ name: 'big', body: text }] }), { requestId: 'c-h1' });
  const masked = text.replace('sk-live-0123456789abcdef', '[masked]');
  // The Vault-like scope refuses a synchronous text over 64 KiB: only `textAsync` can serve this tab.
  expect((await readTab(ref, 'big')).body).toBe(masked);
  // A provider without `textAsync` has an unbounded `text` (the contract says so): it is used whole, never cut into chunks.
  const bare = readerOf(rig, {
    read: async fn => await fn({ text: (s: string) => s.split('sk-live-0123456789abcdef').join('[masked]') } as never),
  });
  expect((await readTab(ref, 'big', bare)).body).toBe(masked);
});
