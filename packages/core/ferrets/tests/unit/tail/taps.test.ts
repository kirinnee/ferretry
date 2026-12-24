import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { type Result, err, ok } from '@ferretry/std';
import type { TranslatorInput } from '../../../contract/index.ts';
import { type LineProof, lineProof } from '../../../daemon/lib/tail/line-proof.ts';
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
  const state = {
    position: 0,
    at: '',
    proof: undefined as LineProof | undefined,
    calls: [] as { from: number; length: number; file: string }[],
    gate: undefined as Promise<void> | undefined,
    selectFailure: undefined as IngestFailure | undefined,
  };
  const runtime: Pick<TailRuntime<never>, 'ingest' | 'position' | 'proof' | 'skipping' | 'select'> = {
    select: async () => (state.selectFailure === undefined ? ok(undefined) : err(state.selectFailure)),
    skipping: () => false,
    // Progress is kept per file, as the real runtime keeps it: a file it never read starts at 0.
    position: file => (file === state.at ? state.position : 0),
    proof: file => (file === state.at ? state.proof : undefined),
    ingest: async (input: TranslatorInput<never>) => {
      if (input.input.source !== 'transcript') throw new Error('transcript only');
      const { bytes, from, file } = input.input;
      state.calls.push({ from, length: bytes.length, file });
      state.at = file;
      await state.gate;
      const next = script.shift() ?? 'whole-lines';
      if (next === 'timeout-after-save') {
        // The deadline answered the caller, but the late save still moved the runtime on.
        state.position = from + bytes.lastIndexOf(10) + 1;
        state.proof = lineProof(bytes.subarray(0, bytes.lastIndexOf(10) + 1));
        return err({ kind: 'timeout', lane: 'translate' });
      }
      if (next !== 'whole-lines') {
        if (next.ok) {
          state.position = next.value.offset;
          state.proof = lineProof(bytes.subarray(0, next.value.offset - from));
        }
        return next;
      }
      const last = bytes.lastIndexOf(10);
      const offset = from + last + 1;
      state.position = offset;
      if (last >= 0) state.proof = lineProof(bytes.subarray(0, last + 1));
      return ok(ingested(offset));
    },
  };
  return { runtime, state };
}

const rig = (script?: Parameters<typeof fakeRuntime>[0], file = '/t/a.jsonl') => {
  const files = memoryFiles();
  const { runtime, state } = fakeRuntime(script);
  let told = 0;
  const time = fixedClock();
  const tap = createTap({
    file,
    files,
    runtime,
    clock: time,
    onIngest: () => (told += 1),
    turn: async () => undefined,
  });
  return { files, state, tap, time, told: () => told };
};

describe('a tap', () => {
  test('a failed durable selection retains the old watch and retries before acknowledging the new file', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('old'));
    await tap.settled();
    files.append('/t/b.jsonl', line('new'));
    state.selectFailure = { kind: 'log', failure: { kind: 'failed', message: 'invented disk refusal' } };
    expect(await tap.follow('/t/b.jsonl')).toBe(false);
    expect(files.watched.get('/t/a.jsonl')?.size).toBe(1);
    expect(files.watched.get('/t/b.jsonl')?.size ?? 0).toBe(0);
    state.selectFailure = undefined;
    expect(await tap.follow('/t/b.jsonl')).toBe(true);
    await tap.settled();
    expect(files.watched.get('/t/a.jsonl')?.size).toBe(0);
    expect(files.watched.get('/t/b.jsonl')?.size).toBe(1);
    expect(state.calls.map(call => call.file)).toEqual(['/t/a.jsonl', '/t/b.jsonl']);
    tap.stop();
  });
  test('an unreadable drain ends by its deadline, joins retries, and ignores late reads while their cleanup finishes', async () => {
    const { files, tap, state, time } = rig();
    const read = files.read;
    const gate = Promise.withResolvers<void>();
    let closed = 0;
    files.read = async (...args) => {
      const result = await read(...args);
      if (args[0] === '/t/a.jsonl' && args[2] > 0) {
        try {
          await gate.promise;
        } finally {
          closed += 1;
        }
      }
      return result;
    };
    files.append('/t/a.jsonl', line('old'));
    files.append('/t/b.jsonl', line('new'));
    await new Promise<void>(resolve => setImmediate(resolve));
    const changing = tap.follow('/t/b.jsonl');
    const retry = tap.follow('/t/b.jsonl');
    expect(await tap.follow('/t/c.jsonl')).toBe(false);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await new Promise<void>(resolve => setImmediate(resolve));
      await time.advance(10_000);
    }
    expect(await changing).toBe(true);
    expect(await retry).toBe(true);
    await tap.settled();
    expect(state.calls.filter(call => call.length > 0).map(call => call.file)).toEqual(['/t/b.jsonl']);
    gate.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(closed).toBeGreaterThan(0);
    expect(state.calls.filter(call => call.length > 0).map(call => call.file)).toEqual(['/t/b.jsonl']);
    tap.stop();
  });

  test('a vanished old file cancels its pending read and switches without waiting for the late answer', async () => {
    const { files, tap, state } = rig();
    const read = files.read;
    const gate = Promise.withResolvers<void>();
    files.read = async (...args) => {
      const result = await read(...args);
      if (args[0] === '/t/a.jsonl' && args[2] > 0) await gate.promise;
      return result;
    };
    files.append('/t/a.jsonl', line('old'));
    files.append('/t/b.jsonl', line('new'));
    await new Promise<void>(resolve => setImmediate(resolve));
    files.remove('/t/a.jsonl');
    expect(await tap.follow('/t/b.jsonl')).toBe(true);
    gate.resolve();
    await tap.settled();
    expect(state.calls.map(call => call.file)).toEqual(['/t/b.jsonl']);
    tap.stop();
  });

  test('stopping during a file switch keeps it from installing the next watch', async () => {
    const { files, tap, time } = rig();
    const gate = Promise.withResolvers<void>();
    const read = files.read;
    files.read = async (...args) => {
      await gate.promise;
      return read(...args);
    };
    const changing = tap.follow('/t/b.jsonl');
    tap.stop();
    await time.advance(10_000);
    expect(await changing).toBe(false);
    gate.resolve();
    expect(files.watched.get('/t/b.jsonl')?.size ?? 0).toBe(0);
  });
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
    files.truncate('/t/a.jsonl', line('x'));
    await tap.settled();
    expect(state.calls.at(-1)).toMatchObject({ from: 0, length: line('x').length });
  });

  test('a path that now names ANOTHER object is read from its start, even when it is longer than the position', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a'));
    tap.poke();
    await tap.settled();
    // Replaced by a file that is bigger than the old offset: the old offset says nothing about it.
    files.replace('/t/a.jsonl', line('x') + line('y') + line('z'));
    await tap.settled();
    expect(state.calls.at(-1)).toMatchObject({ from: 0, length: line('x').length * 3 });
  });

  test('a switch drains the read in flight under the old file name before reading the new file', async () => {
    const { files, tap, state } = rig();
    const read = files.read;
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    files.read = async (file, from, max) => {
      const answer = await read(file, from, max);
      if (file === '/t/a.jsonl') await held; // the bytes of a are out, but not yet home
      return answer;
    };
    files.append('/t/b.jsonl', line('b1') + line('b2') + line('b3'));
    files.append('/t/a.jsonl', line('a1') + line('a2')); // the watch starts a pass
    await new Promise<void>(resolve => setImmediate(resolve));
    tap.follow('/t/b.jsonl');
    release();
    await tap.settled();
    expect(state.calls).toEqual([
      { from: 0, length: line('a1').length * 2, file: '/t/a.jsonl' },
      { from: 0, length: line('b1').length * 3, file: '/t/b.jsonl' },
    ]);
  });

  test('an ingest in flight when the tap is pointed at another file does not move the new file off its first byte', async () => {
    const { files, tap, state } = rig();
    files.append('/t/a.jsonl', line('a1') + line('a2'));
    files.append('/t/b.jsonl', line('b1') + line('b2'));
    let release!: () => void;
    state.gate = new Promise<void>(resolve => (release = resolve));
    tap.poke();
    await new Promise<void>(resolve => setImmediate(resolve)); // a is being ingested
    state.gate = undefined;
    tap.follow('/t/b.jsonl');
    release();
    await tap.settled();
    // b's first record is read: the old file's progress (its offset) never decided where b starts.
    expect(state.calls.filter(call => call.file === '/t/b.jsonl')).toEqual([
      { from: 0, length: line('b1').length * 2, file: '/t/b.jsonl' },
    ]);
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
    // The read starts at the last line already read (its bytes are compared, then not read twice): from `length` less that line.
    expect(files.reads.at(-1)).toMatchObject({ file: '/t/b.jsonl', from: length - line('b2').length });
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
    files.append('/t/b.jsonl', line('b3')); // the new file's own watch is a poke too
    await tap.settled();
    expect(state.calls.filter(call => call.file === '/t/b.jsonl')).toHaveLength(2);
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

describe('a tap whose log refuses the loss it must record says so and reads again later', () => {
  const refusal = err<IngestFailure>({ kind: 'log', failure: { kind: 'failed', message: 'x' } });

  test('a file cut below the saved offset: the refused loss leaves the tap waiting, not past it', async () => {
    const { files, tap } = rig(['whole-lines', refusal]);
    files.append('/t/a.jsonl', line('a') + line('b') + line('c'));
    await tap.settled();
    files.truncate('/t/a.jsonl', line('x'));
    await tap.settled();
    expect(tap.state()).toBe('waiting');
  });

  test('a file written over in place and grown back to the saved offset: the refused loss leaves the tap waiting', async () => {
    const { files, tap } = rig(['whole-lines', refusal]);
    files.append('/t/a.jsonl', line('a'));
    await tap.settled();
    // The same object, other bytes, longer than the offset: the proof saved with the offset no longer holds.
    files.truncate('/t/a.jsonl', line('z') + line('b'));
    await tap.settled();
    expect(tap.state()).toBe('waiting');
  });

  test('a read that answers only the lead-in although the file reports more: the refused loss leaves the tap waiting', async () => {
    const { files, tap, state } = rig(['whole-lines', refusal]);
    files.append('/t/a.jsonl', line('a'));
    await tap.settled();
    const read = files.read;
    files.read = async (file, from, max) => {
      const answer = await read(file, from, max);
      return answer.ok ? ok({ ...answer.value, bytes: answer.value.bytes.subarray(0, state.position - from) }) : answer;
    };
    files.append('/t/a.jsonl', line('b'));
    await tap.settled();
    expect(tap.state()).toBe('waiting');
  });

  test('a drain that finds the file cut below the saved offset and cannot record the loss is refused', async () => {
    const files = memoryFiles();
    files.watch = () => () => undefined;
    const { runtime } = fakeRuntime(['whole-lines', refusal]);
    const tap = createTap({
      file: '/t/a.jsonl',
      files,
      runtime,
      clock: fixedClock(),
      onIngest: () => undefined,
      turn: async () => undefined,
    });
    files.append('/t/a.jsonl', line('a') + line('b') + line('c'));
    tap.poke();
    await tap.settled();
    files.truncate('/t/a.jsonl', line('x'));
    expect(await tap.drain()).toBe(false);
  });
});
