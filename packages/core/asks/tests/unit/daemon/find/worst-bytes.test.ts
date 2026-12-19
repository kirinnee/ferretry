import { afterAll, expect, test } from 'bun:test';
import { DB_LIMITS } from '@ferretry/kernel/worker-db';
import { type AskId, FIND_MAX_PAGE_BYTES } from '../../../../contract/v2/index.ts';
import {
  LIST_ROW_WORST_BYTES,
  LIST_ROWS_PER_READ,
  MESSAGES_PER_READ,
  VERSIONS_PER_READ,
} from '../../../../daemon/find/plans.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { ask, readerOf, seed, write } from '../../../support/daemon/find-rig.ts';

/**
 * H3 (rv2): the worker refuses a page read over 256 KiB of JSON BYTES (`too-large`), and a row carries the head of its `why`.
 * 2,048 characters are 6 KiB of JSON as CJK and 12 KiB as control characters (`\u0001` is six bytes), so a read is sized by
 * its worst-case bytes, never by its row count in characters.
 */
const CONTROL = `a${'\u0001'.repeat(2_046)}b`;
const CJK = '界'.repeat(2_048);

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

const refs = await seed(rig, 120, n => ({ why: n % 2 === 0 ? CONTROL : CJK, title: `Ask ${n}` }));
const lone = refs[0] as AskId;

const insertAt = (id: number, v: number, why: string) => ({
  sql: 'INSERT INTO ask_versions (ask_id, v, at, summary, content_json) VALUES (?, ?, ?, ?, ?)',
  params: [id, v, '2026-12-08T00:00:00.000Z', 'summary', JSON.stringify({ why })],
});

test('the default page, a limit of 50 and a word search of 120 worst-case asks all answer, each under the page cap', async () => {
  const reader = readerOf(rig);
  for (const query of [{}, { limit: 50 }, { search: 'Ask' }, { limit: 50, search: 'Ask', sort: 'at' as const }]) {
    const page = await reader.find('plugin-a', query);
    expect(page.rows.length).toBe(50);
    expect(bytes(page)).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
  }
});

test('a walk of the whole list reads every worst-case ask once', async () => {
  const reader = readerOf(rig);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await reader.find('plugin-a', { limit: 50, ...(cursor === undefined ? {} : { cursor }) });
    seen.push(...page.rows.map(row => row.id));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  expect(new Set(seen).size).toBe(120);
  expect(seen).toHaveLength(120);
});

test('fifty-five versions of a worst-case why page at 50 and then the rest', async () => {
  const id = Number(lone.slice(1));
  await write(
    rig,
    Array.from({ length: 55 }, (_, i) => insertAt(id, 100 + i, i % 2 === 0 ? CONTROL : CJK)),
  );
  const reader = readerOf(rig);
  const first = await reader.child(lone, 'versions', { limit: 50 });
  expect(first.rows).toHaveLength(50);
  expect(first.next).not.toBeNull();
  expect(bytes(first)).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
  const rest = await reader.child(lone, 'versions', { limit: 50, cursor: first.next as string });
  expect(rest.rows.length).toBeGreaterThan(0);
  expect(bytes(rest)).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
});

test('a hundred and one worst-case messages page by bytes, whole and in order', async () => {
  const ref = await rig.service().view('plugin-a').raise(ask(500), { requestId: 'wb-msgs' });
  const id = Number(ref.slice(1));
  for (let from = 1; from <= 101; from += 51)
    await write(
      rig,
      Array.from({ length: Math.min(51, 102 - from) }, (_, i) => ({
        sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, ?, ?, ?, ?)',
        params: [id, from + i, 'h'.repeat(128), (from + i) % 2 === 0 ? CONTROL : CJK, '2026-12-08T00:00:00.000Z'],
      })),
    );
  const reader = readerOf(rig);
  // The page is cut by its masked JSON bytes, so the hundred and one come as several pages: none over the cap, none missed.
  const seqs: number[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await reader.child(ref, 'messages', { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    expect(page.rows.length).toBeGreaterThan(0);
    expect(bytes(page)).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
    seqs.push(...page.rows.map(row => (row as { seq: number }).seq));
    cursor = page.next ?? undefined;
    pages += 1;
  } while (cursor !== undefined);
  expect(pages).toBeGreaterThan(1);
  expect(seqs).toEqual(Array.from({ length: 101 }, (_, i) => i + 1));
});

test('a since delta of 50 worst-case changed asks answers under the page cap', async () => {
  const reader = readerOf(rig);
  const base = (await reader.find('plugin-a', { limit: 1 })).version;
  await write(
    rig,
    [{ sql: "UPDATE counters SET value = value WHERE name = 'ask-id'" }],
    refs.slice(0, 50).map(id => ({ id })),
  );
  const delta = await reader.find('plugin-a', { since: base });
  expect(delta.reset).toBeUndefined();
  expect(delta.rows).toHaveLength(50);
  expect(bytes(delta)).toBeLessThanOrEqual(FIND_MAX_PAGE_BYTES);
});

test('the rows a statement reads are derived from worst-case bytes under the worker cap', () => {
  expect(LIST_ROWS_PER_READ).toBeLessThanOrEqual(15);
  expect(LIST_ROWS_PER_READ * LIST_ROW_WORST_BYTES).toBeLessThanOrEqual(DB_LIMITS.pageCapBytes);
  expect(MESSAGES_PER_READ * 6 * (2_048 + 128)).toBeLessThanOrEqual(DB_LIMITS.pageCapBytes);
  expect(VERSIONS_PER_READ * 6 * 2_048).toBeLessThanOrEqual(DB_LIMITS.pageCapBytes);
});
