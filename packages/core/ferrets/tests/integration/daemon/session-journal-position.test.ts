import { describe, it } from 'bun:test';
import { state as hostState } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { FerretIndexFile } from '../../../contract/index.ts';
import { JOURNAL_PAGE_BYTES, journalLinesAt } from '../../../daemon/adapters/storage/journal-read.ts';
import { ListedSessionIndex } from '../../../daemon/adapters/storage/listed-session-index.ts';
import { DaemonStorage } from '../../../daemon/adapters/storage/session-storage.ts';
import { StateSqliteIndex } from '../../../daemon/adapters/storage/sqlite-index.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { RecordingLog, SESSION_STORE_FILES, sessionConfig, sessionState, T0 } from '../../support/daemon/storage.ts';

/** The bytes the kernel's own file adapter hands out: every read path of the host fs, counted. */
function countingFs() {
  const inner = hostState.createMemoryHostFs();
  const counter = { bytes: 0 };
  const fs: hostState.MemoryHostFs = {
    ...inner,
    readText: async path => {
      const text = await inner.readText(path);
      counter.bytes += text === undefined ? 0 : new TextEncoder().encode(text).byteLength;
      return text;
    },
    readBytes: async path => {
      const bytes = await inner.readBytes(path);
      counter.bytes += bytes?.byteLength ?? 0;
      return bytes;
    },
    readTail: async (path, maxBytes) => {
      const tail = await inner.readTail(path, maxBytes);
      counter.bytes += tail?.bytes.byteLength ?? 0;
      return tail;
    },
    readRange: async (path, offset, length) => {
      const read = await inner.readRange(path, offset, length);
      counter.bytes += read?.bytes.byteLength ?? 0;
      return read;
    },
    streamBytes: async (path, chunkBytes, onChunk, maxLineBytes) =>
      await inner.streamBytes(
        path,
        chunkBytes,
        async chunk => {
          counter.bytes += chunk.byteLength;
          await onChunk(chunk);
        },
        maxLineBytes,
      ),
  };
  return { fs, counter };
}

const HOME = '/home/journal-position';
const KIB = 1024;
const LINES = 100_000;

const idText = 'wren-journal';
const id = parseSessionId(idText);
const journalPath = `${hostState.pluginStateRoot(HOME, 'ferrets')}/${idText}/history.jsonl`;

function line(sequence: number): string {
  return JSON.stringify({
    format: 1,
    schemaVersion: 1,
    sequence,
    sessionId: idText,
    time: T0,
    type: 'tick',
    data: { n: sequence },
  });
}

/** A storage over the real state port on a counting in-memory disk; the index outlives each storage (a restart keeps it). */
async function world() {
  const { fs, counter } = countingFs();
  const indexFolder = new MemoryStateFolder();
  const state = hostState.createStatePort({ home: HOME, pluginId: 'ferrets', files: SESSION_STORE_FILES, fs });
  const open = async () => {
    const index = new ListedSessionIndex(
      new StateSqliteIndex(indexFolder.port(SESSION_STORE_FILES).sqlite(FerretIndexFile)),
    );
    const storage = new DaemonStorage(state, { now: () => T0 }, new RecordingLog(), index);
    await storage.loadArchive();
    return storage;
  };
  const first = await open();
  await first.writeConfig(id, sessionConfig(idText));
  await first.writeState(id, sessionState(idText));
  await first.append(id, 'tick', { n: 1 });
  return { fs, counter, state, open, first };
}

/** The journal grown to `count` lines in place (the way an old daemon left it), then indexed once. */
async function grown(count: number, tornTail = false) {
  const made = await world();
  const lines = Array.from({ length: count }, (_, at) => line(at + 1));
  made.fs.seed(journalPath, `${lines.join('\n')}\n${tornTail ? '{"format":1,"schemaVersion":1,"seq' : ''}`);
  await made.first.syncSession(id);
  return { ...made, storage: await made.open() };
}

/** Every sequence the journal file holds, in order. */
async function sequencesOf(fs: hostState.MemoryHostFs): Promise<number[]> {
  const text = (await fs.readText(journalPath)) ?? '';
  return text
    .split('\n')
    .filter(entry => entry !== '')
    .map(entry => (JSON.parse(entry) as { sequence: number }).sequence);
}

describe('session journal — append and read by position', () => {
  it('should append to a 100k-line journal reading at most 64 KiB, and keep the sequences gap-free', async () => {
    // Arrange
    const { storage, counter } = await grown(LINES);
    counter.bytes = 0;

    // Act
    const first = await storage.append(id, 'tick', { n: LINES + 1 });
    const second = await storage.append(id, 'tick', { n: LINES + 2 });
    const history = await storage.appendHistory(id, 'tick', { n: LINES + 3 });

    // Assert
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should([first?.sequence, second?.sequence, history.sequence]).deepEqual([LINES + 1, LINES + 2, LINES + 3]);
  });

  it('should append through appendHistory first on a 100k-line journal reading at most 64 KiB', async () => {
    // Arrange
    const { storage, counter } = await grown(LINES);
    counter.bytes = 0;

    // Act
    const history = await storage.appendHistory(id, 'tick', { n: LINES + 1 });
    const next = await storage.appendHistory(id, 'tick', { n: LINES + 2 });

    // Assert
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should([history.sequence, next.sequence]).deepEqual([LINES + 1, LINES + 2]);
  });

  it('should recover a torn last line and number the next event without a gap', async () => {
    // Arrange
    const { storage, fs } = await grown(2_000, true);

    // Act
    const event = await storage.append(id, 'tick', { n: 2_001 });

    // Assert
    should(event?.sequence).equal(2_001);
    const text = (await fs.readText(journalPath)) ?? '';
    const sequences = text
      .split('\n')
      .filter(entry => entry !== '')
      .map(entry => (JSON.parse(entry) as { sequence: number }).sequence);
    should(sequences).deepEqual(Array.from({ length: 2_001 }, (_, at) => at + 1));
    // The pointer the append wrote is the bytes the torn line's place now holds, never past the end: the event reads back.
    const page = await storage.replay(id, 2_000, 5);
    should(page.events.map(entry => entry.sequence)).deepEqual([2_001]);
    const next = await storage.append(id, 'tick', { n: 2_002 });
    should((await storage.replay(id, 2_001, 5)).events.map(entry => entry.sequence)).deepEqual([next?.sequence]);
  });

  it('should number the next event after the journal when the index row is one line behind (crash before the row)', async () => {
    // Arrange: 500 lines indexed, then a 501st reached the journal but not the row
    const { fs, open } = await grown(500);
    fs.seed(journalPath, `${Array.from({ length: 501 }, (_, at) => line(at + 1)).join('\n')}\n`);
    const restarted = await open();

    // Act
    const event = await restarted.append(id, 'tick', { n: 502 });

    // Assert
    should(event?.sequence).equal(502);
    should(await sequencesOf(fs)).deepEqual(Array.from({ length: 502 }, (_, at) => at + 1));
  });

  it('should number the next event after a line an outside writer appended between two appends', async () => {
    // Arrange
    const { storage, fs } = await grown(500);
    const before = await storage.append(id, 'tick', { n: 501 });
    const text = (await fs.readText(journalPath)) ?? '';
    fs.seed(journalPath, `${text}${line(502)}\n`);

    // Act
    const after = await storage.append(id, 'tick', { n: 503 });

    // Assert
    should([before?.sequence, after?.sequence]).deepEqual([501, 503]);
    should(await sequencesOf(fs)).deepEqual(Array.from({ length: 503 }, (_, at) => at + 1));
  });

  it('should read the first line of a 100k-line journal reading at most 64 KiB', async () => {
    // Arrange — the pointer a line holds is its first byte and its length, whatever the journal's size.
    const { state, counter } = await grown(LINES);
    counter.bytes = 0;

    // Act
    const found = await journalLinesAt(state, id, [{ byteOffset: 0, byteLength: Buffer.byteLength(line(1)) }]);

    // Assert
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should((found.get(0) as { sequence: number }).sequence).equal(1);
  });

  it('should read a line in the middle of a 100k-line journal by its own bytes', async () => {
    // Arrange
    const { state, counter } = await grown(LINES);
    const at = 40_000;
    const offset = Buffer.byteLength(Array.from({ length: at }, (_, n) => line(n + 1)).join('\n')) + 1;
    counter.bytes = 0;

    // Act
    const found = await journalLinesAt(state, id, [
      { byteOffset: offset, byteLength: Buffer.byteLength(line(at + 1)) },
    ]);

    // Assert
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should((found.get(offset) as { sequence: number }).sequence).equal(at + 1);
  });

  it('should answer the first events of a 100k-line journal reading at most 64 KiB', async () => {
    // Arrange
    const { storage, counter } = await grown(LINES);
    counter.bytes = 0;

    // Act
    const page = await storage.replay(id, 0, 3);

    // Assert
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should(page.events.map(event => event.sequence)).deepEqual([1, 2, 3]);
    should(page.hasMore).be.true();
  });

  it('should read the journal again from its first byte when the last pointer no longer proves', async () => {
    // Arrange — the first line goes, so every offset the index holds moved: it is not believed.
    const { storage, fs } = await grown(100);
    const text = (await fs.readText(journalPath)) ?? '';
    fs.seed(journalPath, text.slice(text.indexOf('\n') + 1));

    // Act
    const page = await storage.replay(id, 0, 3);

    // Assert
    should(page.events.map(event => event.sequence)).deepEqual([2, 3, 4]);
  });
});

describe('session journal — replay by pages', () => {
  /** A storage over a journal of `count` lines that no index has seen, the state port spied, the loop yielding a counted turn. */
  async function replayWorld(count: number) {
    const { fs, state } = await world();
    const lines = Array.from({ length: count }, (_, at) => line(at + 1));
    fs.seed(journalPath, `${lines.join('\n')}\n`);
    const spy = { ranges: 0, maxBytes: 0, maxLines: 0, whole: 0 };
    const spied: typeof state = {
      ...state,
      range: async (file, options) => {
        const range = await state.range(file, options);
        spy.ranges += 1;
        spy.maxBytes = Math.max(spy.maxBytes, options.length);
        spy.maxLines = Math.max(spy.maxLines, range?.lines.length ?? 0);
        return range;
      },
      lines: (file, name) => {
        spy.whole += 1;
        return state.lines(file, name);
      },
      records: async (file, name) => {
        spy.whole += 1;
        return await state.records(file, name);
      },
      tail: async (file, options) => {
        spy.whole += 1;
        return await state.tail(file, options);
      },
    };
    // A slice is the work between two hand-backs, counted in page reads — a count, so a loaded box cannot fail it.
    const slices: number[] = [];
    let sliceStart = 0;
    const yieldToLoop = async () => {
      slices.push(spy.ranges - sliceStart);
      await new Promise<void>(resolve => setImmediate(resolve));
      sliceStart = spy.ranges;
    };
    const index = new ListedSessionIndex(
      new StateSqliteIndex(new MemoryStateFolder().port(SESSION_STORE_FILES).sqlite(FerretIndexFile)),
    );
    const storage = new DaemonStorage(spied, { now: () => T0 }, new RecordingLog(), index, undefined, yieldToLoop);
    await storage.loadArchive();
    return { storage, spy, slices, count, begin: () => (sliceStart = spy.ranges) };
  }

  it('should replay a 100k-line journal a page at a time: no read over a page, no whole-journal read, the loop handed back between pages', async () => {
    // Arrange
    const { storage, spy, slices, begin } = await replayWorld(LINES);

    // Act
    begin();
    const page = await storage.replay(id, 0, 1_000);

    // Assert — the index was made from the journal in pages of at most 64 KiB, none read whole.
    should(page.events).have.length(1_000);
    should(spy.whole).equal(0);
    should(spy.maxBytes).be.belowOrEqual(JOURNAL_PAGE_BYTES);
    const pages = Math.floor((Buffer.byteLength(line(LINES)) * LINES) / JOURNAL_PAGE_BYTES);
    should(spy.maxLines).be.belowOrEqual(Math.ceil(JOURNAL_PAGE_BYTES / (Buffer.byteLength(line(1)) + 1)));
    should(slices.length).be.aboveOrEqual(pages - 2);
    // The loop is handed back after every page: no stretch of work between two hand-backs reads more than one page (M).
    should(Math.max(...slices)).be.belowOrEqual(1);
    should(storage.findSession(id)?.lastSequence).equal(LINES);
  });

  it('should leave a second replay of the same journal reading no journal page at all', async () => {
    // Arrange
    const { storage, spy } = await replayWorld(5_000);
    await storage.replay(id, 0, 10);
    const before = spy.ranges;

    // Act
    const page = await storage.replay(id, 4_000, 10);

    // Assert — only the row's last pointer is proved and the ten asked lines are read.
    should(page.events.map(event => event.sequence)).deepEqual(Array.from({ length: 10 }, (_, at) => 4_001 + at));
    should(spy.ranges - before).be.belowOrEqual(4);
  });
});

describe('session journal — lines after the last good event', () => {
  it('should not count lines after the last good event again on every replay', async () => {
    // Arrange: 500 good lines, then two lines that pass the file check but are bad events (sequences already used)
    const { storage, fs } = await grown(500);
    const text = (await fs.readText(journalPath)) ?? '';
    fs.seed(journalPath, `${text}${line(500)}\n${line(499)}\n`);
    await storage.replay(id, 0, 10);
    const settled = storage.findSession(id);

    // Act
    for (let at = 0; at < 20; at += 1) await storage.replay(id, 0, 10);
    const after = storage.findSession(id);
    const next = await storage.append(id, 'tick', { n: 501 });

    // Assert — the row's counts are the journal's, not the number of replays; the next event is 501
    should([settled?.journal?.size, settled?.journalLine]).deepEqual([502, 503]);
    should([after?.journal?.size, after?.journalLine]).deepEqual([502, 503]);
    should(next?.sequence).equal(501);
    should(storage.findSession(id)?.journal?.size).equal(503);
  });
});
