import { realClock } from '../support/clock.ts';
/**
 * A message longer than a record holds is written as several records, but only AFTER the whole message is masked (a secret
 * across the cut is redacted, not left in two halves that each look harmless), and every piece has a stable id of its own.
 */
import { describe, expect, test } from 'bun:test';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { type AcpRecord, MAX_RECORD_TEXT } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';

const AT = '2026-12-01T00:00:00.000Z';
const SECRET = 'sk-live-0123456789abcdef';
/** The vault's masker: every registered value, as one whole text, becomes `[hidden]`. */
const masking: Redaction = {
  read: async fn => await fn({ text: (value: string) => value.split(SECRET).join('[hidden]') } as never),
};

const said = (text: string, seq?: number): AcpRecord =>
  ({ v: 1, at: AT, kind: 'assistant', text, ...(seq === undefined ? {} : { seq }) }) as AcpRecord;

/** The pieces' fields that matter here. */
interface Piece {
  readonly kind: string;
  readonly text?: string;
  readonly seq?: number;
  readonly piece?: { readonly index: number; readonly of: number };
}

function disk() {
  const written: Piece[] = [];
  /** What the state port was asked, in order: an append or a raised high seq. */
  const events: string[] = [];
  const control = { failOn: undefined as ((entry: Piece) => boolean) | undefined };
  const state = {
    append: async (_file: unknown, entry: Piece) => {
      if (control.failOn?.(entry) === true) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      written.push(entry);
      events.push(`append:${entry.piece?.index ?? '-'}`);
    },
    update: async (_file: unknown, fn: (current: unknown) => unknown) => {
      events.push(`high:${JSON.stringify(fn(undefined))}`);
      return { ok: true, value: undefined };
    },
    read: async () => ({ ok: true, value: undefined }),
    tail: async () => ({ records: written, unreadable: 0 }),
  } as unknown as StatePort;
  return { written, events, control, state };
}

describe('a long message is masked whole, then split (F7)', () => {
  test('a retry rechecks the retained whole message after a mask arrives during a held write, preserving pieces', async () => {
    const { written, state } = disk();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let registered = false;
    let attempts = 0;
    const mask: Redaction = {
      read: async fn =>
        await fn({
          text: (text: string) => (registered ? text.split(SECRET).join('[hidden]') : text),
          linesAsync: async (lines: readonly string[]) =>
            lines.map(text => (registered ? text.split(SECRET).join('*'.repeat(SECRET.length)) : text)),
        } as never),
    };
    const held = {
      ...state,
      append: async (_file: unknown, entry: Piece) => {
        if (attempts++ === 0) {
          entered.resolve();
          await release.promise;
          throw new Error('full');
        }
        written.push(entry);
      },
    } as unknown as StatePort;
    let retry: (() => void) | undefined;
    const files = new TranscriptFiles(realClock, held, mask, {
      after: (_ms, run) => {
        retry = run;
        return () => undefined;
      },
    });
    const prefix = 'a'.repeat(MAX_RECORD_TEXT - 10);
    const pending = files.append('f', [said(`${prefix}${SECRET}tail`, 7)]);
    await entered.promise;
    registered = true;
    release.resolve();
    await pending;
    retry?.();
    await files.settled('f');
    expect(written.map(piece => piece.text).join('')).toBe(`${prefix}${'*'.repeat(SECRET.length)}tail`);
    expect(written.map(piece => piece.piece)).toEqual([
      { index: 0, of: 2 },
      { index: 1, of: 2 },
    ]);
    for (const piece of written) expect(piece.text).not.toMatch(/sk-live|0123456789abcdef/u);
  });

  test('a secret that straddles the cut is redacted, in no piece, and the pieces are the masked message', async () => {
    const { written, state } = disk();
    const files = new TranscriptFiles(realClock, state, masking);
    // The secret begins 10 characters before the first piece would end.
    const text = `${'a'.repeat(MAX_RECORD_TEXT - 10)}${SECRET}${'b'.repeat(100)}`;
    await files.append('f', [said(text, 7)]);
    await files.settled('f');
    const pieces = written.filter(record => record.kind === 'assistant');
    expect(pieces.length).toBe(2);
    for (const piece of pieces) expect((piece.text ?? '').length).toBeLessThanOrEqual(MAX_RECORD_TEXT);
    const joined = pieces.map(piece => piece.text).join('');
    expect(joined).toBe(`${'a'.repeat(MAX_RECORD_TEXT - 10)}[hidden]${'b'.repeat(100)}`);
    // Neither half of the secret is left on either side of the cut.
    for (const piece of pieces) expect(piece.text).not.toMatch(/sk-live|0123456789abcdef/u);
  });

  test('a message that fits is one record, as before, with no piece mark', async () => {
    const { written, state } = disk();
    const files = new TranscriptFiles(realClock, state, masking);
    await files.append('f', [said('short', 3)]);
    expect(written).toEqual([said('short', 3) as unknown as Piece]);
  });
});

describe('every piece has a stable id, and the resume marker waits for the whole block (F6)', () => {
  const long = `${'a'.repeat(MAX_RECORD_TEXT)}tail`;

  for (const failedPiece of [0, 1]) {
    test(`abandoning piece ${failedPiece} cannot commit the block or a later seq before its gap is durable`, async () => {
      const { events, written, state, control } = disk();
      const files = new TranscriptFiles(realClock, state, masking, { after: () => () => undefined, maxTries: 1 });
      control.failOn = entry => entry.piece?.index === failedPiece || entry.kind === 'gap';
      await files.append('f', [said(long, 9), said('later', 10)]);
      files.stop();
      expect(events.filter(event => event.startsWith('high:'))).toEqual([]);
      expect(written.some(piece => piece.seq === 10)).toBe(false);
      const restarted = new TranscriptFiles(realClock, state, masking);
      expect(await restarted.highSeq('f')).toBe(0);
    });
  }

  test('a last piece without its first cannot advance recovery', async () => {
    const { state, written } = disk();
    written.push({ kind: 'assistant', text: 'tail', seq: 9, piece: { index: 1, of: 2 } });
    expect(await new TranscriptFiles(realClock, state, masking).highSeq('f')).toBe(0);
  });

  test('each piece carries the block’s number and its place in it', async () => {
    const { written, state } = disk();
    const files = new TranscriptFiles(realClock, state, masking);
    await files.append('f', [said(long, 9)]);
    await files.settled('f');
    expect(written.map(piece => [piece.seq, piece.piece])).toEqual([
      [9, { index: 0, of: 2 }],
      [9, { index: 1, of: 2 }],
    ]);
  });

  test('the high seq is kept only once the last piece is in the file', async () => {
    const { events, state, control } = disk();
    const files = new TranscriptFiles(realClock, state, masking, { delaysMs: [1], maxTries: 50 });
    // The last piece is refused at first: the block is not durable, so the marker must not move.
    let refusals = 3;
    control.failOn = entry => entry.piece?.index === 1 && refusals-- > 0;
    await files.append('f', [said(long, 9)]);
    await files.settled('f');
    expect(events.filter(event => event.startsWith('high'))).toEqual(['high:{"seq":9}']);
    expect(events.indexOf('high:{"seq":9}')).toBe(events.indexOf('append:1') + 1);
    expect(events.indexOf('append:0')).toBeLessThan(events.indexOf('append:1'));
  });

  test('a first piece in the file with the last missing does not count as the block’s seq', async () => {
    const { state } = disk();
    const files = new TranscriptFiles(realClock, state, masking);
    const name = files.nameOf(ferretId('f-split'), 's');
    await files.append(name, [said('x'.repeat(10), 4)]);
    const first = { ...said('x', 9), piece: { index: 0, of: 2 } } as unknown as AcpRecord;
    const onlyFirst = disk();
    onlyFirst.written.push(first as unknown as Piece);
    const reading = new TranscriptFiles(realClock, onlyFirst.state, masking);
    expect(await reading.highSeq(name)).toBe(0);
  });
});
