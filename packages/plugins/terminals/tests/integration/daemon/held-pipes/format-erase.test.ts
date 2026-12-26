import { afterEach, expect, test } from 'bun:test';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { loadPunchHole } from '../../../../daemon/adapters/held-pipes/punch-hole.ts';
import { heldWorld, hostProof, Lines, reattached, type Held } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

const PROBE = join(import.meta.dir, '..', 'fixtures', 'probe-agent.ts');
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function world(...args: Parameters<typeof heldWorld>) {
  const w = await heldWorld(...args);
  worlds.push(w);
  return w;
}
async function launch(w: Held, command = w.command()) {
  const result = await w.pipes.launch(w.spec(command));
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  return result.value;
}

for (const damaged of [undefined, '2\n', 'garbage', '1 extra', '']) {
  test(`a format of ${JSON.stringify(damaged)} is its own answer: nothing is sent, nothing is started`, async () => {
    const w = await world();
    const written = join(w.root, 'read-by-agent.log');
    const first = await launch(w, [process.execPath, PROBE, 'log', written]);
    const lines = new Lines(first);
    await waitFor(() => lines.lines.includes('{"ready":true}'), 'agent ready');
    await first.detach();
    const folder = w.folder(first.generation);
    if (damaged === undefined) await rm(join(folder, 'format'));
    else await writeFile(join(folder, 'format'), damaged);
    // The agent has read nothing yet: the file it appends to may not exist.
    const sizeOf = async () => (await stat(written).catch(() => undefined))?.size ?? 0;
    const sizeBefore = await sizeOf();
    const answer = await w.pipes.reattach(w.ferret, { generation: first.generation, offset: 0 });
    if (!answer.ok || answer.value?.kind !== 'other-format') throw new Error('expected other-format');
    expect(answer.value.pid).toBe(first.pid);
    expect(answer.value.start).toBe(first.start);
    expect(answer.value.format).toBe(damaged?.trim());
    expect(answer.value.outputBytes).toBeGreaterThan(0);
    expect(answer.value.outputChangedAt).toBeGreaterThan(0);
    await Bun.sleep(300);
    // Nothing was written into the pipe (not even the fence), no second agent was started, the agent still runs.
    expect(await sizeOf()).toBe(sizeBefore);
    expect(await w.files.current(w.ferret)).toBe(first.generation);
    expect(await hostProof.startOf(first.pid)).toBe(first.start);
    // It can still end exactly this agent.
    expect(await answer.value.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(first.pid)).toBeUndefined();
  });
}

test('erased bytes read as zero, the rest reads on at the same place, and the agent keeps appending', async () => {
  const w = await world();
  const pipe = await launch(w);
  const sink = new Lines(pipe);
  pipe.write('{"burst":4000}\n');
  await waitFor(() => sink.lines.length === 4000, 'four thousand lines');
  const output = join(w.folder(pipe.generation), 'out.jsonl');
  const whole = await readFile(output);
  const upTo = sink.offset;
  const blocksBefore = (await stat(output)).blocks;
  expect(await pipe.erase(upTo + 1)).toEqual({ ok: false, error: 'beyond-read' });
  expect(await pipe.erase(upTo)).toEqual({ ok: true, value: undefined });
  const after = await readFile(output);
  expect(after.length).toBe(whole.length);
  expect(after.subarray(0, upTo).every(byte => byte === 0)).toBe(true);
  expect(after.subarray(upTo)).toEqual(whole.subarray(upTo));
  expect((await stat(output)).blocks).toBeLessThan(blocksBefore);
  expect(await w.files.erased(`${w.ferret}/${pipe.generation}`)).toBe(upTo);
  // The agent goes on appending after the hole, and the reader goes on at the same place.
  pipe.write('{"id":77}\n');
  await waitFor(() => sink.lines.includes('{"re":77}'), 'an answer after the hole');
  expect(sink.offset).toBe(upTo + '{"re":77}\n'.length);
});

test('a saved place below the erased part is its own answer, never zeros, and discovery starts after it', async () => {
  const w = await world();
  const first = await launch(w);
  const sink = new Lines(first);
  first.write('{"burst":3000}\n');
  await waitFor(() => sink.lines.length === 3000, 'lines');
  const erasedTo = sink.offset;
  expect((await first.erase(erasedTo)).ok).toBe(true);
  await first.detach();
  const below = await w.pipes.reattach(w.ferret, { generation: first.generation, offset: erasedTo - 10 });
  expect(below).toEqual({ ok: true, value: { kind: 'erased', generation: first.generation, erased: erasedTo } });
  const resumed = await reattached(w, first.generation, erasedTo);
  handles.push(resumed);
  const again = new Lines(resumed);
  resumed.write('{"id":5}\n');
  await waitFor(() => again.lines.includes('{"re":5}'), 'reads on after the erased part');
  await resumed.detach();
  const found = await w.pipes.reattach(w.ferret, 'start');
  if (!found.ok || found.value?.kind !== 'held') throw new Error('discovery failed');
  handles.push(found.value);
  const discovered = new Lines(found.value);
  await waitFor(() => discovered.lines.length > 0, 'discovery replays from the first byte not erased');
  expect(discovered.lines[0]).toBe('{"re":5}');
  expect(discovered.records.every(record => record.kind !== 'lines' || record.bytes[0] !== 0)).toBe(true);
});

test('a line that starts with erased bytes never reaches the caller', async () => {
  const w = await world();
  const first = await launch(w);
  const sink = new Lines(first);
  first.write('{"burst":2000}\n');
  await waitFor(() => sink.lines.length === 2000, 'lines');
  const upTo = sink.offset;
  expect((await first.erase(upTo)).ok).toBe(true);
  // The erased block holds no newline either: only a later line ends the "line" that starts with zeros.
  first.write('{"id":1}\n');
  await waitFor(() => sink.lines.length === 2001, 'a line after the erased part');
  await first.detach();
  // A caller whose saved place was lost reads from zero by strict resume of an offset the files refuse to serve.
  const folder = w.folder(first.generation);
  await writeFile(join(folder, 'erased'), '0\n');
  const resumed = await reattached(w, first.generation, 0);
  handles.push(resumed);
  const reader = (async () => {
    for await (const record of resumed.records()) if (record.kind === 'lines') return record;
    return undefined;
  })();
  await expect(reader).rejects.toThrow('erased');
});

test('a disk that cannot give bytes back refuses the launch with its own word', async () => {
  const w = await world({}, { punch: { punch: () => false } });
  expect(await w.pipes.launch(w.spec())).toEqual({ ok: false, error: 'no-erase' });
  // Nothing runs: the folder holds no agent.
  expect(await w.pipes.alive(w.ferret)).toBe(false);
});

test('a disk that throws at the try is refused the same way', async () => {
  const w = await world(
    {},
    {
      punch: {
        punch: () => {
          throw new Error('no such call');
        },
      },
    },
  );
  expect(await w.pipes.launch(w.spec())).toEqual({ ok: false, error: 'no-erase' });
});

test('an erase that fails later says so and keeps the agent running', async () => {
  const real = loadPunchHole();
  let calls = 0;
  const w = await world(
    {},
    {
      punch: {
        punch: (fd, to) => {
          calls += 1;
          // The first call is the launch-time try; every later one is a real erase.
          if (calls > 1) throw new Error('the disk went away');
          return real.punch(fd, to);
        },
      },
    },
  );
  const pipe = await launch(w);
  const sink = new Lines(pipe);
  pipe.write('{"burst":50}\n');
  await waitFor(() => sink.lines.length === 50, 'lines');
  expect(await pipe.erase(sink.offset)).toEqual({ ok: false, error: 'failed' });
  expect(await hostProof.startOf(pipe.pid)).toBe(pipe.start);
});

test('a disk whose hole does not free a block is also refused', async () => {
  const w = await world({}, { punch: { punch: () => true } });
  expect(await w.pipes.launch(w.spec())).toEqual({ ok: false, error: 'no-erase' });
});

test('the erased mark never goes back: a reattached handle starts from the mark on disk, and calls at once go one after the other', async () => {
  const w = await world();
  const first = await launch(w);
  const sink = new Lines(first);
  first.write('{"burst":300}\n');
  await waitFor(() => sink.lines.length === 300, 'lines');
  const top = sink.offset;
  const markOf = async () => Number((await readFile(join(w.folder(first.generation), 'erased'), 'utf8')).trim());
  expect((await first.erase(top)).ok).toBe(true);
  expect(await markOf()).toBe(top);
  await first.detach();
  // A new handle knows nothing of the first one: a smaller erase writes nothing.
  const next = await reattached(w, first.generation, top);
  handles.push(next);
  expect((await next.erase(Math.floor(top / 2))).ok).toBe(true);
  expect(await markOf()).toBe(top);
  const lines = new Lines(next);
  next.write('{"burst":300}\n');
  await waitFor(() => lines.lines.length === 300, 'more lines');
  const third = Math.floor((lines.offset - top) / 3) + top;
  const all = lines.offset;
  // The larger one is asked FIRST, the smaller one right behind it: the mark ends at the larger.
  const [large, small] = await Promise.all([next.erase(all), next.erase(third)]);
  expect(large.ok && small.ok).toBe(true);
  expect(await markOf()).toBe(all);
  await next.detach();
  const found = await w.pipes.reattach(w.ferret, { generation: first.generation, offset: top });
  expect(found.ok && found.value?.kind).toBe('erased');
});
