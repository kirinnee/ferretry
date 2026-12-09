import { describe, it } from 'bun:test';
import { state as hostState } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { FerretIndexFile } from '../../../contract/index.ts';
import { journalLinesAt } from '../../../daemon/adapters/storage/journal-read.ts';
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

  it('should read the lines near the end of a 100k-line journal reading at most 64 KiB', async () => {
    // Arrange
    const { state, counter, first } = await grown(LINES);
    const total = first.findSession(id)?.journal?.size;
    counter.bytes = 0;

    // Act
    const found = await journalLinesAt(state, id, new Set([LINES - 3, LINES - 1]), total);

    // Assert
    should(total).equal(LINES);
    should(counter.bytes).be.belowOrEqual(64 * KIB);
    should([...found.keys()].sort((a, b) => a - b)).deepEqual([LINES - 3, LINES - 1]);
    should((found.get(LINES - 1) as { sequence: number }).sequence).equal(LINES);
  });

  it('should still find a position far from the end', async () => {
    // Arrange
    const { state } = await grown(3_000);

    // Act
    const found = await journalLinesAt(state, id, new Set([0, 10]), 3_000);

    // Assert
    should((found.get(10) as { sequence: number }).sequence).equal(11);
    should((found.get(0) as { sequence: number }).sequence).equal(1);
  });
});
