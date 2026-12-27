import { afterEach, expect, test } from 'bun:test';
import { readdir, readFile, stat, utimes } from 'node:fs/promises';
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
/** What a failed wait should say: the folder's files, the holder tree with each process state, and the exit file. */
async function diagnose(w: Held, generation: string): Promise<string> {
  const lines: string[] = [];
  const folder = w.folder(generation);
  lines.push(`files: ${(await readdir(folder).catch(() => [])).sort().join(' ')}`);
  lines.push(`exit: ${(await readFile(join(folder, 'exit'), 'utf8').catch(() => '(none)')).trim()}`);
  const panes = (await Bun.$`tmux -S ${w.socket} list-panes -a -F ${'#{pane_pid}'}`.nothrow().text())
    .trim()
    .split('\n')
    .filter(Boolean);
  const walk = async (pid: string, depth: number): Promise<void> => {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    lines.push(
      `${'  '.repeat(depth)}${pid} ${stat.slice(stat.indexOf('('), stat.indexOf('(') + 40).replace(/\n/gu, ' ')}`,
    );
    const children = (await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8').catch(() => ''))
      .trim()
      .split(' ')
      .filter(Boolean);
    for (const child of children) await walk(child, depth + 1);
  };
  for (const pane of panes) await walk(pane, 0);
  return lines.join('\n');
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
  }).catch(async error => {
    console.log(
      `DIAGNOSIS (the silent agent ${silent.pid} was not ended)\n${await diagnose(quiet, silent.generation)}`,
    );
    throw error;
  });
  const back = await reattached(quiet, silent.generation, 0);
  handles.push(back);
  const end = await back.ended;
  expect(end.reason).toBe('nobody-came');
  // The same time has passed for the one that kept talking: still running, nothing written.
  expect(await hostProof.startOf(ticking.pid)).toBe(ticking.start);
  expect(await endedFile(talking, ticking.generation)).toBe('');
});

test('a normal exit is seen with its status and no reason', async () => {
  // The status and the empty reason are the claim; a wall-clock bound here would only measure how loaded the box is.
  const w = await world();
  const pipe = await launch(w);
  pipe.write('{"exit":5}\n');
  expect(await pipe.exited).toBe(5);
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

test('a clock that jumps does no harm: both files dated years back while the holder runs end nothing', async () => {
  // Looks are counted, never dated: a computer that slept a day (or a clock that was set back) must not end a healthy agent.
  const w = await world({ nobodyAfterMs: 60_000, quietAfterMs: 60_000, watcherEveryMs: 1_000 });
  const pipe = await launch(w, [process.execPath, PROBE, 'log', join(w.root, 'silent.log')]);
  await pipe.detach();
  // The handle's own first touch of `seen` is an asynchronous write that may still be on its way: let it land, THEN jump back.
  await Bun.sleep(500);
  const long = new Date('2001-01-01T00:00:00Z');
  for (const name of ['seen', 'out.jsonl']) await utimes(join(w.folder(pipe.generation), name), long, long);
  // Three looks of the watcher (one second each) have passed: a date-comparing watcher would have ended it at the first.
  await Bun.sleep(3_500);
  // The premise holds: nothing touched either file since (a touch would reset the watcher's counters and hide the point).
  for (const name of ['seen', 'out.jsonl']) {
    expect((await stat(join(w.folder(pipe.generation), name))).mtime.getUTCFullYear()).toBe(2001);
  }
  expect(await endedFile(w, pipe.generation)).toBe('');
  expect(await hostProof.startOf(pipe.pid)).toBe(pipe.start);
});

test('a limit the holder cannot hear is asked again at every look, and a holder killed hard ends its watcher without a signal to anybody', async () => {
  const w = await world({ nobodyAfterMs: 2_000, quietAfterMs: 2_000, watcherEveryMs: 1_000 });
  const pipe = await launch(w, [process.execPath, PROBE, 'log', join(w.root, 'silent.log')]);
  await pipe.detach();
  const holder = Number((await Bun.$`tmux -S ${w.socket} list-panes -a -F ${'#{pane_pid}'}`.text()).trim());
  const children = async (): Promise<number[]> =>
    (await readFile(`/proc/${holder}/task/${holder}/children`, 'utf8').catch(() => ''))
      .trim()
      .split(' ')
      .filter(Boolean)
      .map(Number);
  // A holder that is stopped hears nothing: every HUP it is sent stays pending, the same as one that was lost.
  process.kill(holder, 'SIGSTOP');
  try {
    await waitFor(async () => (await endedFile(w, pipe.generation)) === 'nobody-came', 'the watcher gives its reason', {
      within: 20_000,
    });
    const watcher = (await children()).find(pid => pid !== pipe.pid) as number;
    expect(watcher).toBeGreaterThan(0);
    const written = (await stat(join(w.folder(pipe.generation), 'ended'))).mtimeMs;
    // It keeps asking (it is still there after more looks) and never writes its reason a second time.
    await Bun.sleep(2_500);
    expect(await hostProof.startOf(watcher)).toBeGreaterThan(0);
    expect((await stat(join(w.folder(pipe.generation), 'ended'))).mtimeMs).toBe(written);
    // The holder dies without a word: the watcher's next look finds another parent and ends itself. Nobody is signalled.
    process.kill(holder, 'SIGKILL');
    await waitFor(async () => (await hostProof.startOf(watcher)) === undefined, 'the watcher ended itself', {
      within: 10_000,
    });
    expect(await hostProof.startOf(pipe.pid)).toBe(pipe.start);
    expect(await endedFile(w, pipe.generation)).toBe('nobody-came');
  } finally {
    try {
      process.kill(holder, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
});

test('looks are counted: seen and output unchanged for the number of looks the times ask for ends the agent', async () => {
  const w = await world({ nobodyAfterMs: 3_000, quietAfterMs: 3_000, watcherEveryMs: 1_000 });
  const pipe = await launch(w, [process.execPath, PROBE, 'log', join(w.root, 'silent.log')]);
  await pipe.detach();
  await waitFor(async () => (await endedFile(w, pipe.generation)) === 'nobody-came', 'nobody-came by counted looks', {
    within: 20_000,
  });
});
