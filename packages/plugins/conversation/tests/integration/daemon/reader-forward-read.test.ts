import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  type FerretId,
  type HarnessTranscriptBytes,
  HarnessTranscriptReplaced,
  type TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { memoryHeldStore, type PluginClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import { chatReadApi } from '../../../app/chat/chat-reads.ts';
import { startChatRefresh } from '../../../app/chat/chat-refresh.ts';
import { registerReader } from '../../../daemon/reader/index.ts';
import { ferretSummary } from '../../support/app/ferret-view.ts';

/**
 * The forward read of `log-page` (`?from=<byte>` with no `before`): every WHOLE record after a byte, and `end`, the byte
 * after the last whole record — the cursor the next forward read starts at. Through the real routes, over a harness file
 * that GROWS (and can be replaced), with one fixture secret masked by a read-scoped redactor.
 */

const SECRET = 'hunter2';
const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();

const user = (n: number, text: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `u-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: text },
  });

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The harness's file: bytes that are appended to, and replaced as a whole by a new one. */
class Disk {
  #bytes = new Uint8Array();
  #token = 'file-1';
  #generation = 0;
  offers = true;
  /** Run once, right after the next stat answered: the harness writing between a read's locate and its tail read. */
  afterNextStat: (() => void) | undefined;

  /** Whole records, each with its line feed. */
  append(...lines: readonly string[]): void {
    this.append_raw(lines.map(line => `${line}\n`).join(''));
  }

  /** Raw bytes: a record the harness is still writing has no line feed yet. */
  append_raw(text: string): void {
    const added = encode(text);
    const next = new Uint8Array(this.#bytes.byteLength + added.byteLength);
    next.set(this.#bytes);
    next.set(added, this.#bytes.byteLength);
    this.#bytes = next;
  }

  /** A new file replaces the old one: its token changes and the old handle rejects. */
  replace(...lines: readonly string[]): void {
    this.#generation += 1;
    this.#token = `file-${String(this.#generation + 1)}`;
    this.#bytes = new Uint8Array();
    this.append(...lines);
  }

  get size(): number {
    return this.#bytes.byteLength;
  }

  readonly open = async (): Promise<HarnessTranscriptBytes | undefined | 'unsupported'> => {
    if (!this.offers) return 'unsupported';
    const generation = this.#generation;
    const token = this.#token;
    const still = (): boolean => this.#generation === generation;
    return {
      format: 'claude',
      file: token,
      size: this.#bytes.byteLength,
      mtimeMs: 1,
      read: async (offset, length) => {
        if (!still()) throw new HarnessTranscriptReplaced();
        return this.#bytes.slice(offset, offset + length);
      },
      stat: async () => {
        const answer = still() ? { size: this.#bytes.byteLength, mtimeMs: 1 } : undefined;
        const hook = this.afterNextStat;
        this.afterNextStat = undefined;
        hook?.();
        return answer;
      },
      close: async () => undefined,
    };
  };
}

const mask = (text: string): string => text.replaceAll(SECRET, '[redacted]');

const entries: TranscriptEntry[] = [
  { id: 'e1', at: '2026-02-01T09:00:01.000Z' as Instant, role: 'user', text: 'entries one' },
  { id: 'e2', at: '2026-02-01T09:00:02.000Z' as Instant, role: 'assistant', text: 'entries two' },
  { id: 'e3', at: '2026-02-01T09:00:03.000Z' as Instant, role: 'user', text: `entries three ${SECRET}` },
];

const reader = (disk: Disk) =>
  registerReader({
    bytes: disk.open,
    transcripts: async () => ({
      harness: 'claude' as const,
      reader: {
        read: async (_ferret: FerretId, after?: string) => (after === undefined ? entries : []),
        follow: () => (async function* () {})(),
        find: async () => undefined,
      },
    }),
    exists: async ferret => ferret === 'lead',
    codec: {
      tag: async input => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async (input, tag) =>
        Buffer.from(createHmac('sha256', 'k').update(input).digest()).equals(Buffer.from(tag)),
    },
    redactor: {
      redact: async text => mask(text),
      batch: async work =>
        work({
          text: async value => mask(value),
          data: async value => JSON.parse(mask(JSON.stringify(value))) as unknown,
        }),
    },
    now: () => 0,
  });

const call = (query: Record<string, string> = {}) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
      text: async () => '',
    } as unknown as ApiRequest,
    params: new Map(Object.entries({ ferretId: 'lead' })),
  }) as never;

const refusal = async (promise: Promise<unknown>) =>
  await promise.then(
    () => undefined,
    (error: unknown) => error as { status: number; code?: string },
  );

const PAGE = 'GET /v1/ferrets/:ferretId/log-page';

interface Page {
  readonly v: number;
  readonly log: string;
  readonly start: number;
  readonly end: number;
  readonly file: string;
  readonly offsets: readonly number[];
}

const read = async (routes: ReturnType<typeof reader>['routes'], query: Record<string, string> = {}) => {
  const answered = await routes[PAGE](call(query));
  return { raw: answered.body as string, page: JSON.parse(answered.body as string) as Page };
};

const words = (page: Page): string[] => [...page.log.matchAll(/word-\d+/gu)].map(match => match[0]);

describe('log-page read forward from a byte', () => {
  test('from with no before serves only the records after it, and an end that is the byte after the last whole one', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'), user(2, 'word-2'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;
    expect(first.v).toBe(2);
    expect(first.end).toBe(disk.size);

    disk.append(user(3, 'word-3'), user(4, 'word-4'));
    const forward = (await read(routes, { from: String(first.end), file: first.file })).page;

    expect(words(forward)).toEqual(['word-3', 'word-4']);
    expect(forward.start).toBe(first.end);
    expect(forward.end).toBe(disk.size);
    expect(forward.offsets).toHaveLength(2);
    expect(forward.offsets[0]).toBe(first.end);
  });

  test('nothing appended is an empty log whose end has not moved', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;

    const again = (await read(routes, { from: String(first.end), file: first.file })).page;

    expect(again.log).toBe('');
    expect(again.start).toBe(first.end);
    expect(again.end).toBe(first.end);
  });

  test('a record the harness is still writing is never served, and end stops before it', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;
    const whole = disk.size;

    const half = `${user(2, 'word-2 and more words')}\n`;
    disk.append_raw(half.slice(0, 40));
    const during = (await read(routes, { from: String(first.end), file: first.file })).page;
    expect(during.log).toBe('');
    expect(during.end).toBe(whole);

    // The same read, once the line is whole, serves it exactly once.
    disk.append_raw(half.slice(40));
    const after = (await read(routes, { from: String(during.end), file: first.file })).page;
    expect(words(after)).toEqual(['word-2']);
    expect(after.end).toBe(disk.size);
  });

  test('the tail page carries an end that stops before a half-written last record too', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'), user(2, 'word-2'));
    const whole = disk.size;
    disk.append_raw(user(3, 'word-3').slice(0, 25));
    const { routes } = reader(disk);

    const tail = (await read(routes)).page;

    expect(words(tail)).toEqual(['word-1', 'word-2']);
    expect(tail.end).toBe(whole);
  });

  test('an empty tail over a half-written first record ends before it, so the record is served once it is whole', async () => {
    const disk = new Disk();
    const first = `${user(1, 'word-1')}\n`;
    disk.append_raw(first.slice(0, 30));
    const { routes } = reader(disk);

    const tail = (await read(routes)).page;
    expect(tail.log).toBe('');
    expect(tail.end).toBe(0);

    disk.append_raw(first.slice(30));
    disk.append(user(2, 'word-2'));
    const forward = (await read(routes, { from: String(tail.end), file: tail.file })).page;

    expect(words(forward)).toEqual(['word-1', 'word-2']);
    expect(forward.end).toBe(disk.size);
  });

  test('a record appended between the read locating the file and the tail read is served once, not again by the next read', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'), user(2, 'word-2'));
    const { routes } = reader(disk);
    disk.afterNextStat = () => disk.append(user(3, 'word-3'));

    const tail = (await read(routes)).page;
    expect(words(tail)).toEqual(['word-1', 'word-2', 'word-3']);
    expect(tail.end).toBe(disk.size);

    const forward = (await read(routes, { from: String(tail.end), file: tail.file })).page;
    expect(forward.log).toBe('');
    expect(forward.end).toBe(disk.size);
  });

  test('a file that grows between two reads is read once: no record is served twice and none is skipped', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const seen: string[] = [];
    let page = (await read(routes)).page;
    seen.push(...words(page));

    // Several rounds of growth, one with a half-written line left over for the next round.
    const rounds: (() => void)[] = [
      () => disk.append(user(2, 'word-2'), user(3, 'word-3')),
      () => disk.append_raw(user(4, 'word-4').slice(0, 30)),
      () => disk.append_raw(`${user(4, 'word-4').slice(30)}\n${user(5, 'word-5')}\n`),
      () => disk.append(user(6, 'word-6')),
    ];
    for (const grow of rounds) {
      grow();
      page = (await read(routes, { from: String(page.end), file: page.file })).page;
      seen.push(...words(page));
    }

    expect(seen).toEqual(['word-1', 'word-2', 'word-3', 'word-4', 'word-5', 'word-6']);
    expect(page.end).toBe(disk.size);
  });

  test('more records than the limit since from serves the newest, and start says where they begin', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;
    disk.append(...[2, 3, 4, 5, 6].map(n => user(n, `word-${String(n)}`)));

    const forward = (await read(routes, { from: String(first.end), file: first.file, limit: '2' })).page;

    expect(words(forward)).toEqual(['word-5', 'word-6']);
    // start > from is how the page says it did not begin at `from`: the records between are a gap to read.
    expect(forward.start).toBeGreaterThan(first.end);
    expect(forward.end).toBe(disk.size);
    // And the gap is readable by the backward read, whole.
    const gap = (await read(routes, { before: String(forward.start), from: String(first.end), file: first.file })).page;
    expect(words(gap)).toEqual(['word-2', 'word-3', 'word-4']);
    expect(gap.start).toBe(first.end);
  });

  test('a limit past the ceiling is refused, as for every other page', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);

    const refused = await refusal(Promise.resolve(routes[PAGE](call({ from: '0', limit: '2001' }))));

    expect(refused).toMatchObject({ status: 400, code: 'invalid_query' });
  });

  test('a cursor from another file is a 409 log_cursor_stale', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'), user(2, 'word-2'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;

    disk.replace(user(1, 'word-1'), user(2, 'word-2'), user(3, 'word-3'));
    const refused = await refusal(Promise.resolve(routes[PAGE](call({ from: String(first.end), file: first.file }))));

    expect(refused).toMatchObject({ status: 409, code: 'log_cursor_stale' });
  });

  test('a cursor past the end of the file is a 409 too, even under the same token', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;

    const refused = await refusal(
      Promise.resolve(routes[PAGE](call({ from: String(first.end + 1_000), file: first.file }))),
    );

    expect(refused).toMatchObject({ status: 409, code: 'log_cursor_stale' });
  });

  test('a vault value in an appended record arrives masked', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'));
    const { routes } = reader(disk);
    const first = (await read(routes)).page;
    disk.append(user(2, `word-2 the token is ${SECRET}`));

    const { raw, page } = await read(routes, { from: String(first.end), file: first.file });

    expect(page.log).toContain('[redacted]');
    expect(raw).not.toContain(SECRET);
  });

  test('a ferret whose harness only keeps entries reads forward too, with an end after the last entry', async () => {
    const disk = new Disk();
    disk.offers = false;
    const { routes } = reader(disk);
    const all = (await read(routes)).page;
    expect(all.end).toBeGreaterThan(0);
    const second = all.offsets[1] as number;

    const forward = (await read(routes, { from: String(second), file: all.file })).page;

    expect(forward.log).toContain('entries two');
    expect(forward.log).toContain('entries three');
    expect(forward.log).not.toContain('entries one');
    expect(forward.start).toBe(second);
    expect(forward.end).toBe(all.end);
    expect((await read(routes, { from: String(all.end), file: all.file })).page.log).toBe('');
  });
});

describe('a chat that returns reads only what was appended since its held tail', () => {
  /** The chat's client over the REAL reader routes: the held tail rides `conditional`, a forward read rides `call`. */
  const wire = (routes: ReturnType<typeof reader>['routes']) => {
    const bytes: Array<{ readonly query: Record<string, string>; readonly size: number }> = [];
    const answer = async (query: Record<string, string>) => {
      const body = (await routes[PAGE](call(query))).body as string;
      bytes.push({ query, size: body.length });
      return body;
    };
    const client = {
      call: async (route: string, init: { query?: Record<string, string> } = {}) => {
        if (route === PAGE) return JSON.parse(await answer(init.query ?? {}));
        if (route === 'GET /v1/ferrets/:ferretId') return ferretSummary('lead') as unknown as Record<string, unknown>;
        if (route === 'GET /v1/ferrets/:ferretId/prompt') return { turnState: 'your-turn' };
        throw new Error(`unexpected ${route}`);
      },
      conditional: async (route: string, _params: unknown, init?: { query?: Record<string, string> }) => {
        if (route !== PAGE)
          return {
            status: 200 as const,
            etag: '"x"',
            body: route.endsWith('/sends') ? { sends: [] } : { messages: [], nextCursor: null },
          };
        const text = await answer(init?.query ?? {});
        return { status: 200 as const, etag: `"${text.length}-${text.slice(-20)}"`, body: JSON.parse(text) };
      },
      heldStore: memoryHeldStore(),
      keeps: (route: string) => route === PAGE,
    } as unknown as PluginClient;
    return { client, bytes };
  };

  const visit = async (client: PluginClient) => {
    let rows: string[] = [];
    const control = startChatRefresh({
      api: chatReadApi(client),
      ferretId: 'lead',
      environment: {
        visible: () => true,
        setInterval: () => 'timer',
        clearInterval: () => undefined,
        onVisibility: () => () => undefined,
      },
      onTranscript: entries => {
        rows = entries.map(entry => entry.text);
      },
      onSession: () => undefined,
      onError: () => undefined,
    });
    await control.initial;
    control.stop();
    return rows;
  };

  test('one new record: the second visit reads the record, not the tail, and shows every row once', async () => {
    const disk = new Disk();
    disk.append(...Array.from({ length: 60 }, (_, at) => user(at + 1, `word-${String(at + 1)} ${'x'.repeat(400)}`)));
    const { client, bytes } = wire(reader(disk).routes);
    const first = await visit(client);
    expect(first).toHaveLength(60);
    const tailBytes = bytes.reduce((sum, read) => sum + read.size, 0);
    bytes.length = 0;

    disk.append(user(61, 'word-61'));
    const second = await visit(client);

    expect(second).toHaveLength(61);
    expect(second.filter(text => text.includes('word-61 '.trim()))).toHaveLength(1);
    expect(bytes.map(read => Object.keys(read.query).sort())).toEqual([['file', 'from']]);
    expect(bytes.reduce((sum, read) => sum + read.size, 0)).toBeLessThan(tailBytes / 20);
  });

  test('a replaced transcript: the stale position is refused by the daemon and the whole tail is read', async () => {
    const disk = new Disk();
    disk.append(user(1, 'word-1'), user(2, 'word-2'));
    const { client, bytes } = wire(reader(disk).routes);
    await visit(client);
    bytes.length = 0;

    disk.replace(user(1, 'word-9'));
    const rows = await visit(client);

    expect(rows.join(' ')).toContain('word-9');
    expect(rows.join(' ')).not.toContain('word-2');
    expect(bytes.some(read => read.query['from'] === undefined)).toBe(true);
  });
});
