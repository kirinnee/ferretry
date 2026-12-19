import { createHmac } from 'node:crypto';
import type { HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { LogPageSchema } from '../../contract/index.ts';
import { registerReader } from '../../daemon/reader/index.ts';

/**
 * The rig the log page's byte-budget tests share: a real reader over a real (in-memory) harness file, and a walk of
 * its pages from the newest back to byte 0.
 */

const PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();

export const userLine = (n: number, text: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `u-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: text },
  });

export const resultLine = (n: number, output: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `r-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tool-${String(n)}`, content: output }] },
  });

export const writeLine = (n: number, input: Record<string, unknown>): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: `a-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `tool-${String(n)}`, name: 'Write', input }] },
  });

export const identityRedactor = {
  redact: async (text: string) => text,
  batch: async <T>(
    work: (each: { text(value: string): Promise<string>; data(value: unknown): Promise<unknown> }) => Promise<T>,
  ) => await work({ text: async value => value, data: async value => JSON.parse(JSON.stringify(value)) as unknown }),
};

/** One file made of these lines, as the harness would have written it. */
export const readerOver = (lines: readonly string[], redactor: typeof identityRedactor = identityRedactor) => {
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
    redactor,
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

export const read = async (routes: ReturnType<typeof readerOver>, query: Record<string, string>) => {
  const { body } = await routes[PAGE](call(query));
  return { body, page: LogPageSchema.parse(JSON.parse(body)) };
};

/** Every page from the newest back to byte 0, newest first. */
export const walk = async (routes: ReturnType<typeof readerOver>, limit = '2000') => {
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
