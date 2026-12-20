import { afterEach, expect, test } from 'bun:test';
import { readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { heldWorld, hostProof, realClock, Lines, type Held } from '../support/held-fixture.ts';
import { BunTmuxProcess, hostSpawn } from '../support/host-spawn.ts';
import { waitFor, waitForValue } from '../support/wait-for.ts';
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function world() {
  const w = await heldWorld();
  worlds.push(w);
  return w;
}
async function launch(w: Held) {
  const result = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  return result.value;
}
test('discovery never invents a generation, skips proof, or bypasses a live writer', async () => {
  const w = await world();
  expect(await w.pipes.reattach(w.ferret, 'start')).toEqual({ ok: true, value: undefined });
  const pipe = await launch(w);
  expect(await w.pipes.reattach(w.ferret, 'start')).toEqual({ ok: false, error: 'writer-busy' });
  const unproved = new HeldPipes(
    hostSpawn,
    realClock,
    new BunTmuxProcess('tmux', w.socket),
    w.files,
    { startOf: async () => undefined, gone: async () => false },
    true,
    undefined,
    process.execPath,
  );
  expect(await unproved.reattach(w.ferret, 'start')).toEqual({ ok: true, value: undefined });
  pipe.write('{"exit":0}\n');
  await pipe.exited;
  expect(await w.pipes.reattach(w.ferret, 'start')).toEqual({ ok: true, value: undefined });
});
test('discovery recovers exactly the child whose launch reply died with its daemon', async () => {
  const w = await world();
  const parent = Bun.spawn(
    [process.execPath, join(import.meta.dir, '..', 'fixtures', 'held-launch-parent.ts'), w.root, w.socket, w.ferret],
    { cwd: process.cwd(), stdout: 'pipe', stderr: 'ignore' },
  );
  try {
    const ready = await parent.stdout.getReader().read();
    expect(new TextDecoder().decode(ready.value).trim()).toBe('pane-started');
    const generation = await waitForValue(() => w.files.current(w.ferret), 'persisted launch generation');
    const pid = await waitForValue(() => w.files.number(`${w.ferret}/${generation}`, 'pid'), 'child proof');
    expect(await readlink(`/proc/${parent.pid}/cwd`)).toBe(process.cwd());
    parent.kill('SIGKILL');
    await parent.exited;
    const result = await w.pipes.reattach(w.ferret, 'start');
    if (!result.ok || result.value === undefined) throw new Error('live launch was not recovered');
    const recovered = result.value;
    handles.push(recovered);
    expect(recovered.generation).toBe(generation);
    expect(recovered.pid).toBe(pid);
    expect(await hostProof.startOf(pid)).toBeGreaterThan(0);
    const panes = await new BunTmuxProcess('tmux', w.socket).execute(['list-panes', '-a', '-F', '#{pane_id}']);
    expect(panes.stdout.trim().split('\n')).toHaveLength(1);
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'already-running',
    });
    const lines = new Lines(recovered);
    recovered.write('{"id":17}\n');
    await waitFor(() => lines.lines.includes('{"re":17}'), 'same child answers discovery');
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill();
    await parent.exited;
  }
});
