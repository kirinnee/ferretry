/**
 * `journalLinesAt` reads exactly the bytes the pointers name: pointers close together share one read (never wider than
 * a page), far ones each get their own, and a read that fails keeps what the earlier reads answered and leaves every
 * later line absent, so the caller refuses those lines rather than answering from a half-read journal.
 */
import { describe, it } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import should from 'should';
import { JOURNAL_PAGE_BYTES, journalLinesAt } from '../../../daemon/adapters/storage/journal-read.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';

const A = parseSessionId('journal-at-a');

interface Asked {
  readonly offset: number;
  readonly length: number;
}

/** A state port whose journal answers each range with the lines inside it, then (once `faultAt` reads were made) throws. */
function journalOf(lines: readonly { offset: number; length: number; value: unknown }[], faultAt?: number) {
  const asked: Asked[] = [];
  const state = {
    range: async (_file: unknown, options: Asked) => {
      if (faultAt !== undefined && asked.length >= faultAt) throw new Error('disk fell over');
      asked.push({ offset: options.offset, length: options.length });
      const inside = lines.filter(
        line => line.offset >= options.offset && line.offset + line.length < options.offset + options.length,
      );
      return { lines: inside, unreadable: 0, next: options.offset, end: true, version: { size: 0, etag: 'x' } };
    },
  } as unknown as StatePort;
  return { state, asked };
}

const LINES = [
  { offset: 0, length: 99, value: 'first' },
  { offset: 100, length: 99, value: 'second' },
  { offset: 200, length: 99, value: 'third' },
  { offset: 1_000_000, length: 99, value: 'far' },
];

describe('journalLinesAt', () => {
  it('should read exactly the bytes a pointer names: its line and the newline that ends it', async () => {
    const { state, asked } = journalOf(LINES);

    const found = await journalLinesAt(state, A, [{ byteOffset: 100, byteLength: 99 }]);

    should(asked).eql([{ offset: 100, length: 100 }]);
    should([...found.entries()]).eql([[100, 'second']]);
  });

  it('should share one read between pointers close together and read a far one on its own', async () => {
    const { state, asked } = journalOf(LINES);

    const found = await journalLinesAt(state, A, [
      { byteOffset: 200, byteLength: 99 },
      { byteOffset: 0, byteLength: 99 },
      { byteOffset: 1_000_000, byteLength: 99 },
    ]);

    should(asked).eql([
      { offset: 0, length: 300 },
      { offset: 1_000_000, length: 100 },
    ]);
    should([...found.entries()].sort((a, b) => a[0] - b[0])).eql([
      [0, 'first'],
      [200, 'third'],
      [1_000_000, 'far'],
    ]);
  });

  it('should never let one read span more than a page of pointers', async () => {
    const wide = Array.from({ length: 1_000 }, (_, at) => ({ offset: at * 100, length: 99, value: at }));
    const { state, asked } = journalOf(wide);

    const found = await journalLinesAt(
      state,
      A,
      wide.map(line => ({ byteOffset: line.offset, byteLength: line.length })),
    );

    should(found.size).equal(1_000);
    should(asked.length).be.above(1);
    should(Math.max(...asked.map(read => read.length))).be.belowOrEqual(JOURNAL_PAGE_BYTES);
  });

  it('should keep what earlier reads answered and leave every later line absent after a fault', async () => {
    const { state } = journalOf(LINES, 1);

    const found = await journalLinesAt(state, A, [
      { byteOffset: 0, byteLength: 99 },
      { byteOffset: 1_000_000, byteLength: 99 },
    ]);

    should([...found.entries()]).eql([[0, 'first']]);
    should(found.has(1_000_000)).be.false();
  });

  it('should read nothing when no pointer is asked for', async () => {
    const { state, asked } = journalOf(LINES);

    const found = await journalLinesAt(state, A, []);

    should(found.size).equal(0);
    should(asked).eql([]);
  });
});

describe('journalLinesAt against an indexed version', () => {
  it('should answer nothing when the file is not at the version the pointers were indexed against', async () => {
    const { state } = journalOf(LINES);

    const stale = await journalLinesAt(state, A, [{ byteOffset: 0, byteLength: 99 }], 'an-older-etag');
    const current = await journalLinesAt(state, A, [{ byteOffset: 0, byteLength: 99 }], 'x');

    should(stale.size).equal(0);
    should([...current.entries()]).eql([[0, 'first']]);
  });
});
