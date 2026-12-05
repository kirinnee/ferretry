import { describe, it } from 'bun:test';
import should from 'should';
import {
  lastBoundary,
  newestWholeRecords,
  pageEnd,
  readTranscriptForward,
  readTranscriptPage,
  tailEnd,
  tailPage,
} from '../../../daemon/reader/lib/session/log-page.ts';
import type {
  TranscriptBatch,
  TranscriptEvent,
  TranscriptSource,
  TranscriptWindow,
  TranscriptWindowOptions,
} from '../../../daemon/reader/lib/transcript/types.ts';

/**
 * Where a page of a chat begins. A page never begins inside a record, so the events of one record — a
 * reply with its thinking and tool call — are shown together or left whole for the page before.
 */

const event = (byteOffset: number, blockIndex = 0): TranscriptEvent => ({
  kind: 'message',
  harness: 'claude',
  role: 'assistant',
  text: `at ${String(byteOffset)}/${String(blockIndex)}`,
  byteOffset,
  blockIndex,
});

const places = (events: readonly TranscriptEvent[]): readonly string[] =>
  events.map(item => `${String(item.byteOffset)}/${String(item.blockIndex)}`);

describe('newestWholeRecords', () => {
  it('keeps everything that fits', () => {
    const events = [event(0), event(10)];
    should(newestWholeRecords(events, 5)).eql({ events, trimmed: false });
  });

  it('moves a cut back to the start of the record it fell in', () => {
    const events = [event(0), event(10, 0), event(10, 1), event(10, 2), event(20)];

    const kept = newestWholeRecords(events, 2);

    should(places(kept.events)).eql(['10/0', '10/1', '10/2', '20/0']);
    should(kept.trimmed).be.true();
  });

  it('keeps one record larger than the page whole rather than splitting it', () => {
    const events = [event(10, 0), event(10, 1), event(10, 2)];
    should(newestWholeRecords(events, 2)).eql({ events, trimmed: false });
  });
});

describe('tailPage', () => {
  it('begins an empty tail at the end of the file, so the page before it is everything', () => {
    should(tailPage([], 200, 4096)).eql({ events: [], start: 4096 });
  });

  it('begins a short tail at its first record', () => {
    should(tailPage([event(30), event(40)], 200, 4096)).eql({ events: [event(30), event(40)], start: 30 });
  });

  it('leaves a full tail’s first record, which may be cut, to the page before', () => {
    const page = tailPage([event(10, 1), event(10, 2), event(20), event(30)], 4, 4096);
    should(page).eql({ events: [event(20), event(30)], start: 20 });
  });

  it('declines a full tail that is all one record, since there is no boundary inside it to begin at', () => {
    should(tailPage([event(10, 1), event(10, 2)], 2, 4096)).be.undefined();
  });
});

/**
 * A source over records at known offsets, honouring a window's `offset` start and `end` the way the
 * file source does: placed on the first record at or after the offset, nothing read at or past the end.
 * `step` records per `next()`, so a page is read across several steps.
 */
interface FakeRecord {
  readonly offset: number;
  readonly events: number;
}

const fakeSource = (
  records: readonly FakeRecord[],
  options: { readonly step?: number; readonly raw?: boolean; readonly reset?: boolean } = {},
): TranscriptSource & { readonly windows: number[] } => {
  const windows: number[] = [];
  return {
    harness: 'claude',
    windows,
    read: async () => {
      throw new Error('not read whole');
    },
    follow: () => {
      throw new Error('not followed');
    },
    window: (file: string, windowOptions: TranscriptWindowOptions): TranscriptWindow => {
      const start = windowOptions.start.at === 'offset' ? windowOptions.start.byteOffset : 0;
      const end = windowOptions.end ?? Number.POSITIVE_INFINITY;
      windows.push(start);
      const inside = records.filter(record => record.offset >= start && record.offset < end);
      let at = 0;
      let first = true;
      return {
        file,
        next: async () => {
          if (first && inside.length === 0) {
            first = false;
            return { more: false };
          }
          first = false;
          const step = inside.slice(at, at + (options.step ?? inside.length));
          at += step.length;
          const batch: TranscriptBatch = {
            harness: 'claude',
            file,
            reset: options.reset === true,
            cursor: { byteOffset: 0, pendingBytes: 0 } as TranscriptBatch['cursor'],
            events: step.flatMap(record =>
              Array.from({ length: record.events }, (_, block) => event(record.offset, block)),
            ),
            observedInputs: [],
            issues: [],
            ...(options.raw === false
              ? {}
              : { rawRecords: step.map(record => ({ byteOffset: record.offset, bytes: new Uint8Array() })) }),
          };
          return { batch, more: at < inside.length };
        },
      };
    },
  };
};

/** `count` one-event records, `size` bytes apart. */
const evenly = (count: number, size = 100): FakeRecord[] =>
  Array.from({ length: count }, (_, index) => ({ offset: index * size, events: 1 }));

describe('readTranscriptPage', () => {
  it('answers an empty page when the range is empty', async () => {
    const source = fakeSource(evenly(5));
    should(await readTranscriptPage(source, 'f', 's', { from: 300, before: 300, limit: 10 })).eql({
      events: [],
      start: 300,
    });
    should(source.windows).eql([]);
  });

  it('stops at the first window that holds a full page, beginning at its first kept record', async () => {
    const source = fakeSource(evenly(100), { step: 7 });

    const page = await readTranscriptPage(source, 'f', 's', { from: 0, before: 9_000, limit: 5 }, [1_000], 4_000);

    should(places(page.events)).eql(['8500/0', '8600/0', '8700/0', '8800/0', '8900/0']);
    should(page.start).equal(8_500);
    should(source.windows).eql([8_000]);
  });

  it('widens until it reaches the floor, and then begins at the floor', async () => {
    const source = fakeSource(evenly(10));

    const page = await readTranscriptPage(source, 'f', 's', { from: 250, before: 900, limit: 50 }, [100, 300], 4_000);

    should(places(page.events)).eql(['300/0', '400/0', '500/0', '600/0', '700/0', '800/0']);
    should(page.start).equal(250);
    should(source.windows).eql([800, 600, 250]);
  });

  it('begins a page that found too little at its scan bound on the first record it read', async () => {
    const source = fakeSource([
      { offset: 0, events: 1 },
      { offset: 5_000, events: 0 },
      { offset: 9_000, events: 1 },
    ]);

    const page = await readTranscriptPage(source, 'f', 's', { from: 0, before: 9_500, limit: 5 }, [100], 6_000);

    should(places(page.events)).eql(['9000/0']);
    should(page.start).equal(5_000);
  });

  it('falls back to the first event, then to where the window began, when no raw record is reported', async () => {
    const withEvent = fakeSource([{ offset: 9_000, events: 1 }], { raw: false });
    const empty = fakeSource([], { raw: false });

    should(
      (await readTranscriptPage(withEvent, 'f', 's', { from: 0, before: 9_500, limit: 5 }, [100], 2_000)).start,
    ).equal(9_000);
    should((await readTranscriptPage(empty, 'f', 's', { from: 0, before: 9_500, limit: 5 }, [100], 2_000)).start).equal(
      7_500,
    );
  });

  it('refuses a file replaced while the page was read', async () => {
    const source = fakeSource(evenly(3), { reset: true });
    await should(readTranscriptPage(source, 'f', 's', { from: 0, before: 300, limit: 5 })).be.rejectedWith(
      /replaced while a page of it was read/,
    );
  });

  it('leaves out an event at or past the end, and counts one with no offset as the file’s start', async () => {
    const source: TranscriptSource = {
      ...fakeSource([]),
      window: (file: string) => ({
        file,
        next: async () => ({
          batch: {
            harness: 'claude',
            file,
            reset: false,
            cursor: { byteOffset: 0, pendingBytes: 0 } as TranscriptBatch['cursor'],
            events: [{ ...event(0), byteOffset: undefined }, event(50), event(500)],
            observedInputs: [],
            issues: [],
          },
          more: false,
        }),
      }),
    };

    const page = await readTranscriptPage(source, 'f', 's', { from: 0, before: 100, limit: 5 });

    should(page.events.map(item => item.byteOffset)).eql([undefined, 50]);
  });
});

/** A file of `text`, read as a harness handle does: at most `length` bytes from `offset`, fewer at the end. */
const bytesOf = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return async (offset: number, length: number): Promise<Uint8Array> => bytes.slice(offset, offset + length);
};

describe('where whole records end', () => {
  it('finds the byte after the last line feed, and the floor when there is none', async () => {
    const read = bytesOf('aaaa\nbbbb\ncc');
    should(await lastBoundary(read, 0, 13)).equal(10);
    should(await lastBoundary(read, 0, 10)).equal(10);
    // No line feed inside the range: the floor, which only makes the next read look at more bytes.
    should(await lastBoundary(read, 5, 8)).equal(5);
    // A scan bound shorter than the distance to the last line feed stops at the bound.
    should(await lastBoundary(read, 0, 13, 2)).equal(0);
  });

  it('ends a page after the record of its last event, or at the floor when it served none', async () => {
    const read = bytesOf('aaaa\nbbbbbb\ncc');
    should(await pageEnd(read, [event(5)], 0, 14)).equal(12);
    should(await pageEnd(read, [event(0)], 7, 14)).equal(7);
    should(await pageEnd(read, [], 3, 14)).equal(3);
    should(await pageEnd(read, [{ ...event(0), byteOffset: undefined }], 3, 14)).equal(3);
    // A record whose line feed is not written yet has no end of its own: the floor stands.
    should(await pageEnd(read, [event(13)], 9, 15)).equal(9);
  });

  it('ends a tail after the record of its last SERVED event, scanning to the file’s end rather than a size taken earlier', async () => {
    // Two records of 10 bytes; the size a caller knew (10) was taken before the second was appended and served.
    const bytes = bytesOf('aaaaaaaaa\nbbbbbbbbb\n');
    should(await tailEnd(bytes, [event(0), event(10)], 10)).equal(20);
    // A served record with no line feed (or no offset) has no end to give: the caller answers unreadable.
    should(await tailEnd(bytesOf('aaaaaaaaa'), [event(0)], 9)).be.undefined();
    should(await tailEnd(bytes, [{ ...event(0), byteOffset: undefined }], 20)).be.undefined();
  });

  it('ends an empty tail after the last line feed of the file, scanning from byte zero not from the size', async () => {
    // A whole record then half of another: the end is the whole one's, never the size inside the half.
    should(await tailEnd(bytesOf('aaaaaaaaa\nbbbb'), [], 14)).equal(10);
    // A file that is only the half of a first record ends at zero.
    should(await tailEnd(bytesOf('aaaa'), [], 4)).equal(0);
  });

  it('keeps looking past a first chunk with no line feed, and gives up where the file ends', async () => {
    const long = 'x'.repeat(70_000);
    should(await pageEnd(bytesOf(`${long}\nrest`), [event(0)], 0, 70_005)).equal(70_001);
    should(await pageEnd(bytesOf(long), [event(0)], 4, 70_000)).equal(4);
    // A handle that answers nothing (the file shrank) ends the scan.
    should(await pageEnd(async () => new Uint8Array(), [event(0)], 2, 100)).equal(2);
  });

  it('reads the newest whole records forward, with the bytes the window went through minus its partial line as end', async () => {
    const batches: TranscriptBatch[] = [10, 20, 30].map((offset, index) => ({
      harness: 'claude',
      file: 'f',
      reset: false,
      cursor: { byteOffset: offset + 10 + (index === 2 ? 4 : 0), pendingBytes: index === 2 ? 4 : 0 },
      events: [event(offset)],
      observedInputs: [],
      issues: [],
    }));
    let step = 0;
    const source = {
      ...fakeSource([]),
      window: (file: string, options: TranscriptWindowOptions): TranscriptWindow => {
        should(options.start).eql({ at: 'offset', byteOffset: 10 });
        // One step past the per-record bound, so a record larger than it is dropped by the window, never waited on.
        should(options.end).equal(10 + 64 * 1024 * 1024 + 8 * 1024 * 1024);
        return {
          file,
          next: async () => {
            const batch = batches[step];
            step += 1;
            return { ...(batch === undefined ? {} : { batch }), more: step < batches.length };
          },
        };
      },
    };

    const all = await readTranscriptForward(source, 'f', 's', 10, 10);
    should(places(all?.events ?? [])).eql(['10/0', '20/0', '30/0']);
    should(all?.start).equal(10);
    // The half-written line after the last record is not counted: 30 + 10 is where whole records stop.
    should(all?.end).equal(40);

    step = 0;
    const cut = await readTranscriptForward(source, 'f', 's', 10, 2);
    should(places(cut?.events ?? [])).eql(['20/0', '30/0']);
    // Cut to the newest two: start says it did not begin at the byte asked for.
    should(cut?.start).equal(20);
  });

  it('answers nothing for a file that was replaced under the read, or one that gave no batch at all', async () => {
    const reset = fakeSource(evenly(3), { reset: true });
    should(await readTranscriptForward(reset, 'f', 's', 0, 10)).be.undefined();
    should(await readTranscriptForward(fakeSource([]), 'f', 's', 0, 10)).be.undefined();
  });
});
