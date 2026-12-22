import { describe, expect, test } from 'bun:test';
import { MAX_RECORD_IMAGES, RecordAppSchema } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import { jsonBytes, pageOf, ROW_MAX_BYTES, rowOf } from '../../../../daemon/lib/tail/rows.ts';
import { record } from './support.ts';

const gap = (text: string | undefined, id = 'gap:reconnect:abc') => record(3, { recordId: id, kind: 'turn', text });

describe('rowOf', () => {
  test('every live or paged row carries its exact log version, including a gap', () => {
    expect(rowOf(record(1)).version).toEqual({ epoch: 1, seq: 1 });
    expect(pageOf([gap('gap:reconnect')], 1_000).rows[0]?.version).toEqual({ epoch: 1, seq: 3 });
  });
  test('a record is a row with its id, kind, words, tool and time', () => {
    const at = InstantSchema.parse('2026-12-20T10:00:00.000Z');
    const given = record(1, { kind: 'tool-call', tool: { name: 'Bash', id: 't1' }, at });

    expect(rowOf(given)).toEqual({
      id: 'r1',
      version: { epoch: 1, seq: 1 },
      kind: 'tool-call',
      text: 'words 1',
      tool: { name: 'Bash', id: 't1' },
      at,
    });
  });

  test('an error record is a row of its own kind with the words kept', () => {
    expect(rowOf(record(1, { kind: 'error', text: 'rate limit reached' }))).toStrictEqual({
      id: 'r1',
      version: { epoch: 1, seq: 1 },
      kind: 'error',
      text: 'rate limit reached',
    });
  });

  test('a note and every field of the row contract pass to the row as they are, and a failed or app result keeps both though its words are left out', () => {
    const place = { via: 'transcript' as const, identity: '0123456789abcdef', offset: 12, length: 80 };
    const app = { server: 's', tool: 't', resourceUri: 'ui://s/t', sha256: 'c'.repeat(64), bytes: 4 };
    expect(rowOf(record(1, { kind: 'note', text: '/clear', by: 'command', source: place }))).toStrictEqual({
      id: 'r1',
      version: { epoch: 1, seq: 1 },
      kind: 'note',
      text: '/clear',
      by: 'command',
      source: place,
    });
    expect(rowOf(record(2, { kind: 'user', text: undefined, images: ['image/png'], clipped: 900 }))).toStrictEqual({
      id: 'r2',
      version: { epoch: 1, seq: 2 },
      kind: 'user',
      images: ['image/png'],
      clippedFrom: 900,
    });
    expect(rowOf(record(3, { kind: 'tool-result', text: 'boom', failed: true, app }))).toStrictEqual({
      id: 'r3',
      version: { epoch: 1, seq: 3 },
      kind: 'tool-result',
      text: 'boom',
      failed: true,
      app,
    });
  });

  test('a record without words, tool or time has none of those keys', () => {
    expect(rowOf(record(1, { text: undefined }))).toStrictEqual({
      id: 'r1',
      version: { epoch: 1, seq: 1 },
      kind: 'assistant-text',
    });
  });

  test('a short tool result carries all its words', () => {
    const at = InstantSchema.parse('2026-12-20T10:00:00.000Z');
    const result = record(2, { kind: 'tool-result', text: 'é'.repeat(500), tool: { name: 'Bash', id: 't1' }, at });

    expect(rowOf(result)).toStrictEqual({
      id: 'r2',
      version: { epoch: 1, seq: 2 },
      kind: 'tool-result',
      tool: { name: 'Bash', id: 't1' },
      at,
      text: 'é'.repeat(500),
    });
    expect(rowOf(record(2, { kind: 'tool-result', text: '' }))).toStrictEqual({
      id: 'r2',
      version: { epoch: 1, seq: 2 },
      kind: 'tool-result',
      text: '',
    });
  });

  test('a long result keeps a 2 KiB UTF-8 preview and counts only the omitted bytes', () => {
    const text = '😀'.repeat(1_000);
    const row = rowOf(record(2, { kind: 'tool-result', text }));
    expect(row.text).toBe('😀'.repeat(512));
    expect(row.omitted).toBe(4_000 - 2_048);
    expect(row.clipped).toBeUndefined();
  });

  test('a preview boundary never cuts a UTF-8 code point', () => {
    const row = rowOf(record(2, { kind: 'tool-result', text: 'a'.repeat(2_047) + '😀tail' }));
    expect(row.text).toBe('a'.repeat(2_047));
    expect(row.omitted).toBe(8);
  });

  test('a smaller page counts every byte omitted after the preview is clipped again', () => {
    const text = '😀'.repeat(1_000);
    const row = rowOf(record(2, { kind: 'tool-result', text }), 300);
    expect(jsonBytes(row)).toBeLessThanOrEqual(300);
    expect(row.omitted).toBe(new TextEncoder().encode(text).length - new TextEncoder().encode(String(row.text)).length);
  });

  test('a tool result with no body at all has nothing omitted', () => {
    expect(rowOf(record(2, { kind: 'tool-result', text: undefined }))).toStrictEqual({
      id: 'r2',
      version: { epoch: 1, seq: 2 },
      kind: 'tool-result',
    });
  });

  test('a tool call keeps its words, clipped like any other row', () => {
    const call = record(1, {
      kind: 'tool-call',
      text: 'a'.repeat(ROW_MAX_BYTES * 2),
      tool: { name: 'Bash', id: 't1' },
    });

    expect(rowOf(call)).toMatchObject({ kind: 'tool-call', clipped: true });
    expect(String(rowOf(call).text).length).toBeGreaterThan(ROW_MAX_BYTES / 2);
    expect(rowOf(record(1, { kind: 'tool-call' })).text).toBe('words 1');
  });

  test('missing records are a gap row that says why, and what stands in for them', () => {
    expect(rowOf(gap('gap:reconnect'))).toEqual({
      id: 'gap:reconnect:abc',
      version: { epoch: 1, seq: 3 },
      kind: 'gap',
      reason: 'reconnect',
    });
    expect(rowOf(gap('gap:too-large:r9', 'gap:too-large:abc'))).toEqual({
      id: 'gap:too-large:abc',
      version: { epoch: 1, seq: 3 },
      kind: 'gap',
      reason: 'too-large',
      filledBy: 'r9',
    });
  });

  test('a gap stays a gap whatever sentence the tail gave it as its words: the id and the kind say it, never a token in the text', () => {
    const said = gap('the end of the earlier transcript could not be read', 'gap:source-rotated:0f3a');
    expect(rowOf(said)).toEqual({
      id: 'gap:source-rotated:0f3a',
      version: { epoch: 1, seq: 3 },
      kind: 'gap',
      reason: 'source-rotated',
    });
    expect(rowOf(gap(undefined, 'gap:reconnect:abc'))).toEqual({
      id: 'gap:reconnect:abc',
      version: { epoch: 1, seq: 3 },
      kind: 'gap',
      reason: 'reconnect',
    });
  });

  test('a turn record is a gap only when its kind and the tail’s own id say so', () => {
    expect(rowOf(gap('gap:reconnect', 'gap:unheard-of:abc')).kind).toBe('turn');
    expect(rowOf(gap('gap:reconnect', 'gap:reconnect')).kind).toBe('turn');
    expect(rowOf(record(1, { kind: 'turn', text: 'gap:reconnect' })).kind).toBe('turn');
    expect(rowOf(record(1, { recordId: 'gap:reconnect:abc', text: 'gap:reconnect' })).kind).toBe('assistant-text');
  });

  test('a long row keeps the start of its words, within the bound, and says it was clipped', () => {
    const row = rowOf(record(1, { text: 'a'.repeat(ROW_MAX_BYTES * 2) }));

    expect(row.clipped).toBe(true);
    expect(jsonBytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES);
    expect(String(row.text).length).toBeGreaterThan(ROW_MAX_BYTES / 2);
  });

  test('clipping never leaves half of a surrogate pair', () => {
    for (let maxBytes = 90; maxBytes < 110; maxBytes += 1) {
      const row = rowOf(record(1, { text: '😀'.repeat(200) }), maxBytes);

      expect(jsonBytes(row)).toBeLessThanOrEqual(maxBytes);
      expect(String(row.text)).not.toMatch(/[\uD800-\uDBFF]$/u);
    }
  });

  test('a bound smaller than the row without words empties the words and stops', () => {
    expect(rowOf(record(1), 10)).toMatchObject({ text: '', clipped: true });
  });

  test('a long row with no words is left as it is', () => {
    const tool = { name: 'x'.repeat(100), id: 't' };

    expect(rowOf(record(1, { text: undefined, tool }), 10)).toStrictEqual({
      id: 'r1',
      version: { epoch: 1, seq: 1 },
      kind: 'assistant-text',
      tool,
    });
  });
});

describe('pageOf', () => {
  test('one row per record id, keeping the first place', () => {
    const page = pageOf([record(1), record(2), record(3, { recordId: 'r1', text: 'again' })], 10_000);

    expect(page.rows.map(row => row.id)).toEqual(['r1', 'r2']);
    expect(page.rows[0]?.text).toBe('words 1');
    expect(page.whole).toBe(true);
  });

  test('keeps the newest rows that fit, oldest first, and says the page is not whole', () => {
    const records = [record(1), record(2), record(3)];
    const two = jsonBytes([rowOf(record(2)), rowOf(record(3))]);

    const page = pageOf(records, two);

    expect(page.rows.map(row => row.id)).toEqual(['r2', 'r3']);
    expect(page.whole).toBe(false);
    expect(jsonBytes([...page.rows])).toBeLessThanOrEqual(two);
    expect(pageOf(records, two - 1).rows.map(row => row.id)).toEqual(['r3']);
  });

  test('ten results of 1 MiB each leave the whole conversation in the page', () => {
    const records = Array.from({ length: 10 }, (_, i) => [
      record(2 * i + 1, { kind: 'tool-call', text: 'ls', tool: { name: 'Bash', id: 't' + i } }),
      record(2 * i + 2, { kind: 'tool-result', text: 'x'.repeat(1024 * 1024), tool: { name: 'Bash', id: 't' + i } }),
    ]).flat();

    const page = pageOf(records, 64 * 1024);

    expect(page.whole).toBe(true);
    expect(page.rows).toHaveLength(20);
    expect(page.rows.filter(row => row.kind === 'tool-result').every(row => row.omitted === 1024 * 1024 - 2_048)).toBe(
      true,
    );
    expect(jsonBytes([...page.rows])).toBeLessThan(32 * 1024);
  });

  test('the newest row always fits, clipped if it must be', () => {
    const page = pageOf([record(1, { text: 'a'.repeat(1_000) })], 200);

    expect(page.rows).toHaveLength(1);
    expect(jsonBytes([...page.rows])).toBeLessThanOrEqual(200);
  });
});

describe('the biggest possible row', () => {
  test('with every field at its limit and the worst characters, it still fits one sync frame even when carried escaped twice', () => {
    // Control characters are the worst to carry: 6 bytes each as JSON, and a backslash more when escaped again.
    const hostile = (length: number): string => '\u0001'.repeat(length);
    const app = {
      server: hostile(200),
      tool: hostile(200),
      resourceUri: `ui://${hostile(1995)}`,
      sha256: 'f'.repeat(64),
      serverDigest: hostile(128),
      bytes: Number.MAX_SAFE_INTEGER,
      csp: { connectDomains: Array.from({ length: 64 }, () => 'c'.repeat(300)) },
      prefersBorder: true,
    };
    const parsed = RecordAppSchema.parse(app);
    expect(parsed.csp).toBeUndefined();
    const images = Array.from({ length: MAX_RECORD_IMAGES }, () => `image/${'x'.repeat(33)}`);
    for (const kind of ['tool-result', 'tool-call'] as const) {
      const row = rowOf(
        record(1, {
          kind,
          text: hostile(40_000),
          tool: { name: hostile(200), id: hostile(200) },
          by: 'harness',
          source: {
            via: 'transcript',
            identity: 'f'.repeat(16),
            offset: Number.MAX_SAFE_INTEGER,
            length: Number.MAX_SAFE_INTEGER,
          },
          clipped: Number.MAX_SAFE_INTEGER,
          images,
          failed: true,
          app: parsed,
          sent: { key: 'k'.repeat(256), via: 'protocol-echo' },
        }),
      );
      const carried = JSON.stringify(JSON.stringify(row));
      // The socket frame limit (`SOCKET_MAX_FRAME_BYTES`, kernel/contract/socket.ts) is 64 KiB. It is written out here: importing the kernel's contract barrel
      // from this file changes what the app tests that run after it see (the fork panel and the Leaflet loader failed).
      expect(new TextEncoder().encode(carried).length).toBeLessThanOrEqual(64 * 1024);
    }
  });
});

describe('the send proof is for the daemon only', () => {
  const sent = { key: 'send-secret-ish-key', via: 'transcript' } as const;

  test('a row, a page of rows and the whole record leave `sent` out: no device ever gets it', () => {
    const given = record(1, { kind: 'user', text: 'hi', sent });
    expect(rowOf(given)).toStrictEqual({ id: 'r1', version: { epoch: 1, seq: 1 }, kind: 'user', text: 'hi' });
    const page = pageOf([given, record(2, { kind: 'user', text: 'again', sent })], 1 << 20);
    expect(JSON.stringify(page)).not.toContain('send-secret-ish-key');
    expect(JSON.stringify(page)).not.toContain('sent');
    expect(JSON.stringify(rowOf(given, 10))).not.toContain(sent.key);
  });
});
