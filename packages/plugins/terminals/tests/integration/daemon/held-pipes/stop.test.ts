import { afterEach, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { heldWorld, hostProof, Lines, type Held } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function launched(mode: string) {
  const w = await heldWorld({ stopGraceMs: 50 });
  worlds.push(w);
  const done = join(w.root, 'grandchild-done');
  const result = await w.pipes.launch({
    ferret: w.ferret,
    cwd: w.root,
    command: [process.execPath, join(import.meta.dir, '..', 'fixtures', 'held-signals.ts'), mode, done],
  });
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  const lines = new Lines(pipe);
  await waitFor(() => lines.lines.includes('{"ready":true}'), 'signal handlers installed');
  return { w, pipe, lines, done };
}
for (const mode of ['hup', 'both'])
  test(`stop proves a child ignoring ${mode === 'hup' ? 'HUP' : 'HUP and TERM'} has ended`, async () => {
    const { w, pipe } = await launched(mode);
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
    expect(await w.pipes.alive(w.ferret)).toBe(false);
  });
test('states the descendant gap: an independently stubborn grandchild needs its own cleanup', async () => {
  const { pipe, lines, done } = await launched('grandchild');
  const grandchild = Number(JSON.parse(lines.lines.find(line => line.includes('grandchild')) as string).grandchild);
  try {
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
    expect(await hostProof.startOf(grandchild)).toBeGreaterThan(0);
  } finally {
    await writeFile(done, 'done');
    await waitFor(async () => (await hostProof.startOf(grandchild)) === undefined, 'fixture grandchild ended');
  }
});

test('an unproved stop is a typed refusal and cannot authorize a replacement', async () => {
  let unknown = false;
  const w = await heldWorld(
    { stopGraceMs: 0 },
    {
      proof: {
        startOf: async pid => (unknown ? undefined : await hostProof.startOf(pid)),
        gone: async (pid, start) => (unknown ? false : await hostProof.gone(pid, start)),
      },
    },
  );
  worlds.push(w);
  const result = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  let ended = false;
  void pipe.exited.then(() => {
    ended = true;
  });
  unknown = true;
  try {
    expect(await pipe.stop()).toEqual({ ok: false, error: 'still-running' });
    expect(ended).toBe(false);
    expect(await w.pipes.alive(w.ferret)).toBe(false);
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'already-running',
    });
  } finally {
    unknown = false;
    await pipe.stop();
  }
});

test('the shell finishes a stop after the daemon dies, and a new daemon cannot launch alongside it', async () => {
  const w = await heldWorld({ stopGraceMs: 1_000 });
  worlds.push(w);
  const result = await w.pipes.launch({
    ferret: w.ferret,
    cwd: w.root,
    command: [process.execPath, join(import.meta.dir, '..', 'fixtures', 'held-signals.ts'), 'both'],
  });
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  const lines = new Lines(pipe);
  await waitFor(() => lines.lines.includes('{"ready":true}'), 'signal handlers');
  pipe.detach();
  const parent = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, '..', 'fixtures', 'held-stop-parent.ts'),
      w.root,
      w.socket,
      w.ferret,
      pipe.generation,
    ],
    { cwd: process.cwd(), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' },
  );
  try {
    expect(new TextDecoder().decode((await parent.stdout.getReader().read()).value).trim()).toBe('ready');
    parent.stdin.write('stop\n');
    await waitFor(
      async () =>
        (await new BunTmuxProcess('tmux', w.socket).execute(['list-panes', '-a', '-F', '#{pane_id}'])).code !== 0,
      'pane ended',
    );
    parent.kill('SIGKILL');
    await parent.exited;
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'already-running',
    });
    await waitFor(
      async () => (await hostProof.startOf(pipe.pid)) === undefined,
      'shell collected child after daemon death',
    );
    const replacement = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
    if (!replacement.ok) throw new Error(replacement.error);
    handles.push(replacement.value);
    expect(replacement.value.generation).not.toBe(pipe.generation);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill();
    await parent.exited;
  }
});
