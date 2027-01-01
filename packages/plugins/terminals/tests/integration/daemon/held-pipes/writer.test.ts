import { afterEach, expect, test } from 'bun:test';
import { closeSync, constants, openSync, readFileSync, readSync } from 'node:fs';
import { mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock } from '@ferretry/kernel/contract';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HeldWriter } from '../../../../daemon/adapters/held-pipes/writer.ts';
import { heldWorld, Lines, realClock, reattached, type Held } from '../support/held-fixture.ts';
import { envSpawn } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

const PROBE = join(import.meta.dir, '..', 'fixtures', 'probe-agent.ts');
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function world(...args: Parameters<typeof heldWorld>) {
  const w = await heldWorld(...args);
  worlds.push(w);
  return w;
}
const limits = { maxBytes: 2_000_000, maxMessages: 4, maxMessageBytes: 1_000_000 };
const timings = { retryMinMs: 2, retryMaxMs: 50 };
async function fifo() {
  const dir = await mkdtemp(join(tmpdir(), 'fy-writer-'));
  dirs.push(dir);
  const path = join(dir, 'in');
  await envSpawn.run('mkfifo', ['-m', '600', path]);
  return { dir, path };
}

/**
 * How long this thread was ready to run and had no processor, in milliseconds since it began, as Linux counts it. A thread that waits on a pipe is not
 * ready, so that time is not in here. Another system does not say: 0.
 */
const withoutProcessor = (): number => {
  try {
    return Number(readFileSync('/proc/self/schedstat', 'utf8').split(' ')[1]) / 1e6;
  } catch {
    return 0;
  }
};

/** A clock whose timers a test runs by hand, remembering each wait. */
function manualClock() {
  const waits: number[] = [];
  const due: (() => void)[] = [];
  const clock = {
    ...realClock,
    after: (delay: unknown, run: () => void) => {
      waits.push(Number(delay));
      due.push(run);
      return () => undefined;
    },
  } as unknown as Clock;
  return { clock, waits, fire: () => due.shift()?.() };
}

test('it opens only a real pipe, and never follows a link', async () => {
  const { dir, path } = await fifo();
  const holder = await open(path, 'r+');
  const plain = join(dir, 'plain');
  await writeFile(plain, '');
  await symlink(path, join(dir, 'link'));
  expect(HeldWriter.open(plain, realClock, timings, limits, true)).toBeUndefined();
  expect(HeldWriter.open(join(dir, 'link'), realClock, timings, limits, true)).toBeUndefined();
  expect(HeldWriter.open(join(dir, 'missing'), realClock, timings, limits, true)).toBeUndefined();
  const writer = HeldWriter.open(path, realClock, timings, limits, true);
  expect(writer).toBeDefined();
  writer?.close();
  await holder.close();
  // Nobody holds the pipe any more: a non-blocking open says so at once.
  expect(HeldWriter.open(path, realClock, timings, limits, true)).toBeUndefined();
});

test('a pipe nobody reads any more breaks the writer for good: later sends are refused', async () => {
  const { path } = await fifo();
  const reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = HeldWriter.open(path, realClock, timings, limits, true);
  if (writer === undefined) throw new Error('no writer');
  closeSync(reader);
  writer.send('{"id":1}\n');
  expect(() => writer.send('{"id":2}\n')).toThrow();
});

test('a turn is bounded: a message bigger than one turn goes on at the next look, not in one long loop', async () => {
  const { path } = await fifo();
  const reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const { clock, waits, fire } = manualClock();
    const writer = HeldWriter.open(path, clock, { ...timings, turnBytes: 1_000 }, limits, true);
    if (writer === undefined) throw new Error('no writer');
    writer.send('x'.repeat(5_000));
    // The first turn gave up its budget and asked to be called again at once.
    expect(waits).toContain(0);
    for (let turn = 0; turn < 8; turn += 1) fire();
    let total = 0;
    const buffer = new Uint8Array(65_536);
    for (;;) {
      try {
        const got = readSync(reader, buffer);
        if (got === 0) break;
        total += got;
      } catch {
        break;
      }
    }
    // The fence and the whole message arrived, across several turns.
    expect(total).toBe(5_001);
    writer.close();
  } finally {
    closeSync(reader);
  }
});

/** What the agent has read so far: the file is made only by its first byte. */
const readLog = async (log: string): Promise<string> =>
  await Bun.file(log)
    .text()
    .catch(() => '');

test('the first start sends no fence: the agent sees its first message and nothing before it; a reattach does fence', async () => {
  const w = await heldWorld();
  const log = join(w.root, 'read-by-agent.log');
  try {
    const result = await w.pipes.launch(w.spec([process.execPath, PROBE, 'log', log]));
    if (!result.ok) throw new Error(result.error);
    const first = result.value;
    const lines = new Lines(first);
    await waitFor(() => lines.lines.includes('{"ready":true}'), 'agent ready');
    first.write('{"id":1}\n');
    await waitFor(
      async () => (await readLog(log)) === '{"id":1}\n',
      'exactly the first message, no empty line before it',
    );
    await first.detach();
    const again = await w.pipes.reattach(w.ferret, { generation: first.generation, offset: lines.offset });
    if (!again.ok || again.value?.kind !== 'held') throw new Error('reattach failed');
    again.value.write('{"id":2}\n');
    await waitFor(async () => (await readLog(log)) === '{"id":1}\n\n{"id":2}\n', 'a reattach fences first');
    await again.value.stop();
  } finally {
    await w.cleanup();
  }
});

test('a newline fence goes first, then each message; a full pipe waits 2 ms, then longer, and a write brings it back to 2 ms', async () => {
  const { path } = await fifo();
  const holder = await open(path, 'r+');
  const { clock, waits, fire } = manualClock();
  const writer = HeldWriter.open(path, clock, timings, limits, true);
  if (writer === undefined) throw new Error('no writer');
  // 300 KB into a pipe nobody reads: the first turn fills it, then it waits 2, 4, 8 ... up to 50 ms.
  writer.send('x'.repeat(300_000));
  for (let turn = 0; turn < 8; turn += 1) fire();
  expect(waits.slice(0, 7)).toEqual([2, 4, 8, 16, 32, 50, 50]);
  // The reader takes some: the next look writes again and the wait starts over at 2 ms.
  const buffer = new Uint8Array(70_000);
  await holder.read(buffer, 0, buffer.length, null);
  waits.length = 0;
  fire();
  fire();
  expect(waits[0]).toBe(2);
  expect(() => writer.send('')).not.toThrow();
  writer.close();
  await holder.close();
  expect(() => writer.send('y')).toThrow('gone');
});

/** The longest time the event loop stood still, in milliseconds, while one 200 KB message goes to an agent that does not read for 3 s. */
const longestHold = async (): Promise<number> => {
  const w = await world();
  const result = await w.pipes.launch(w.spec([process.execPath, PROBE, 'slow', '3000']));
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  const lines = new Lines(pipe);
  let worst = 0;
  let last = performance.now();
  let lastWithout = withoutProcessor();
  // Only what we held it for: a full computer that gives the processor to others holds the loop too, and nobody here can help it.
  const meter = setInterval(() => {
    const now = performance.now();
    const without = withoutProcessor();
    worst = Math.max(worst, now - last - 5 - (without - lastWithout));
    last = now;
    lastWithout = without;
  }, 5);
  try {
    pipe.write(`${'x'.repeat(200_000)}\n`);
    await waitFor(() => lines.lines.includes('{"len":200001}'), 'the whole line arrived', { within: 20_000 });
  } finally {
    clearInterval(meter);
  }
  return worst;
};

test('a 200 KB message to an agent that does not read for 3 s never holds the event loop for 50 ms', async () => {
  // A full computer holds any loop now and then; a writer that holds it does so with every message. One quiet message of three is the proof.
  let quietest = Number.POSITIVE_INFINITY;
  for (let sent = 0; sent < 3 && quietest >= 50; sent += 1) quietest = Math.min(quietest, await longestHold());

  expect(quietest).toBeLessThan(50);
});

test('a clean detach in the middle of a message finishes the line, so the line is whole', async () => {
  const w = await world({ detachFinishMs: 5_000 });
  const result = await w.pipes.launch(w.spec([process.execPath, PROBE, 'slow', '1000']));
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  pipe.write(`${'a'.repeat(300_000)}\n`);
  pipe.write('{"id":1}\n');
  const done = await pipe.detach();
  expect(done).toEqual({ torn: false, unsent: 1 });
  const next = await reattached(w, pipe.generation, 0);
  handles.push(next);
  const lines = new Lines(next);
  await waitFor(() => lines.lines.includes('{"len":300001}'), 'the begun line is whole');
  expect(lines.lines).toEqual(['{"len":300001}']);
});

test('a detach that cannot finish the line in time says a line stayed torn', async () => {
  const w = await world({ detachFinishMs: 300 });
  const result = await w.pipes.launch(w.spec([process.execPath, PROBE, 'slow', '600000']));
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  result.value.write(`${'a'.repeat(300_000)}\n`);
  expect(await result.value.detach()).toEqual({ torn: true, unsent: 0 });
});
