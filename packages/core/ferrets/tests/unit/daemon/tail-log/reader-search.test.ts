import { describe, expect, test } from 'bun:test';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { createTailLogReader, searchNeedle } from '../../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../../daemon/lib/tail-log/writer.ts';
import { clock, entry, ferret, sqliteDouble } from './support.ts';

type Kind = 'assistant-text' | 'tool-call' | 'tool-result' | 'user' | 'turn' | 'error' | 'note';
interface Row {
  readonly text: string;
  readonly kind?: Kind;
  readonly ferret?: string;
  /** Pads the body to about this many bytes. */
  readonly bytes?: number;
}

/** A log of `rows` for oak (and any other ferret a row names), appended in order: row n is version (epoch 1, seq n of its ferret). */
async function logOf(rows: readonly Row[]) {
  const db = sqliteDouble();
  const writer = createTailLogWriter({ db, clock: clock(), limits: { events: 100, bytes: 1 << 30, delayMs: 100 } });
  const writes: Promise<unknown>[] = [];
  rows.forEach((row, index) => {
    const pad = row.bytes === undefined ? '' : 'x'.repeat(Math.max(0, row.bytes - row.text.length - 20));
    writes.push(
      writer.append(
        entry({
          n: index + 1,
          ferret: ferret(row.ferret ?? 'oak'),
          kind: row.kind ?? 'assistant-text',
          body: JSON.stringify({ text: row.text + pad }),
        }),
      ),
    );
  });
  await writer.flush();
  await Promise.all(writes);
  return { db, writer, reader: createTailLogReader(db) };
}
const ALL = ['user', 'assistant-text', 'tool-call', 'tool-result'] as const;
const ids = (rows: readonly { readonly recordId: string }[]): string[] => rows.map(row => row.recordId);

describe('the tail log reader: search', () => {
  test('rows that may hold the words come back NEWEST first', async () => {
    const { reader } = await logOf([
      { text: 'alpha one' },
      { text: 'beta' },
      { text: 'alpha two' },
      { text: 'alpha three' },
    ]);
    const found = await reader.search(ferret('oak'), { text: 'alpha', kinds: ALL, before: undefined });
    if (!found.ok) throw new Error('refused');
    expect(ids(found.value.rows)).toEqual(['r4', 'r3', 'r1']);
    expect(found.value.more).toBeNull();
    expect(found.value.scanned).toBe(4);
  });

  test('the prefilter never drops a row the daemon matcher accepts: ASCII and non-ASCII case pairs', async () => {
    // The Conversation daemon's matcher (`searchPattern`): case-insensitive per code unit, no Unicode fold of ASCII letters.
    const matcher = (query: string) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'i');
    const pairs: readonly (readonly [stored: string, query: string])[] = [
      ['Kernel panic', 'kernel'],
      ['\u212Aernel panic', 'kernel'],
      ['une ÉCOLE ici', 'école'],
      ['une école ici', 'ÉCOLE'],
      ['CAFÉ crème', 'café'],
      ['STRASSE', 'straße'],
      ['σοφος and Σοφος', 'ΣΟΦΟΣ'],
      ['the \u017Ftone', 'stone'],
      ['İstanbul', 'istanbul'],
      ['ÀÉÎÕÜ words', 'àéîõü'],
      ['say "Hello" \\ there', '"hello" \\'],
    ];
    const { reader } = await logOf(pairs.map(([text]) => ({ text })));
    for (const [index, [stored, query]] of pairs.entries()) {
      const accepted = matcher(query).test(stored);
      const found = await reader.search(ferret('oak'), { text: query, kinds: ALL, before: undefined });
      if (!found.ok) throw new Error('refused');
      const kept = ids(found.value.rows).includes(`r${String(index + 1)}`);
      // Accepted by the matcher => kept by the prefilter (it may keep more, never fewer).
      expect([stored, query, accepted ? kept : true]).toEqual([stored, query, true]);
    }
  });

  test('a mask in the query never reaches the prefilter: a row stored raw is found by the words as they are SHOWN', async () => {
    // Stored raw; API_KEY was registered afterwards, so Vault's own mask shows `before [redacted:API_KEY] after`. The raw body holds no mask; a mask-only query narrows nothing (it widens, it may keep other rows).
    const value = 'sk-live-77aa-zq';
    const raw = `before ${value} after`;
    const redaction = new FakeRedaction(new Map([['API_KEY' as SecretName, value]]));
    const masked = async (text: string): Promise<string> => await redaction.read(scope => scope.text(text));
    const shown = await masked(raw);
    expect(shown).toBe('before [redacted:API_KEY] after');
    const { reader } = await logOf([{ text: raw }, { text: 'unrelated items[0] is here' }]);
    const search = async (text: string) => {
      const found = await reader.search(ferret('oak'), { text, kinds: ALL, before: undefined });
      if (!found.ok) throw new Error('refused');
      return found.value.rows;
    };
    for (const query of [
      'before [redacted:API_KEY] after',
      '[redacted:API_KEY]',
      '[redacted:API',
      'API_KEY] after',
      'before ******** after',
    ])
      expect([query, ids(await search(query)).includes('r1')]).toEqual([query, true]);
    // The caller masks a row BEFORE it matches: the value itself finds nothing once masked, and what comes back shows no value.
    const hits = await Promise.all((await search(value)).map(async row => await masked(row.body)));
    expect(hits.filter(text => text.toLowerCase().includes(value))).toEqual([]);
    // An ordinary bracket still narrows by its longest run, and still finds its row.
    expect(searchNeedle('items[0] is')).toBe('items');
    expect(ids(await search('items[0] is'))).toEqual(['r2']);
    expect(ids(await search('items[0'))).toEqual(['r2']);
    expect(ids(await search('items'))).toEqual(['r2']);
    // Only unmasked text narrows.
    expect(searchNeedle('before ******** after')).toBe('before ');
    expect(searchNeedle('[redacted:API_KEY]')).toBeUndefined();
    expect(searchNeedle('API_KEY] after')).toBe(' after');
    expect(searchNeedle('[redacted:API')).toBeUndefined();
    expect(searchNeedle('plain words')).toBe('plain words');
  });

  test('it is case-insensitive, both ways', async () => {
    const { reader } = await logOf([{ text: 'Deploy FAILED today' }, { text: 'all fine' }]);
    for (const text of ['failed', 'FAILED', 'dEpLoY'] as const) {
      const found = await reader.search(ferret('oak'), { text, kinds: ALL, before: undefined });
      expect([text, found.ok && ids(found.value.rows)]).toEqual([text, ['r1']]);
    }
  });

  test('a query with a quote, a backslash or a newline finds the row that holds it (the body is JSON text)', async () => {
    const { reader } = await logOf([
      { text: 'he said "stop" now' },
      { text: 'path C:\\temp\\x' },
      { text: 'line one\nline two' },
      { text: 'plain' },
    ]);
    const ask = async (text: string) => {
      const found = await reader.search(ferret('oak'), { text, kinds: ALL, before: undefined });
      return found.ok ? ids(found.value.rows) : 'refused';
    };
    expect(await ask('"stop"')).toEqual(['r1']);
    expect(await ask('C:\\temp')).toEqual(['r2']);
    expect(await ask('one\nline')).toEqual(['r3']);
  });

  test('a query with letters beyond ASCII still finds its row: the prefilter uses its ASCII run, or none', async () => {
    const { reader } = await logOf([{ text: 'Grüße aus Zürich' }, { text: 'zurich only' }, { text: '日本語のテスト' }]);
    const ask = async (text: string) => {
      const found = await reader.search(ferret('oak'), { text, kinds: ALL, before: undefined });
      return found.ok ? ids(found.value.rows) : 'refused';
    };
    expect(await ask('Zürich')).toContain('r1');
    expect(await ask('GRÜSSE')).not.toBe('refused');
    expect(await ask('日本語')).toContain('r3');
  });

  test('only the kinds asked for are looked through, and only this ferret', async () => {
    const { reader } = await logOf([
      { text: 'needle user', kind: 'user' },
      { text: 'needle agent', kind: 'assistant-text' },
      { text: 'needle call', kind: 'tool-call' },
      { text: 'needle result', kind: 'tool-result' },
      { text: 'needle turn', kind: 'turn' },
      { text: 'needle elm', ferret: 'elm' },
    ]);
    const ask = async (kinds: readonly ('user' | 'assistant-text' | 'tool-call' | 'tool-result')[]) => {
      const found = await reader.search(ferret('oak'), { text: 'needle', kinds, before: undefined });
      return found.ok ? ids(found.value.rows) : 'refused';
    };
    expect(await ask(['user'])).toEqual(['r1']);
    expect(await ask(['assistant-text'])).toEqual(['r2']);
    expect(await ask(['user', 'assistant-text'])).toEqual(['r2', 'r1']);
    expect(await ask(['tool-call', 'tool-result'])).toEqual(['r4', 'r3']);
    expect(await ask(ALL)).toEqual(['r4', 'r3', 'r2', 'r1']);
  });

  test('`before` starts the look below a version: the next page takes up where the last one stopped', async () => {
    const { reader } = await logOf([{ text: 'hit a' }, { text: 'hit b' }, { text: 'hit c' }, { text: 'hit d' }]);
    const found = await reader.search(ferret('oak'), {
      text: 'hit',
      kinds: ALL,
      before: { epoch: 1, seq: 3 },
    });
    expect(found.ok && ids(found.value.rows)).toEqual(['r2', 'r1']);
  });

  test('a look stops at 2,000 rows and says where the next one starts', async () => {
    const rows: Row[] = Array.from({ length: 2_100 }, (_, i) => ({ text: i % 700 === 0 ? 'needle' : `row ${i}` }));
    const { reader } = await logOf(rows);
    const first = await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: undefined });
    if (!first.ok) throw new Error('refused');
    expect(first.value.scanned).toBe(2_000);
    // rows 2100..101 were looked through: the needle sits at i = 0, 700, 1400, 2100-ish (i % 700 === 0 → 0, 700, 1400)
    expect(ids(first.value.rows)).toEqual(['r1401', 'r701']);
    expect(first.value.more).toEqual({ epoch: 1, seq: 101 });
    const second = await reader.search(ferret('oak'), {
      text: 'needle',
      kinds: ALL,
      before: first.value.more ?? undefined,
    });
    if (!second.ok) throw new Error('refused');
    expect(ids(second.value.rows)).toEqual(['r1']);
    expect(second.value.more).toBeNull();
    expect(second.value.scanned).toBe(100);
  });

  test('a look stops at 8 MiB of bodies, whichever comes first, and always takes at least one row', async () => {
    // 100 rows of about 100 KiB: eight MiB is about 82 of them.
    const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({
      text: i % 10 === 0 ? 'needle' : `row ${i}`,
      bytes: 100 * 1024,
    }));
    const { reader } = await logOf(rows);
    const first = await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: undefined });
    if (!first.ok) throw new Error('refused');
    expect(first.value.scanned).toBeLessThan(100);
    expect(first.value.scanned).toBeGreaterThan(70);
    expect(first.value.more).not.toBeNull();
    const walked: string[] = [...ids(first.value.rows)];
    let more = first.value.more;
    while (more !== null) {
      const next = await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: more });
      if (!next.ok) throw new Error('refused');
      walked.push(...ids(next.value.rows));
      more = next.value.more;
    }
    expect(walked).toEqual(['r91', 'r81', 'r71', 'r61', 'r51', 'r41', 'r31', 'r21', 'r11', 'r1']);
  });

  test('a look never goes past 8 MiB of bodies: the row that would cross the bound is the next look’s', async () => {
    // 80 rows of 128 KiB less 9 bytes: sixty-four of them are 8 MiB less 576 bytes; the sixty-fifth would cross.
    const { reader } = await logOf(Array.from({ length: 80 }, (_, i) => ({ text: `needle ${i}`, bytes: 128 * 1024 })));
    const found = await reader.search(ferret('oak'), { text: 'absent', kinds: ALL, before: undefined });
    if (!found.ok) throw new Error('refused');
    expect(found.value.scanned).toBe(64);
    expect(found.value.more).toEqual({ epoch: 1, seq: 17 });
  });

  test('a look keeps at most 50 hits and says where the next one starts, below the last hit it gave', async () => {
    const { reader } = await logOf(Array.from({ length: 120 }, (_, i) => ({ text: `needle ${i}` })));
    const first = await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: undefined });
    if (!first.ok) throw new Error('refused');
    expect(first.value.rows).toHaveLength(50);
    expect(first.value.rows[0]?.recordId).toBe('r120');
    expect(first.value.rows.at(-1)?.recordId).toBe('r71');
    expect(first.value.more).toEqual({ epoch: 1, seq: 71 });
    expect(first.value.scanned).toBe(50);
  });

  test('when the store makes the page smaller (halving), `more` is the oldest row GIVEN, so nothing is skipped', async () => {
    const { db } = await logOf(Array.from({ length: 6 }, (_, i) => ({ text: `needle ${i}`, bytes: 100 * 1024 })));
    // A store that will not carry more than 3 rows (about 300 KiB) in one answer.
    const real = db.page;
    let refused = 0;
    const limited = createTailLogReader({
      read: db.read,
      page: async <Row>(sql: string, params: readonly unknown[] = []) => {
        const answer = await real<Row>(sql, params);
        if (answer.ok && answer.value.length > 3) {
          refused += 1;
          return { ok: false, error: { kind: 'too-large' } } as never;
        }
        return answer;
      },
    });
    const first = await limited.search(ferret('oak'), { text: 'needle', kinds: ALL, before: undefined });
    if (!first.ok) throw new Error('refused');
    expect(refused).toBeGreaterThan(0);
    expect(ids(first.value.rows)).toEqual(['r6', 'r5', 'r4']);
    expect(first.value.more).toEqual({ epoch: 1, seq: 4 });
    const second = await limited.search(ferret('oak'), {
      text: 'needle',
      kinds: ALL,
      before: first.value.more ?? undefined,
    });
    expect(second.ok && ids(second.value.rows)).toEqual(['r3', 'r2', 'r1']);
    expect(second.ok && second.value.more).toBeNull();
  });

  test('rows of another format are not looked through', async () => {
    const { reader, db } = await logOf([{ text: 'needle old' }, { text: 'needle new' }]);
    db.raw.run('UPDATE tail_view SET format = 1');
    const found = await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: undefined });
    expect(found.ok && found.value).toEqual({ rows: [], more: null, scanned: 0 });
  });

  test('a ferret with no rows finds nothing', async () => {
    const { reader } = await logOf([{ text: 'needle' }]);
    const found = await reader.search(ferret('elm'), { text: 'needle', kinds: ALL, before: undefined });
    expect(found.ok && found.value).toEqual({ rows: [], more: null, scanned: 0 });
  });

  test('every statement it runs is answered by a range of the (ferret, epoch, v) index: no table scan', async () => {
    const { reader, db } = await logOf([{ text: 'needle' }, { text: 'hay' }]);
    db.askedWith.length = 0;
    await reader.search(ferret('oak'), { text: 'needle', kinds: ALL, before: { epoch: 1, seq: 3 } });
    expect(db.askedWith.length).toBeGreaterThan(0);
    for (const { sql, params } of db.askedWith) {
      const plan = db.raw.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as { detail: string }[];
      const text = plan.map(step => step.detail).join(' | ');
      expect([sql.slice(0, 60), /SCAN tail_log/u.test(text)]).toEqual([sql.slice(0, 60), false]);
      expect(text).toMatch(/sqlite_autoindex_tail_log|tail_log_/u);
    }
  });
});
