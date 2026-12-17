import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import type { HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { LOG_PAGE_MAX_BYTES, LogPageSchema } from '../../../contract/index.ts';
import { registerReader } from '../../../daemon/reader/index.ts';

/**
 * The byte budget of `GET /v1/ferrets/:ferretId/log-page`, through the real route over a real (in-memory) harness
 * file: however big the records are, one answer stays under `LOG_PAGE_MAX_BYTES` once JSON-encoded, and the pages
 * walked back through `start` meet with no gap and no duplicate.
 */

const PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();

const userLine = (n: number, text: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `u-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: text },
  });

const resultLine = (n: number, output: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `r-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tool-${String(n)}`, content: output }] },
  });

/** One file made of these lines, as the harness would have written it. */
const readerOver = (lines: readonly string[]) => {
  const bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
  const file: HarnessTranscriptBytes = {
    format: 'claude',
    file: 'file-1',
    size: bytes.byteLength,
    mtimeMs: 1,
    read: async (offset, length) => bytes.slice(offset, offset + length),
    stat: async () => ({ size: bytes.byteLength, mtimeMs: 1 }),
    close: async () => {},
  };
  return registerReader({
    bytes: async () => file,
    transcripts: async () => ({
      harness: 'claude' as const,
      reader: { read: async () => [], follow: () => (async function* () {})(), find: async () => undefined },
    }),
    exists: async ferret => ferret === 'lead',
    codec: {
      tag: async input => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async (input, tag) =>
        Buffer.from(createHmac('sha256', 'k').update(input).digest()).equals(Buffer.from(tag)),
    },
    redactor: {
      redact: async text => text,
      batch: async work =>
        work({ text: async value => value, data: async value => JSON.parse(JSON.stringify(value)) as unknown }),
    },
    now: () => 0,
  }).routes;
};

const call = (query: Record<string, string> = {}) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
      text: async () => '',
    } as unknown as ApiRequest,
    params: new Map([['ferretId', 'lead']]),
  }) as never;

const read = async (routes: ReturnType<typeof readerOver>, query: Record<string, string>) => {
  const { body } = await routes[PAGE](call(query));
  return { body, page: LogPageSchema.parse(JSON.parse(body)) };
};

/** Every page from the newest back to byte 0, newest first. */
const walk = async (routes: ReturnType<typeof readerOver>, limit = '2000') => {
  const pages: { body: string; page: ReturnType<typeof LogPageSchema.parse> }[] = [];
  let before: string | undefined;
  for (let step = 0; step < 60; step += 1) {
    const one = await read(routes, before === undefined ? { limit } : { limit, before });
    pages.push(one);
    if (one.page.start === 0) break;
    before = String(one.page.start);
  }
  return pages;
};

const bytes = (text: string): number => Buffer.byteLength(text);

describe('the log page byte budget', () => {
  test('a transcript of big tool results is served in pages that each stay under the budget and meet exactly', async () => {
    // 30 records of ~100 KB each: 3 MB in all, far over one page, well under it per record.
    const lines = Array.from({ length: 30 }, (_, index) =>
      resultLine(index + 1, `${'x'.repeat(100_000)}#${String(index)}`),
    );
    const routes = readerOver(lines);

    const pages = await walk(routes);

    expect(pages.length).toBeGreaterThan(2);
    for (const { body } of pages) expect(bytes(body)).toBeLessThanOrEqual(LOG_PAGE_MAX_BYTES);
    // Newest first: each page's `end` is the byte the page before it (newer) began at, and no record repeats or is missing.
    const offsets = pages.flatMap(({ page }) => [...(page.offsets ?? [])].reverse()).reverse();
    expect(offsets).toHaveLength(30);
    expect(new Set(offsets).size).toBe(30);
    expect([...offsets].sort((a, b) => a - b)).toEqual(offsets);
    const joined = pages
      .map(({ page }) => page.log)
      .reverse()
      .join('\n');
    for (let index = 0; index < 30; index += 1) expect(joined).toContain(`#${String(index)}`);
    // The cut is a record boundary: each older page begins exactly where the newer one's first record does.
    for (const [index, { page }] of pages.entries()) {
      expect(page.start).toBe(page.offsets?.[0] as number);
      const newer = pages[index - 1];
      if (newer !== undefined) expect(newer.page.start).toBeGreaterThan(page.start);
    }
  });

  test('the byte bound wins over a count bound that has not been reached', async () => {
    const lines = Array.from({ length: 20 }, (_, index) =>
      resultLine(index + 1, `${'y'.repeat(200_000)}#${String(index)}`),
    );
    const { page } = await read(readerOver(lines), { limit: '2000' });
    expect(page.offsets?.length).toBeLessThan(20);
    expect(page.start).toBeGreaterThan(0);
  });

  test('the count bound still wins when it is hit first', async () => {
    const lines = Array.from({ length: 10 }, (_, index) => userLine(index + 1, `small ${String(index)}`));
    const { page } = await read(readerOver(lines), { limit: '3' });
    // A tail of exactly `limit` events leaves its possibly cut first record to the page before.
    expect(page.offsets).toHaveLength(2);
    expect(page.start).toBeGreaterThan(0);
    expect(page.truncated).toBeUndefined();
  });

  test('records whose raw bytes fit but whose rendering does not are cut again, by whole records', async () => {
    // One-character lines: raw they cost 3 bytes a line, rendered about 7 (indent and escaped newline).
    const many = Array.from({ length: 70_000 }, () => 'a').join('\n');
    const lines = Array.from({ length: 6 }, (_, index) => resultLine(index + 1, `${many}\n#${String(index)}`));
    const routes = readerOver(lines);

    const pages = await walk(routes);

    for (const { body } of pages) expect(bytes(body)).toBeLessThanOrEqual(LOG_PAGE_MAX_BYTES);
    const offsets = pages.flatMap(({ page }) => [...(page.offsets ?? [])]);
    expect(new Set(offsets).size).toBe(offsets.length);
    expect(pages.every(({ page }) => page.truncated === undefined)).toBe(true);
    expect(pages.length).toBeGreaterThan(2);
  });

  test('one record bigger than the budget is still served, its bodies cut and the page marked truncated', async () => {
    const lines = [
      userLine(1, 'before the big one'),
      resultLine(2, `${'z'.repeat(3_000_000)}#end`),
      userLine(3, 'after the big one'),
    ];
    const routes = readerOver(lines);

    const pages = await walk(routes);

    for (const { body } of pages) expect(bytes(body)).toBeLessThanOrEqual(LOG_PAGE_MAX_BYTES);
    const big = pages.find(({ page }) => page.truncated === true);
    expect(big).toBeDefined();
    expect(big?.page.log).toContain('[truncated:');
    expect(big?.page.offsets).toHaveLength(1);
    // The history before the big record is still reachable: it was left to the next older page, not lost.
    expect(pages.map(({ page }) => page.log).join('\n')).toContain('before the big one');
    expect(pages.at(-1)?.page.start).toBe(0);
  });

  test('a lone big record whose lines are all short is cut harder until it fits', async () => {
    const many = Array.from({ length: 400_000 }, () => 'a').join('\n');
    const { body, page } = await read(readerOver([resultLine(1, many)]), {});
    expect(bytes(body)).toBeLessThanOrEqual(LOG_PAGE_MAX_BYTES);
    expect(page.truncated).toBe(true);
    expect(page.start).toBe(0);
  });
});
