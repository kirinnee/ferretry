import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import type { Instant } from '@ferretry/std';
import {
  TranscriptReadError,
  TranscriptReadService,
  type TranscriptReadRedactor,
} from '../../../daemon/reader/lib/reads.ts';
import type { PortableConversationRow } from '../../../daemon/reader/lib/session/digest.ts';
import type { SessionTranscriptMessageTokenContext } from '../../../daemon/reader/lib/session/message-token.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';
import type { TranscriptEntry, TranscriptReader } from '@ferretry/core-ferrets/contract';
import { EntriesTranscriptSource } from '../../../daemon/reader/adapters/entries-source.ts';

/**
 * R265, G41: everything the transcript reads answer is scrubbed, and a vault that cannot be opened refuses the read
 * instead of serving unscrubbed text. Each case holds a secret in a different place a read can carry text.
 */

const SECRET = 'sk-live-0123456789';
const INSTANT = '2026-02-01T09:08:07.000Z';
const CODEC = {
  tag: async (input: Uint8Array) => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
  matches: async () => true,
};
const CONTEXT: SessionTranscriptMessageTokenContext = {
  sessionId: 's1',
  incarnation: 'inc',
  provenance: {
    v: 1,
    home: '/h',
    identity: 'minted',
    harnessSessionId: 'h1',
    file: '/h/one.jsonl',
    resolvedAt: INSTANT,
  },
};

const mask = (text: string): string => text.split(SECRET).join('[redacted:TOKEN]');
const masking = (damaged = false): TranscriptReadRedactor => ({
  redact: async text => {
    if (damaged) throw new Error('the vault could not be opened');
    return mask(text);
  },
  batch: async work => {
    if (damaged) throw new Error('the vault could not be opened');
    return work({
      text: async value => mask(value),
      data: async value => JSON.parse(mask(JSON.stringify(value))) as unknown,
    });
  },
});

const message = (text: string): TranscriptEvent =>
  ({ kind: 'message', harness: 'claude', role: 'assistant', timestamp: INSTANT, text }) as TranscriptEvent;
const row = (text: string, byteOffset: number): PortableConversationRow => ({
  point: { v: 1, byteOffset, blockIndex: 0 },
  role: 'assistant',
  text,
  timestamp: INSTANT as Instant,
  rawPrefix: new Uint8Array(32).fill(byteOffset),
});

const service = (redactor: TranscriptReadRedactor): TranscriptReadService =>
  new TranscriptReadService(
    { tail: async () => ({ kind: 'read', events: [message(`I ran it with ${SECRET}`)] }) },
    { read: async () => ({ kind: 'read', context: CONTEXT, rows: [row(`ran with ${SECRET}`, 10), row('clean', 20)] }) },
    CODEC,
    redactor,
    {
      page: async () => ({
        kind: 'read',
        events: [message(`an older ${SECRET}`)],
        start: 0,
        end: 10,
        file: 'file-token',
      }),
    },
    {
      search: async () => ({
        kind: 'read',
        events: [message(`found ${SECRET} here`)],
        truncated: false,
        file: 'file-token',
      }),
    },
  );

describe('the transcript reads are scrubbed', () => {
  test('R265 logs carry no secret', async () => {
    const text = await service(masking()).logs('s1', undefined);
    expect(text).toContain('[redacted:TOKEN]');
    expect(text).not.toContain(SECRET);
  });

  test('R265 a log page carries no secret and keeps where it sits', async () => {
    const page = await service(masking()).logPage('s1', {});
    expect(JSON.stringify(page)).not.toContain(SECRET);
    expect(page).toMatchObject({ v: 2, ferret: 's1', start: 0, end: 10, file: 'file-token' });
  });

  test('R265 a search snippet is cut from masked text, so a match inside a secret finds nothing to quote', async () => {
    const answer = await service(masking()).logSearch('s1', { q: 'found' });
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(answer.matches).toHaveLength(1);
  });

  test('G41 message rows are scrubbed and bound over the raw text, not the scrubbed one', async () => {
    const page = await service(masking()).messages('s1', undefined, undefined);
    expect(JSON.stringify(page)).not.toContain(SECRET);
    expect(page.messages.map(each => each.text)).toEqual(['ran with [redacted:TOKEN]', 'clean']);
    expect(page.messages.every(each => each.selectionBinding.length > 0)).toBe(true);
  });

  test('a vault that cannot be opened refuses every read rather than serving raw text', async () => {
    const damaged = service(masking(true));
    for (const read of [
      () => damaged.logs('s1', undefined),
      () => damaged.logPage('s1', {}),
      () => damaged.logSearch('s1', { q: 'found' }),
      () => damaged.messages('s1', undefined, undefined),
    ]) {
      const error = await read().then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TranscriptReadError);
    }
  });
});

describe('a log search cannot tell whether a secret appears (the probe of review finding 6)', () => {
  const HIDDEN = 'hunter2secret';
  const entry = (id: string, text: string): TranscriptEntry => ({
    id,
    at: INSTANT as Instant,
    role: 'assistant',
    text,
  });
  const entries = [
    entry('e1', `the key was ${HIDDEN}`),
    entry('e2', `and again ${HIDDEN}`),
    entry('e3', 'the key was rotated'),
  ];
  const reader: TranscriptReader = {
    read: async (_ferret, after) => (after === undefined ? entries : []),
    follow: async function* () {},
    find: async (_ferret, id) => entries.find(each => each.id === id),
  };
  const source = new EntriesTranscriptSource(async () => ({ harness: 'claude', reader }));
  const hiding = (): TranscriptReadRedactor => {
    const hide = (text: string): string => text.split(HIDDEN).join('[redacted]');
    return {
      redact: async text => hide(text),
      batch: async work =>
        work({
          text: async value => hide(value),
          data: async value => JSON.parse(hide(JSON.stringify(value))) as unknown,
        }),
    };
  };
  const reads = () => new TranscriptReadService(source, source, CODEC, hiding(), source, source);

  test('G164 a log search for a guessed secret answers exactly what a word nobody wrote answers', async () => {
    const guessed = await reads().logSearch('f1', { q: HIDDEN, limit: 1 });
    const absent = await reads().logSearch('f1', { q: 'zzznotthere', limit: 1 });
    expect({ matches: guessed.matches, truncated: guessed.truncated }).toEqual({ matches: [], truncated: false });
    expect({ matches: absent.matches, truncated: absent.truncated }).toEqual({ matches: [], truncated: false });
  });

  test('G164 a log search counts masked matches and cuts its snippet from the masked text', async () => {
    const answer = await reads().logSearch('f1', { q: 'key was', limit: 1 });
    expect(answer.matches).toHaveLength(1);
    expect(answer.truncated).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(HIDDEN);
    const all = await reads().logSearch('f1', { q: 'key was', limit: 5 });
    expect(all.matches.map(match => match.snippet)).toEqual(['the key was [redacted]', 'the key was rotated']);
    expect(all.truncated).toBe(false);
  });
});

describe('every kind of event a log prints is masked before it is rendered', () => {
  const event = (value: Record<string, unknown>): TranscriptEvent =>
    ({ harness: 'claude', timestamp: INSTANT, ...value }) as unknown as TranscriptEvent;
  const events: TranscriptEvent[] = [
    event({
      kind: 'attachment',
      attachment: { kind: 'remote-control', url: `https://example.test/join?key=${SECRET}` },
    }),
    event({ kind: 'attachment', attachment: { kind: 'file', name: 'notes.txt', mediaType: 'text/plain' } }),
    event({ kind: 'error', error: { message: `the call failed for ${SECRET}`, code: 'E_FAIL', recoverable: true } }),
    event({ kind: 'settings', settings: { model: `model-${SECRET}`, reasoningEffort: 'high' } }),
  ];
  const reads = (redactor: TranscriptReadRedactor): TranscriptReadService =>
    new TranscriptReadService(
      { tail: async () => ({ kind: 'read', events }) },
      { read: async () => ({ kind: 'unreadable' }) },
      CODEC,
      redactor,
      { page: async () => ({ kind: 'unreadable' }) },
      { search: async () => ({ kind: 'unreadable' }) },
    );

  test('a remote-control link, an error message and the settings carry no secret, and a file attachment is left as it is', async () => {
    const text = await reads(masking()).logs('s1', undefined);

    expect(text).not.toContain(SECRET);
    expect(text).toContain('remote-control https://example.test/join?key=[redacted:TOKEN]');
    expect(text).toContain('E_FAIL: the call failed for [redacted:TOKEN]');
    expect(text).toContain('"model":"model-[redacted:TOKEN]"');
    expect(text).toContain('attachment');
    expect(text).toContain('file');
  });
});
