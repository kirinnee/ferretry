// The ACP transcript writer on the real state port at the edges the happy path never reaches: a message longer than one record
// holds, a hold that outgrows its size, a record given up after its tries (a cut message with it), a gap that cannot be written
// either, a masker that answers with lines, or fails after the message was masked, and a tool-pairing reset that cannot be
// written. Only the outside edge (the state port's append, the masker) misbehaves; the files are the real adapter's.
import { afterEach, describe, expect, test } from 'bun:test';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import { ACP_TRANSCRIPTS, MAX_RECORD_TEXT, type AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { realClock } from '../support/clock.ts';
import { FERRET, until, world, type World } from '../support/world.ts';

const AT = '2026-12-21T00:00:00.000Z';
const said = (text: string, seq?: number): AcpRecord => ({
  v: 1,
  at: AT,
  kind: 'assistant',
  text,
  ...(seq === undefined ? {} : { seq }),
});
const plain: Redaction = { read: async fn => await fn({ text: (value: string) => value } as never) };

const worlds: World[] = [];
const writers: TranscriptFiles[] = [];
afterEach(async () => {
  for (const writer of writers.splice(0)) writer.stop();
  for (const made of worlds.splice(0)) await made.done();
});

/** The real state port, with a switch that makes the append refuse (a full disk) and a count of the appends made. */
async function disk() {
  const made = await world();
  worlds.push(made);
  const control = { refusing: false, appends: 0 };
  const state = {
    ...made.state,
    append: async (...args: Parameters<StatePort['append']>) => {
      control.appends += 1;
      if (control.refusing) throw Object.assign(new Error('/private/path: no space left'), { code: 'ENOSPC' });
      return await made.state.append(...args);
    },
  } as unknown as StatePort;
  return { made, control, state };
}
const writer = (state: StatePort, redaction: Redaction, retry = {}): TranscriptFiles => {
  const files = new TranscriptFiles(realClock, state, redaction, retry);
  writers.push(files);
  return files;
};

describe('a message longer than one record holds', () => {
  test('is cut in order without splitting a character, each piece numbered, and its seq is kept once the last piece is in', async () => {
    const { state } = await disk();
    const files = writer(state, plain);
    // The cut would fall between the two halves of the emoji: it moves back one, so the pair stays whole.
    const text = `${'a'.repeat(MAX_RECORD_TEXT - 1)}😀${'b'.repeat(10)}`;
    await files.append('f.1', [said(text, 4)]);
    await files.settled('f.1');
    const read = await files.records('f.1', 10);
    expect(read).toHaveLength(2);
    expect(read.map(entry => (entry.kind === 'assistant' ? entry.piece : undefined))).toEqual([
      { index: 0, of: 2 },
      { index: 1, of: 2 },
    ]);
    expect(read.map(entry => (entry.kind === 'assistant' ? entry.text : '')).join('')).toBe(text);
    expect(read[0]?.kind === 'assistant' && read[0].text.endsWith('a')).toBe(true);
    expect(await files.highSeq('f.1')).toBe(4);
  });
});

describe('the high seq of a file whose kept marker is behind its records', () => {
  test('counts a whole block of pieces or a gap, and never a piece whose earlier piece is missing', async () => {
    const { made } = await disk();
    const piece = (index: number, of: number, seq: number, text = 'x'): AcpRecord =>
      ({
        ...said(text, seq),
        piece: { index, of },
      }) as AcpRecord;
    const write = async (name: string, records: readonly AcpRecord[]) => {
      for (const entry of records) await made.state.append(ACP_TRANSCRIPTS, entry, name);
    };
    const files = writer(made.state, plain);
    // A whole block (0 then 1 of 2) is evidence; a lone later piece (2 of 3 with no 0 or 1 before it) is not.
    await write('whole', [piece(0, 2, 5), piece(1, 2, 5)]);
    expect(await files.highSeq('whole')).toBe(5);
    await write('orphan', [piece(2, 3, 9)]);
    expect(await files.highSeq('orphan')).toBe(0);
    // A piece that does not follow the one before it (index jumps) leaves its block unproved.
    await write('jump', [piece(0, 3, 7), piece(2, 3, 7)]);
    expect(await files.highSeq('jump')).toBe(0);
    // A block that stopped half way holds back every later one until a gap says what was lost; then a whole block counts.
    await write('later', [piece(0, 3, 6), piece(0, 2, 8), piece(1, 2, 8)]);
    expect(await files.highSeq('later')).toBe(0);
    await write('gapped', [
      piece(0, 3, 6),
      { v: 1, at: AT, kind: 'gap', missing: 2, bytes: 9, seq: 6 },
      piece(0, 2, 8),
      piece(1, 2, 8),
    ]);
    expect(await files.highSeq('gapped')).toBe(8);
  });
});

describe('a hold that outgrows its size', () => {
  test('says the rest as one gap instead of keeping it, and the file takes the held records and the gap when writes work again', async () => {
    const { control, state } = await disk();
    const files = writer(state, plain, { delaysMs: [5], maxHeldBytes: 600 });
    control.refusing = true;
    await files.append('f.2', [said('first')]);
    await until(() => files.failing('f.2') !== undefined);
    await files.append('f.2', [said('y'.repeat(2000)), said('z'.repeat(2000))]);
    control.refusing = false;
    await files.settled('f.2');
    const read = await files.records('f.2', 10);
    expect(read.map(entry => entry.kind)).toEqual(['assistant', 'gap']);
    expect(read[1]).toMatchObject({ kind: 'gap', missing: 2 });
    expect(files.failing('f.2')).toBeUndefined();
  });
});

describe('a record the file never takes', () => {
  test('is given up with the rest of its cut message, said as a gap with its seq, and the gap itself waits for the disk', async () => {
    const { control, state } = await disk();
    const files = writer(state, plain, { delaysMs: [5], maxTries: 1 });
    control.refusing = true;
    const text = `${'q'.repeat(MAX_RECORD_TEXT)}tail`;
    await files.append('f.3', [said(text, 11), said('after', 12)]);
    // The first piece is given up with the piece behind it; the gap that says so cannot be written either, so it waits.
    await until(() => control.appends >= 2);
    expect(files.failing('f.3')).toBe('ENOSPC');
    control.refusing = false;
    await files.settled('f.3');
    const read = await files.records('f.3', 10);
    expect(read[0]).toMatchObject({ kind: 'gap', missing: 2, seq: 11 });
    expect(
      read.filter(entry => entry.kind === 'assistant').map(entry => entry.kind === 'assistant' && entry.text),
    ).toEqual(['after']);
    expect(files.failing('f.3')).toBeUndefined();
    expect(await files.highSeq('f.3')).toBe(12);
  });
});

describe('the masker that checks a message again as it is written', () => {
  const secret = 'sk-hold-secret-value';
  const hidden = (value: string): string => value.split(secret).join('[vault]');

  test('uses the sliced lines when the masker has them', async () => {
    const { state } = await disk();
    const files = writer(state, {
      read: async fn =>
        await fn({
          text: hidden,
          lines: () => ['sync'],
          linesAsync: async (lines: readonly string[]) => lines.map(hidden),
        } as never),
    });
    await files.append('f.4', [said(`the key is ${secret}`)]);
    const [entry] = await files.records('f.4', 1);
    expect(entry).toMatchObject({ kind: 'assistant', text: 'the key is [vault]' });
  });

  test('uses the plain lines when the masker has no sliced ones', async () => {
    const { state } = await disk();
    const files = writer(state, {
      read: async fn => await fn({ text: hidden, lines: (lines: readonly string[]) => lines.map(hidden) } as never),
    });
    await files.append('f.5', [said(`again ${secret}`)]);
    const [entry] = await files.records('f.5', 1);
    expect(entry).toMatchObject({ kind: 'assistant', text: 'again [vault]' });
  });

  test('a masker that fails the second time writes nothing yet, and the record goes in masked on the next try', async () => {
    const { state } = await disk();
    let reads = 0;
    const files = writer(
      state,
      {
        read: async fn => {
          reads += 1;
          if (reads === 2) throw new Error('the vault went away');
          return await fn({ text: hidden } as never);
        },
      },
      { delaysMs: [5] },
    );
    await files.append('f.6', [said(`retried ${secret}`)]);
    await files.settled('f.6');
    const read = await files.records('f.6', 10);
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ kind: 'assistant', text: 'retried [vault]' });
    expect(reads).toBeGreaterThanOrEqual(3);
  });
});

describe('a tool-pairing reset that cannot be written', () => {
  test('stops the start, rather than leaving old calls unpaired without a word', async () => {
    const { control, state } = await disk();
    const files = writer(state, plain, { delaysMs: [60_000] });
    const name = files.nameOf(FERRET, 'earlier-session');
    await files.append(name, [said('an earlier turn')]);
    await files.settled(name);
    expect(await files.latest(FERRET)).toBe(name);
    control.refusing = true;
    await expect(files.toolIds(FERRET)).rejects.toThrow('tool pairing gap could not be written');
  });
});
