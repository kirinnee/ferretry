import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';

import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { heldWorld, hostProof, type Held, Lines, reattached } from '../support/held-fixture.ts';

import { waitFor } from '../support/wait-for.ts';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';

const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  for (const world of worlds.splice(0)) await world.cleanup();
});
async function world(...args: Parameters<typeof heldWorld>) {
  const w = await heldWorld(...args);
  worlds.push(w);
  return w;
}
async function launch(w: Held) {
  const started = await w.pipes.launch(w.spec());
  if (!started.ok) throw new Error(started.error);
  handles.push(started.value);
  return started.value;
}

test('serializes simultaneous launches for the same ferret', async () => {
  const w = await world();
  const results = await Promise.all([0, 1].map(() => w.pipes.launch(w.spec())));
  for (const result of results) if (result.ok) handles.push(result.value);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(results.filter(result => !result.ok)).toEqual([{ ok: false, error: 'already-running' }]);
});

test('an old handle cannot stop its replacement', async () => {
  const w = await world();
  const first = await launch(w);
  first.write('{"exit":0}\n');
  await first.exited;
  await waitFor(async () => !(await w.pipes.alive(w.ferret)), 'first pane gone');
  const second = await launch(w);
  await first.stop();
  const lines = new Lines(second);
  second.write('{"id":12}\n');
  await waitFor(() => lines.lines.includes('{"re":12}'), 'the replacement answer');
  expect(await w.pipes.alive(w.ferret)).toBe(true);
});

test('no reader means no consumed offset and reattachment replays every unread line', async () => {
  const w = await world();
  const first = await launch(w);
  first.write('{"id":1}\n{"id":2}\n');
  const output = join(w.folder(first.generation), 'out.jsonl');
  await waitFor(async () => (await readFile(output, 'utf8')).includes('{"re":2}'), 'two lines on disk');
  expect('offset' in first).toBe(false);
  expect('stdout' in first).toBe(false);
  await first.detach();
  const resumed = await reattached(w, first.generation, 0);
  if (resumed === undefined) throw new Error('missing child');
  handles.push(resumed);
  const lines = new Lines(resumed);
  await waitFor(() => lines.lines.length === 2, 'both unread lines');
  expect(lines.lines).toEqual(['{"re":1}', '{"re":2}']);
});

test('missing or malformed proc proof never falls back to an older start mark', async () => {
  const w = await world();
  const proof = new HostProcessProof(w.root);
  expect(await proof.startOf(10)).toBeUndefined();
  await mkdir(join(w.root, '10'));
  await writeFile(join(w.root, '10', 'stat'), 'damaged');
  expect(await proof.startOf(10)).toBeUndefined();
});

test('a stale exit file cannot override proof that the child is alive', async () => {
  const w = await world();
  const pipe = await launch(w);
  await writeFile(join(w.folder(pipe.generation), 'exit'), '9\n');
  expect(await w.pipes.alive(w.ferret)).toBe(true);
  await rm(join(w.folder(pipe.generation), 'exit'));
  expect(pipe.pid).toBeGreaterThan(0);
});

test('unrelated continuous output cannot release undrained input reservations', async () => {
  const w = await world({ maxOutboxMessages: 2, maxOutboxBytes: 1_000_000, maxMessageBytes: 500_000 });
  const result = await w.pipes.launch(
    w.spec([process.execPath, '-e', 'setInterval(() => console.log("invented tick"), 5)']),
  );
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  const lines = new Lines(pipe);
  pipe.write('x'.repeat(400_000));
  pipe.write('y'.repeat(400_000));
  await waitFor(() => lines.lines.length >= 10, 'streaming output while input is stalled');
  expect(() => pipe.write('z')).toThrow('busy');
});
