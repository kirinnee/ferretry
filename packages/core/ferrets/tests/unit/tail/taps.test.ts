import { describe, expect, test } from 'bun:test';
import { type Result, err, ok } from '@ferretry/std';
import type { TranslatorInput } from '../../../contract/index.ts';
import type { IngestFailure, Ingested, TailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { MAX_LINE_BYTES, READ_CHUNK_BYTES, createTap } from '../../../tail/lib/taps.ts';
import { line, memoryFiles } from './support.ts';

const ingested = (offset: number): Ingested => ({
  stored: 1,
  duplicates: 0,
  merged: 0,
  gaps: 0,
  proofs: 0,
  changed: [],
  cursor: 'c',
  offset,
});

/** A runtime that "consumes" whole lines and keeps the position the way the real one does. */
function fakeRuntime(script: (Result<Ingested, IngestFailure> | 'whole-lines' | 'timeout-after-save')[] = []) {
  const state = { position: 0, calls: [] as { from: number; length: number; file: string }[] };
  const runtime: Pick<TailRuntime<never>, 'ingest' | 'position'> = {
    position: () => state.position,
    ingest: async (input: TranslatorInput<never>) => {
      if (input.input.source !== 'transcript') throw new Error('transcript only');
      const { bytes, from, file } = input.input;
      state.calls.push({ from, length: bytes.length, file });
      const next = script.shift() ?? 'whole-lines';
      if (next === 'timeout-after-save') {
        // The deadline answered the caller, but the late save still moved the runtime on.
        state.position = from + bytes.lastIndexOf(10) + 1;
        return err({ kind: 'timeout', lane: 'translate' });
      }
      if (next !== 'whole-lines') {
        if (next.ok) state.position = next.value.offset;
        return next;
      }
      const last = bytes.lastIndexOf(10);
      const offset = from + last + 1;
      state.position = offset;
      return ok(ingested(offset));
    },
  };
  return { runtime, state };
}

const rig = (script?: Parameters<typeof fakeRuntime>[0], file = '/t/a.jsonl') => {
  const files = memoryFiles();
  const { runtime, state } = fakeRuntime(script);
  let told = 0;
  const tap = createTap({ file, files, runtime, onIngest: () => (told += 1) });
  return { files, state, tap, told: () => told };
};

describe('a tap', () => {
  test("reads what was written since the runtime's position and hands it over, then waits for more", async () => {
    const { files, tap, state, told } = rig();
    files.append('/t/a.jsonl', line('a') + line('b'));
    tap.poke();
    await tap.settled();
    expect(state.calls).toEqual([{ from: 0, length: line('a').length * 2, file: '/t/a.jsonl' }]);
    expect(tap.state()).toBe('idle');
    files.append('/t/a.jsonl', line('c')); // the file's own watch pokes the tap
    await tap.settled();
    expect(state.calls.at(-1)?.from).toBe(line('a').length * 2);
    expect(told()).toBe(2);
  });

  test('a burst of pokes is one pass and ONE more, never a queue', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a'));
    for (let i = 0; i < 20; i += 1) tap.poke();
    await tap.settled();
    // The first pass reads the line; the coalesced re-read finds nothing new.
    expect(state.calls).toHaveLength(1);
    expect(files.reads.length).toBeLessThanOrEqual(3);
  });

  test('a partial last line waits for its newline', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', `${line('a')}{"id":"b"`);
    tap.poke();
    await tap.settled();
    const first = line('a').length;
    expect(state.position).toBe(first);
    files.append('/t/a.jsonl', ',"text":"x"}\n');
    await tap.settled();
    expect(state.calls.at(-1)).toMatchObject({ from: first });
    expect(state.position).toBe(first + '{"id":"b","text":"x"}\n'.length);
  });

  test('a missing file is `missing` until it appears; an unreadable one is `stuck`', async () => {
    const { files, tap } = rig();
    tap.poke();
    await tap.settled();
    expect(tap.state()).toBe('missing');
    files.unreadable = true;
    tap.poke();
    await tap.settled();
    expect(tap.state()).toBe('stuck');
    files.unreadable = false;
    files.append('/t/a.jsonl', line('a'));
    await tap.settled();
    expect(tap.state()).toBe('idle');
  });

  test('a file written over (shorter than the position) is read from its start', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a') + line('b') + line('c'));
    tap.poke();
    await tap.settled();
    files.replace('/t/a.jsonl', line('x'));
    await tap.settled();
    expect(state.calls.at(-1)).toMatchObject({ from: 0, length: line('x').length });
  });

  test('a line longer than the chunk is read again with a larger one, up to a limit, then the tap says stuck', async () => {
    const { files, tap, state } = rig();
    const huge = `${JSON.stringify({ id: 'big', text: 'x'.repeat(READ_CHUNK_BYTES + 10) })}\n`;
    files.append('/t/a.jsonl', huge);
    tap.poke();
    await tap.settled();
    expect(state.calls.map(call => call.length)).toEqual([READ_CHUNK_BYTES, huge.length]);
    expect(tap.state()).toBe('idle');

    const endless = rig(Array.from({ length: 10 }, () => ok(ingested(0))));
    endless.files.append('/t/a.jsonl', 'y'.repeat(MAX_LINE_BYTES + 1));
    endless.tap.poke();
    await endless.tap.settled();
    expect(endless.tap.state()).toBe('stuck');
  });

  test('a busy, timed-out or refused ingest is `waiting` and tries again on the next poke; a translator failure is `stuck`', async () => {
    const failures: IngestFailure[] = [
      { kind: 'busy', lane: 'translate' },
      { kind: 'timeout', lane: 'translate' },
      { kind: 'log', failure: { kind: 'failed', message: 'x' } },
    ];
    for (const failure of failures) {
      const { files, tap } = rig([err(failure)]);
      files.append('/t/a.jsonl', line('a')); // the file's own watch starts the pass
      await tap.settled();
      expect(tap.state()).toBe('waiting');
      tap.poke();
      await tap.settled();
      expect(tap.state()).toBe('idle');
    }
    const stuck = rig([err({ kind: 'translator', message: 'bad' })]);
    stuck.files.append('/t/a.jsonl', line('a'));
    await stuck.tap.settled();
    expect(stuck.tap.state()).toBe('stuck');
  });

  test('a timed-out ingest that still saved its progress is not read twice, even on a new file', async () => {
    const { files, tap, state } = rig(['timeout-after-save']);
    files.append('/t/b.jsonl', line('b1') + line('b2'));
    tap.follow('/t/b.jsonl');
    await tap.settled();
    expect(tap.state()).toBe('waiting');
    const length = line('b1').length + line('b2').length;
    expect(state.position).toBe(length);
    tap.poke();
    await tap.settled();
    expect(files.reads.at(-1)).toMatchObject({ file: '/t/b.jsonl', from: length });
    expect(state.calls).toHaveLength(1);
    expect(tap.state()).toBe('idle');
  });

  test('following another file starts it from its first byte and drops the old watch', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a'));
    tap.poke();
    await tap.settled();
    files.append('/t/b.jsonl', line('b1') + line('b2'));
    tap.follow('/t/b.jsonl');
    await tap.settled();
    expect(state.calls.at(-1)).toMatchObject({ from: 0, file: '/t/b.jsonl' });
    expect(files.watched.get('/t/a.jsonl')?.size).toBe(0);
    tap.follow('/t/b.jsonl'); // the same file: nothing changes
    await tap.settled();
    expect(state.calls.filter(call => call.file === '/t/b.jsonl')).toHaveLength(1);
  });

  test('a stopped tap reads nothing and a poke after stop does nothing', async () => {
    const { files, tap, state } = rig();
    tap.stop();
    files.append('/t/a.jsonl', line('a'));
    tap.poke();
    await tap.settled();
    expect(state.calls).toEqual([]);
    expect(files.watched.get('/t/a.jsonl')?.size).toBe(0);
  });

  test('stop during a pass ends the loop', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a'));
    tap.poke();
    tap.stop();
    await tap.settled();
    expect(state.calls.length).toBeLessThanOrEqual(1);
  });
});
