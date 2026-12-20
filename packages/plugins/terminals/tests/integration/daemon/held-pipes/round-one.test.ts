import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { HeldWriter } from '../../../../daemon/adapters/held-pipes/writer.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { heldWorld, type Held, Lines } from '../support/held-fixture.ts';
import { hostSpawn } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';

const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  for (const world of worlds.splice(0)) await world.cleanup();
});
async function world() {
  const w = await heldWorld();
  worlds.push(w);
  return w;
}
async function launch(w: Held) {
  const started = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
  if (!started.ok) throw new Error(started.error);
  handles.push(started.value);
  return started.value;
}

test('serializes simultaneous launches for the same ferret', async () => {
  const w = await world();
  const results = await Promise.all(
    [0, 1].map(() => w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })),
  );
  for (const result of results) if (result.ok) handles.push(result.value);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(results.filter(result => !result.ok)).toEqual([{ ok: false, error: 'already-running' }]);
});

test('an old handle cannot stop its replacement', async () => {
  const w = await world();
  const first = await launch(w);
  first.write('{"exit":0}\n');
  await first.exited;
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
  const output = join(w.root, 'held-pipes', w.ferret, 'out.jsonl');
  await waitFor(async () => (await readFile(output, 'utf8')).includes('{"re":2}'), 'two lines on disk');
  expect(first.offset()).toBe(0);
  first.detach();
  const resumed = await w.pipes.reattach(w.ferret, 0);
  if (resumed === undefined) throw new Error('missing child');
  handles.push(resumed);
  const lines = new Lines(resumed);
  await waitFor(() => lines.lines.length === 2, 'both unread lines');
  expect(lines.lines).toEqual(['{"re":1}', '{"re":2}']);
});

test('missing or malformed proc proof never falls back to an older start mark', async () => {
  const w = await world();
  const proof = new HostProcessProof({ startOf: async () => 123 }, () => undefined, w.root);
  expect(await proof.startOf(10)).toBeUndefined();
  await mkdir(join(w.root, '10'));
  await writeFile(join(w.root, '10', 'stat'), 'damaged');
  expect(await proof.startOf(10)).toBeUndefined();
});

test('a stale exit file cannot override proof that the child is alive', async () => {
  const w = await world();
  const pipe = await launch(w);
  await writeFile(join(w.root, 'held-pipes', w.ferret, 'exit'), '9\n');
  expect(await w.pipes.alive(w.ferret)).toBe(true);
  await rm(join(w.root, 'held-pipes', w.ferret, 'exit'));
  expect(pipe.pid).toBeGreaterThan(0);
});

test('cancelling a blocked writer releases its lock and leaves no writer behind', async () => {
  const w = await world();
  const folder = join(w.root, 'writer');
  await mkdir(folder, { mode: 0o700 });
  const input = join(folder, 'in');
  const lock = join(folder, 'lock');
  await hostSpawn.run('mkfifo', ['-m', '600', input]);
  const writer = new HeldWriter(hostSpawn, lock, input, {
    maxBytes: 2_000_000,
    maxMessages: 2,
    maxMessageBytes: 1_000_000,
  });
  writer.send('x'.repeat(1_000_000));
  await waitFor(() => Bun.spawnSync(['flock', '-n', lock, 'true']).exitCode === 1, 'writer lock held');
  writer.close();
  await waitFor(() => Bun.spawnSync(['flock', '-n', lock, 'true']).exitCode === 0, 'writer lock released');
});
