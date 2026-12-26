import { afterEach, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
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
const endedFile = async (w: Held, generation: string) =>
  (await readFile(join(w.folder(generation), 'ended'), 'utf8').catch(() => '')).trim();

test('more than the limit not erased on disk ends the agent with no daemon, and the reason comes back with the exit', async () => {
  const w = await world({ maxUnreadDiskBytes: 16 * 1024, watcherEveryMs: 1_000 });
  const pipe = await launch(w);
  pipe.write('{"burst":6000}\n');
  const sink = new Lines(pipe);
  await waitFor(() => sink.lines.length === 6000, 'output on disk');
  // No daemon from here on: the handle lets go, and only the holder's own watcher is left.
  await pipe.detach();
  await waitFor(async () => (await endedFile(w, pipe.generation)) === 'too-much-unread', 'the reason on disk', {
    within: 15_000,
  });
  await waitFor(async () => (await hostProof.startOf(pipe.pid)) === undefined, 'the agent ended', { within: 15_000 });
  const back = await reattached(w, pipe.generation, 0);
  handles.push(back);
  expect(await back.ended).toEqual({ status: 143, reason: 'too-much-unread' });
});

test('nobody coming for the (shortened) time ends the agent; output still coming does not', async () => {
  const quiet = await world({ nobodyAfterMs: 2_000, quietAfterMs: 2_000, watcherEveryMs: 1_000 });
  const silent = await launch(quiet, [process.execPath, PROBE, 'log', join(quiet.root, 'silent.log')]);
  const talking = await world({ nobodyAfterMs: 2_000, quietAfterMs: 2_000, watcherEveryMs: 1_000 });
  const ticking = await launch(talking, [process.execPath, PROBE, 'tick']);
  await silent.detach();
  await ticking.detach();
  await waitFor(async () => (await endedFile(quiet, silent.generation)) === 'nobody-came', 'nobody-came', {
    within: 20_000,
  });
  await waitFor(async () => (await hostProof.startOf(silent.pid)) === undefined, 'the silent agent ended', {
    within: 15_000,
  });
  const back = await reattached(quiet, silent.generation, 0);
  handles.push(back);
  const end = await back.ended;
  expect(end.reason).toBe('nobody-came');
  // The same time has passed for the one that kept talking: still running, nothing written.
  expect(await hostProof.startOf(ticking.pid)).toBe(ticking.start);
  expect(await endedFile(talking, ticking.generation)).toBe('');
});

test('a normal exit is seen within a second, with no reason', async () => {
  const w = await world();
  const pipe = await launch(w);
  const started = Date.now();
  pipe.write('{"exit":5}\n');
  expect(await pipe.exited).toBe(5);
  expect(Date.now() - started).toBeLessThan(1_500);
  expect(await pipe.ended).toEqual({ status: 5 });
});

test('the holder keeps at most one extra sleeping process per ferret', async () => {
  const w = await world();
  const pipe = await launch(w);
  const holder = Number((await Bun.$`tmux -S ${w.socket} list-panes -a -F ${'#{pane_pid}'}`.text()).trim());
  const children = (await readFile(`/proc/${holder}/task/${holder}/children`, 'utf8'))
    .trim()
    .split(' ')
    .filter(Boolean);
  // The agent, the one watcher; its own sleep is the watcher's child.
  expect(children).toHaveLength(2);
  expect(children).toContain(String(pipe.pid));
});
