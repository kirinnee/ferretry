import { afterEach, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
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
  const result = await w.pipes.launch(
    w.spec([process.execPath, join(import.meta.dir, '..', 'fixtures', 'held-signals.ts'), mode, done]),
  );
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
test('stop ends the agent AND a stubborn child it started (the agent leads its own group)', async () => {
  const { w, pipe, lines, done } = await launched('grandchild');
  const grandchild = Number(JSON.parse(lines.lines.find(line => line.includes('grandchild')) as string).grandchild);
  try {
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
    await waitFor(async () => (await hostProof.startOf(grandchild)) === undefined, 'the child went with its group');
    expect(await w.pipes.alive(w.ferret)).toBe(false);
  } finally {
    await writeFile(done, 'done');
  }
});
test('the agent is the leader of its own group and its pid file names it', async () => {
  const w = await heldWorld();
  worlds.push(w);
  const result = await w.pipes.launch(w.spec());
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  const stat = await readFile(`/proc/${result.value.pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  expect(Number(fields[2])).toBe(result.value.pid);
  expect(await w.files.number(`${w.ferret}/${result.value.generation}`, 'pid')).toBe(result.value.pid);
  expect(await hostProof.leadsGroup(result.value.pid, result.value.start)).toBe(true);
});
test('a leader that is gone is never followed by a signal to its group number', async () => {
  const { w, pipe, lines, done } = await launched('grandchild');
  const grandchild = Number(JSON.parse(lines.lines.find(line => line.includes('grandchild')) as string).grandchild);
  try {
    // The agent dies by itself (this test's own checked agent); its child stays in the old group.
    process.kill(pipe.pid, 'SIGKILL');
    await pipe.exited;
    await w.pipes.alive(w.ferret);
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(grandchild)).toBeGreaterThan(0);
  } finally {
    await writeFile(done, 'done');
    await waitFor(async () => (await hostProof.startOf(grandchild)) === undefined, 'fixture child ended');
  }
});
test('the holder is gone and the agent lives: stop proves the leader and ends its group itself', async () => {
  const { w, pipe, lines, done } = await launched('grandchild');
  const grandchild = Number(JSON.parse(lines.lines.find(line => line.includes('grandchild')) as string).grandchild);
  const tmux = new BunTmuxProcess('tmux', w.socket);
  const holder = Number((await tmux.execute(['list-panes', '-a', '-F', '#{pane_pid}'])).stdout.trim());
  try {
    expect(holder).toBeGreaterThan(0);
    // The holder shell dies without a word (SIGKILL: nobody hears "end the pane"); the agent lives on in its own session.
    process.kill(holder, 'SIGKILL');
    await waitFor(async () => (await hostProof.startOf(holder)) === undefined, 'holder gone');
    expect(await hostProof.startOf(pipe.pid)).toBeGreaterThan(0);
    expect(await w.pipes.alive(w.ferret)).toBe(true);
    expect(await w.pipes.launch(w.spec())).toEqual({ ok: false, error: 'already-running' });
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
    await waitFor(async () => (await hostProof.startOf(grandchild)) === undefined, 'its child went with the group');
  } finally {
    await writeFile(done, 'done');
  }
});

test('a holder that hears nothing (its HUP is lost): stop ends the pane, then proves the leader and ends the agent itself', async () => {
  const { w, pipe, done } = await launched('grandchild');
  const tmux = new BunTmuxProcess('tmux', w.socket);
  const holder = Number((await tmux.execute(['list-panes', '-a', '-F', '#{pane_pid}'])).stdout.trim());
  try {
    // A stopped shell keeps every signal pending, the same as a signal lost in the moment two others arrive.
    process.kill(holder, 'SIGSTOP');
    expect(await hostProof.startOf(pipe.pid)).toBe(pipe.start);
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
  } finally {
    try {
      process.kill(holder, 'SIGKILL');
    } catch {
      /* already gone */
    }
    await writeFile(done, 'done');
  }
});

test('kill() begins the same way out as stop(): the holder is gone, the agent lives, and it ends', async () => {
  const { w, pipe, done } = await launched('grandchild');
  const tmux = new BunTmuxProcess('tmux', w.socket);
  const holder = Number((await tmux.execute(['list-panes', '-a', '-F', '#{pane_pid}'])).stdout.trim());
  try {
    process.kill(holder, 'SIGKILL');
    await waitFor(async () => (await hostProof.startOf(holder)) === undefined, 'holder gone');
    expect(await hostProof.startOf(pipe.pid)).toBeGreaterThan(0);
    pipe.kill();
    await waitFor(async () => (await hostProof.startOf(pipe.pid)) === undefined, 'the agent ended by kill()');
  } finally {
    await writeFile(done, 'done');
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
        leadsGroup: async (pid, start) => (unknown ? false : await hostProof.leadsGroup(pid, start)),
      },
    },
  );
  worlds.push(w);
  const result = await w.pipes.launch(w.spec());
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
    expect(await w.pipes.launch(w.spec())).toEqual({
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
  const result = await w.pipes.launch(
    w.spec([process.execPath, join(import.meta.dir, '..', 'fixtures', 'held-signals.ts'), 'both']),
  );
  if (!result.ok) throw new Error(result.error);
  const pipe = result.value;
  handles.push(pipe);
  const lines = new Lines(pipe);
  await waitFor(() => lines.lines.includes('{"ready":true}'), 'signal handlers');
  await pipe.detach();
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
    expect(await w.pipes.launch(w.spec())).toEqual({
      ok: false,
      error: 'already-running',
    });
    await waitFor(
      async () => (await hostProof.startOf(pipe.pid)) === undefined,
      'shell collected child after daemon death',
    );
    const replacement = await w.pipes.launch(w.spec());
    if (!replacement.ok) throw new Error(replacement.error);
    handles.push(replacement.value);
    expect(replacement.value.generation).not.toBe(pipe.generation);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill();
    await parent.exited;
  }
});

/** A generation folder written by hand for a process this test owns: pid, start mark and the pipe the daemon checks. */
async function craft(w: Held, pid: number, start: number): Promise<string> {
  const generation = 'a'.repeat(24);
  await w.files.create(w.ferret, generation);
  const folder = w.folder(generation);
  await writeFile(join(folder, 'pid'), `${pid}\n`);
  await writeFile(join(folder, 'start'), `${start}\n`);
  await writeFile(join(folder, 'out.jsonl'), '');
  return generation;
}

test('a foreign process that has the agent old number is not touched', async () => {
  const signals: [number, string][] = [];
  const w = await heldWorld({ stopGraceMs: 50 }, { signals: (leader, signal) => void signals.push([leader, signal]) });
  worlds.push(w);
  const foreign = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
  try {
    const start = (await hostProof.startOf(foreign.pid)) as number;
    const generation = await craft(w, foreign.pid, start + 1);
    const answer = await w.pipes.reattach(w.ferret, { generation, offset: 0 });
    if (!answer.ok || answer.value?.kind !== 'held') throw new Error('expected a handle');
    handles.push(answer.value);
    expect(await answer.value.stop()).toEqual({ ok: true, value: undefined });
    expect(signals).toEqual([]);
    expect(await hostProof.startOf(foreign.pid)).toBe(start);
  } finally {
    foreign.kill();
    await foreign.exited;
  }
});

test('a live process that does not lead its own group is never signalled by group: not provable is still-running', async () => {
  const signals: [number, string][] = [];
  const w = await heldWorld({ stopGraceMs: 50 }, { signals: (leader, signal) => void signals.push([leader, signal]) });
  worlds.push(w);
  const foreign = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' });
  try {
    const start = (await hostProof.startOf(foreign.pid)) as number;
    const generation = await craft(w, foreign.pid, start);
    const answer = await w.pipes.reattach(w.ferret, { generation, offset: 0 });
    if (!answer.ok || answer.value?.kind !== 'held') throw new Error('expected a handle');
    handles.push(answer.value);
    expect(await answer.value.stop()).toEqual({ ok: false, error: 'still-running' });
    expect(signals).toEqual([]);
    expect(await hostProof.startOf(foreign.pid)).toBe(start);
    expect(await w.pipes.alive(w.ferret)).toBe(true);
  } finally {
    foreign.kill();
    await foreign.exited;
  }
});
