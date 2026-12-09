import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { jsonResponse, type KernelPorts, type Redaction, type RedactionScope } from '@ferretry/kernel/contract';
import { readRedactor } from '../../../daemon/reading.ts';
import { TranscriptReadService, type TranscriptReadRedactor } from '../../../daemon/reader/lib/reads.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';
import { maskedBody } from '../../../daemon/seams/masked-body.ts';
import { pacedMask } from '../../../daemon/seams/paced-mask.ts';

/**
 * CORE-4c-2: the reader's per-event scrub goes through the scope's sliced `textAsync`. What it answers is what the
 * synchronous `scope.text` answered (the reference below is the old `scrubData`, verbatim), and a scope that throws
 * leaves nothing unmasked behind.
 */
const SECRET = 'ghp_0123456789abcdef';
const mask = (text: string): string => text.split(SECRET).join('[redacted:GH_TOKEN]');

const asked = { sync: 0, async: 0 };
const scopeOf = (overrides: Partial<RedactionScope> = {}): RedactionScope => ({
  text: s => {
    asked.sync += 1;
    return mask(s);
  },
  textAsync: async s => {
    asked.async += 1;
    return mask(s);
  },
  cells: g => g,
  lines: l => l,
  ...overrides,
});
const kernelOf = (scope: RedactionScope): KernelPorts =>
  ({ redaction: { read: async fn => await fn(scope) } satisfies Redaction }) as unknown as KernelPorts;

/** The old synchronous walk of `reading.ts`, kept here as the reference. */
const oldScrubData = (value: unknown): unknown => {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map(oldScrubData);
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([name, each]) => [mask(name), oldScrubData(each)]));
  return value;
};

const tree = {
  command: `GH_TOKEN=${SECRET} gh pr create`,
  [`key ${SECRET}`]: [`v ${SECRET}`, 3, null, { deep: [SECRET] }],
  ok: true,
};

describe('the reader`s redactor through textAsync', () => {
  it('batch text and data answer what the synchronous walk answered, and ask only textAsync', async () => {
    asked.sync = 0;
    asked.async = 0;
    const [text, data] = await readRedactor(kernelOf(scopeOf())).batch(
      async scrub => [await scrub.text(`say ${SECRET}`), await scrub.data(tree)] as const,
    );
    expect(text).toBe(mask(`say ${SECRET}`));
    expect(data).toEqual(oldScrubData(tree) as never);
    expect(JSON.stringify(data)).not.toContain(SECRET);
    expect(await readRedactor(kernelOf(scopeOf())).redact(`say ${SECRET}`)).toBe(mask(`say ${SECRET}`));
    expect(asked.sync).toBe(0);
    expect(asked.async).toBeGreaterThan(5);
  });

  it('uses the scope`s own text when it has no textAsync', async () => {
    const { textAsync: _unused, ...plain } = scopeOf();
    const [data] = await readRedactor(kernelOf(plain)).batch(async scrub => [await scrub.data(tree)] as const);
    expect(data).toEqual(oldScrubData(tree) as never);
  });

  it('fails closed: a mask that throws rejects the batch and the redact, and returns nothing', async () => {
    let calls = 0;
    const failing = scopeOf({
      textAsync: async s => {
        calls += 1;
        if (calls > 2) throw new Error('the vault stopped');
        return mask(s);
      },
    });
    const redactor = readRedactor(kernelOf(failing));
    await expect(redactor.batch(async scrub => await scrub.data(tree))).rejects.toThrow('the vault stopped');
    await expect(redactor.redact('anything')).rejects.toThrow('the vault stopped');
  });

  it('a page of events answers exactly what the synchronous scrub answered', async () => {
    const stamped = { harness: 'claude', timestamp: '2026-02-01T09:08:07.000Z' } as const;
    const events = [
      { ...stamped, kind: 'message', role: 'user', text: `open the PR ${SECRET}` },
      { ...stamped, kind: 'tool-call', role: 'assistant', call: { id: 't1', name: 'Bash', input: tree } },
      {
        ...stamped,
        kind: 'tool-result',
        role: 'tool',
        result: {
          callId: 't1',
          isError: false,
          content: [{ type: 'text', text: `ok ${SECRET}` }],
          text: `ok ${SECRET}`,
        },
      },
    ] as unknown as readonly TranscriptEvent[];
    const CODEC = {
      tag: async (input: Uint8Array) => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async () => true,
    };
    const service = (redactor: TranscriptReadRedactor) =>
      new TranscriptReadService(
        { tail: async () => ({ kind: 'read', events }) },
        { read: async () => ({ kind: 'unreadable' }) },
        CODEC,
        redactor,
      );
    const old = service({
      redact: async text => mask(text),
      batch: async work => await work({ text: async text => mask(text), data: async value => oldScrubData(value) }),
    });
    const now = service(readRedactor(kernelOf(scopeOf())));
    const expected = await old.transcriptEvents('s1', undefined);
    const got = await now.transcriptEvents('s1', undefined);
    expect(got).toEqual(expected);
    expect(JSON.stringify(got)).not.toContain(SECRET);
    expect(await now.logs('s1', undefined)).toEqual(await old.logs('s1', undefined));
  });
});

describe('the conversation masked body through textAsync', () => {
  it('masks every string of a JSON answer through textAsync, keeps bytes and digests, and fails closed', async () => {
    asked.sync = 0;
    asked.async = 0;
    const answer = { messages: [{ text: `use ${SECRET} now`, base64: SECRET, sha256: SECRET }], count: 1 };
    const route = maskedBody(kernelOf(scopeOf()).redaction, async () => jsonResponse(answer));
    expect(JSON.parse((await route({} as never)).body)).toEqual({
      messages: [{ text: `use ${mask(SECRET)} now`, base64: SECRET, sha256: SECRET }],
      count: 1,
    });
    expect(asked.sync).toBe(0);
    const failing = scopeOf({
      textAsync: async () => {
        throw new Error('the vault stopped');
      },
    });
    await expect(
      maskedBody(kernelOf(failing).redaction, async () => jsonResponse(answer))({} as never),
    ).rejects.toThrow('the vault stopped');
  });
});

describe('the paced mask hands the event loop a turn on a long walk', () => {
  it('a walk that has held the thread past its slice yields a macrotask before the next text, and still answers every text', async () => {
    const scope = scopeOf({
      textAsync: async s => {
        Bun.sleepSync(10); // a masked text that took longer than the slice
        return mask(s);
      },
    });
    const text = pacedMask(scope);
    let turned = false;
    setTimeout(() => {
      turned = true;
    }, 0);
    expect(await text(`a ${SECRET}`)).toBe('a [redacted:GH_TOKEN]');
    expect(turned).toBe(false);
    expect(await text('b')).toBe('b');
    expect(turned).toBe(true);
  });
});
