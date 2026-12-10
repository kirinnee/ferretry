import { describe, expect, it } from 'bun:test';
import { MAX_STATE_RANGE_BYTES, type StatePort } from '@ferretry/kernel/contract';
import { state as hostState } from '@ferretry/kernel/host';
import { FerretHistoryFiles } from '../../../contract/index.ts';
import { JournalEnds, journalPages } from '../../../daemon/adapters/storage/journal-read.ts';
import { parseSessionId } from '../../../daemon/lib/session-id.ts';
import { sameFingerprint } from '../../../daemon/adapters/storage/session-storage-support.ts';

const HOME = '/home/journal-read-edges';
const idText = 'wren-edges';
const id = parseSessionId(idText);
const journalPath = `${hostState.pluginStateRoot(HOME, 'ferrets')}/${idText}/history.jsonl`;
const T0 = '2026-11-06T12:00:00.000Z';

const record = (sequence: number, data: unknown = { n: sequence }): string =>
  JSON.stringify({ format: 1, schemaVersion: 1, sequence, sessionId: idText, time: T0, type: 'tick', data });

/** The real state port over an in-memory disk holding `journal` as the session's history. */
function journalWith(journal: string) {
  const fs = hostState.createMemoryHostFs();
  fs.seed(journalPath, journal);
  const state = hostState.createStatePort({ home: HOME, pluginId: 'ferrets', files: [FerretHistoryFiles], fs });
  return { fs, state };
}

describe('a journal read a page at a time', () => {
  it('widens the window until a line longer than a page fits, and hands it over whole', async () => {
    const { state } = journalWith(`${record(1, { filler: 'x'.repeat(5000) })}\n${record(2)}\n`);
    const asked: number[] = [];
    const watched = {
      ...state,
      range: async (...args: Parameters<StatePort['range']>) => {
        asked.push(args[1].length ?? 0);
        return await state.range(...args);
      },
    } as StatePort;

    const lines: unknown[] = [];
    for await (const page of journalPages(watched, id, 0, 1024)) for (const line of page.lines) lines.push(line.value);

    expect(lines.map(line => (line as { sequence: number }).sequence)).toEqual([1, 2]);
    expect(asked.slice(0, 4)).toEqual([1024, 2048, 4096, 8192]);
  });

  it('refuses a journal member holding a line no read can hold as damaged, by sentence, instead of reading it', async () => {
    const { state } = journalWith(`${record(1, { filler: 'x'.repeat(MAX_STATE_RANGE_BYTES + 1024) })}\n`);

    const read = async () => {
      for await (const page of journalPages(state, id)) void page;
    };

    // CORE-70: a range read verifies the whole member first, so the over-cap line is the member's damage (as a boot check
    // found it before), never a window the read widens and gives up on.
    await expect(read()).rejects.toThrow('cannot be read');
    await expect(read()).rejects.toThrow('record exceeds the maximum encoded size');
  });
});

describe('where a journal ends, as a daemon keeps it between appends', () => {
  it('knows no end for a journal whose bytes hold no whole record, and none when its last bytes cannot be read', async () => {
    const torn = journalWith(record(1).slice(0, 40));
    const readable = journalWith(`${record(1)}\n${record(2)}\n`);
    const failing = { ...readable.state, tail: async () => Promise.reject(new Error('disk fell over')) } as StatePort;

    expect(await new JournalEnds(torn.state).seed(id)).toBeUndefined();
    expect(await new JournalEnds(failing).seed(id)).toBeUndefined();
    expect(await new JournalEnds(readable.state).seed(id)).toMatchObject({ lastSequence: 2 });
  });

  it('continues the sequence by reading the journal through when its end cannot be read from its last bytes', async () => {
    const { state, fs } = journalWith(`${record(1)}\n${record(2)}\n${record(3)}\n`);
    const failing = { ...state, tail: async () => Promise.reject(new Error('disk fell over')) } as StatePort;

    const event = await new JournalEnds(failing).appendHistory(id, 'tick', { n: 4 }, T0);

    expect(event.sequence).toBe(4);
    expect((await fs.readText(journalPath))?.trim().split('\n')).toHaveLength(4);
  });

  it('forgets an end whose file is not the size the append says it left', async () => {
    const { state } = journalWith(`${record(1)}\n`);
    const ends = new JournalEnds(state);
    await ends.seed(id);
    expect(await ends.held(id)).toBeDefined();

    await ends.wrote(id, {
      before: 0,
      placed: { offset: 0, length: 10_000 } as never,
      lines: 1,
      lastSequence: 1,
    });

    expect(await ends.held(id)).toBeUndefined();
  });
});

describe('whether two looks at a journal file are the same file', () => {
  const look = { device: '1', inode: '2', size: 3, modifiedAtMs: 4 };

  it('says so only when device, inode, size and modification time all agree', () => {
    expect(sameFingerprint(look, { ...look })).toBe(true);
    expect(sameFingerprint(look, { ...look, modifiedAtMs: 5 })).toBe(false);
    expect(sameFingerprint(look, { ...look, size: 4 })).toBe(false);
    expect(sameFingerprint(look, null)).toBe(false);
    expect(sameFingerprint(null, null)).toBe(true);
  });
});
