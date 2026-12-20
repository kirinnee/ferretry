import { describe, expect, test } from 'bun:test';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import type { AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';

const AT = '2026-12-01T00:00:00.000Z';
const said = (text: string, seq?: number): AcpRecord => ({
  v: 1,
  at: AT,
  kind: 'assistant',
  text,
  ...(seq === undefined ? {} : { seq }),
});
const plain: Redaction = { read: async fn => await fn({ text: (value: string) => value } as never) };

/** A state that refuses `refuse` writes (by count or by switch) and keeps what it was given. */
function disk() {
  const written: AcpRecord[] = [];
  const control = { refusing: false, code: undefined as string | undefined };
  const state = {
    append: async (_file: unknown, entry: AcpRecord) => {
      if (control.refusing) throw Object.assign(new Error('/secret/path/x: no space'), { code: control.code });
      written.push(entry);
    },
    update: async () => ({ ok: true, value: undefined }),
    read: async () => ({ ok: true, value: undefined }),
    tail: async () => ({ records: written, unreadable: 0 }),
  } as unknown as StatePort;
  return { written, control, state };
}
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 300 && !done(); turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  expect(done()).toBe(true);
};

describe('a record the runner cannot write is held and tried again, never lost without a word', () => {
  test('held in order while the disk refuses, and in the file, in order, once it takes writes: no gap when nothing was given up', async () => {
    const { written, control, state } = disk();
    const files = new TranscriptFiles(state, plain, { delaysMs: [5] });
    control.refusing = true;
    control.code = 'ENOSPC';
    await files.append('f', [said('one')]);
    await files.append('f', [said('two')]);
    expect(written).toEqual([]);
    // Said in fixed words and the code, never the error's own words (they carry a path).
    expect(files.failing('f')).toBe('ENOSPC');
    control.refusing = false;
    await until(() => written.length === 2);
    expect(written.map(record => (record as { text: string }).text)).toEqual(['one', 'two']);
    await files.settled('f');
    expect(files.failing('f')).toBeUndefined();
  });

  test('what cannot be held is counted, and ONE gap record says how much once writes work again, in its place', async () => {
    const { written, control, state } = disk();
    const files = new TranscriptFiles(state, plain, { delaysMs: [5], maxHeldBytes: 200 });
    control.refusing = true;
    await files.append('f', [said('first')]);
    for (const word of ['x'.repeat(150), 'y'.repeat(150), 'z'.repeat(150)]) await files.append('f', [said(word)]);
    control.refusing = false;
    await until(() => written.length >= 2);
    await files.settled('f');
    // What fitted is written first; the three that did not are one gap behind it, with their count and weight.
    expect(written.map(record => record.kind)).toEqual(['assistant', 'gap']);
    const gap = written[1] as Extract<AcpRecord, { kind: 'gap' }>;
    expect(gap.missing).toBe(3);
    expect(gap.bytes).toBeGreaterThan(400);
  });

  test('a record the file will never take is given up after its tries, said as a gap, and the rest is written', async () => {
    const { written, state } = disk();
    let calls = 0;
    const poisoned = {
      ...state,
      append: async (file: unknown, entry: AcpRecord) => {
        calls += 1;
        if ((entry as { text?: string }).text === 'poison') throw new Error('schema');
        return await (state.append as unknown as (...args: unknown[]) => Promise<void>)(file, entry);
      },
    } as unknown as StatePort;
    const files = new TranscriptFiles(poisoned, plain, { delaysMs: [1], maxTries: 3 });
    await files.append('f', [said('poison'), said('after')]);
    await until(() => written.length === 2);
    expect(written.map(record => record.kind)).toEqual(['assistant', 'gap']);
    expect(calls).toBeGreaterThanOrEqual(4);
  });

  test('a masker that fails writes nothing, says so, and writes once it works', async () => {
    const { written, state } = disk();
    let down = true;
    const flaky: Redaction = {
      read: async fn => {
        if (down) throw new Error('the vault is closed');
        return await fn({ text: (value: string) => value } as never);
      },
    };
    const files = new TranscriptFiles(state, flaky, { delaysMs: [5] });
    await files.append('f', [said('one')]);
    expect(written).toEqual([]);
    expect(files.failing('f')).toBe('masks unavailable');
    down = false;
    await until(() => written.length === 1);
  });

  test('an append that works leaves the file not failing', async () => {
    const { written, state } = disk();
    const files = new TranscriptFiles(state, plain);
    await files.append('f', [said('one', 3)]);
    expect(written).toHaveLength(1);
    expect(files.failing('f')).toBeUndefined();
  });
});
