/** The linked machine's tmux runner against the REAL tmux: each run has its own private socket in its own folder. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LinkedPane } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { linkedPanes } from '../../../tail/runner.ts';

const environment = (home: string): Record<string, string> => ({ PATH: process.env.PATH ?? '', HOME: home });

const rooms: { folder: string; socket: string }[] = [];
afterEach(async () => {
  for (const room of rooms.splice(0)) {
    await bunSpawn(environment(room.folder)).run('tmux', ['-S', room.socket, 'kill-server']);
    await rm(room.folder, { recursive: true, force: true });
  }
});

/** A folder of its own, with a socket in it and a user tmux config that would leave a mark if it were read. */
async function room() {
  const folder = await mkdtemp(join(tmpdir(), 'lp-'));
  const socket = join(folder, 't.sock');
  rooms.push({ folder, socket });
  await writeFile(join(folder, '.tmux.conf'), `run-shell "touch ${folder}/config-was-read"\n`);
  const env = environment(folder);
  const spawn = bunSpawn(env);
  const panes = linkedPanes({
    spawn,
    socketPath: socket,
    environmentNames: Object.keys(env),
    now: () => Date.now(),
    sleep: async ms => await Bun.sleep(Math.min(ms, 20)),
  });
  return { folder, socket, spawn, panes };
}

const pane = (cwd: string, script: string, more: Partial<LinkedPane> = {}): LinkedPane => ({
  ferret: 'f1',
  command: ['sh', '-c', script],
  cwd,
  execChain: ['sh', 'sleep'],
  harness: 'claude-code',
  ...more,
});

const exists = async (path: string): Promise<boolean> =>
  await stat(path).then(
    () => true,
    () => false,
  );

const eventually = async (path: string): Promise<string> => {
  for (let turn = 0; turn < 500 && !(await exists(path)); turn += 1) await Bun.sleep(20);
  return await readFile(path, 'utf8');
};

describe('the tmux runner of a linked machine', () => {
  test('starts in a folder named to look like a command, runs nothing from the name, and stops', async () => {
    const { folder, panes } = await room();
    const odd = join(folder, 'a b\'"#{pane_id}$(touch x)`touch y`;');
    await mkdir(odd);

    expect(
      await panes.start(pane(odd, `pwd > ${folder}/where.tmp; mv ${folder}/where.tmp ${folder}/where; exec sleep 60`)),
    ).toEqual({});

    expect(await eventually(join(folder, 'where'))).toBe(`${odd}\n`);
    expect([await exists(join(odd, 'x')), await exists(join(odd, 'y'))]).toEqual([false, false]);
    expect(await exists(join(folder, 'config-was-read'))).toBeFalse();
    expect(await panes.alive('f1')).toBeTrue();
    expect(await panes.stop('f1', 'now')).toBeTrue();
    expect(await panes.alive('f1')).toBeFalse();
  });

  test('cannot tell whether a ferret runs where tmux cannot be asked', async () => {
    const { folder, socket } = await room();
    const none = linkedPanes({
      spawn: bunSpawn({ PATH: folder }),
      socketPath: socket,
      environmentNames: ['PATH'],
      now: () => 0,
      sleep: async () => {},
    });

    expect(await none.alive('f1')).toBeUndefined();
  });

  test('a stop of a ferret that never ran is done, and nothing of it is alive', async () => {
    const { panes } = await room();

    expect(await panes.stop('nobody', 'polite')).toBeTrue();
    expect(await panes.alive('nobody')).toBeFalse();
  });

  test('never starts over a ferret that is there, and ends neither', async () => {
    const { folder, panes } = await room();
    await panes.start(pane(folder, 'exec sleep 60'));

    await expect(panes.start(pane(folder, 'exec sleep 60'))).rejects.toThrow('may already be running');

    expect(await panes.alive('f1')).toBeTrue();
  });

  test('says the first prompt was not typed where no prompt ever shows', async () => {
    const { folder, panes } = await room();

    expect(await panes.start(pane(folder, 'exec sleep 60', { prompt: 'hello' }))).toEqual({ promptNotTyped: true });

    expect(await panes.alive('f1')).toBeTrue();
  });

  test('says a harness that ends at once ended, and leaves nothing of it', async () => {
    const { folder, panes } = await room();

    expect(await panes.start(pane(folder, 'exit 1', { prompt: 'hello' }))).toEqual({
      failed: 'the harness ended as soon as it started',
    });

    expect(await panes.alive('f1')).toBeFalse();
  });

  test('says so where tmux is not installed', async () => {
    const { folder, socket } = await room();
    const none = linkedPanes({
      spawn: bunSpawn({ PATH: folder }),
      socketPath: socket,
      environmentNames: ['PATH'],
      now: () => 0,
      sleep: async () => {},
    });

    expect(await none.start(pane(folder, 'exec sleep 60'))).toEqual({
      failed: 'tmux is not installed on that machine',
    });
  });

  test('the pane outlives the process that started it, and a new one can stop it', async () => {
    const { folder, socket, panes } = await room();
    const starter = join(folder, 'starter.ts');
    const runner = join(import.meta.dir, '../../../tail/runner.ts');
    const kernel = Bun.resolveSync('@ferretry/kernel/host', import.meta.dir);
    await writeFile(
      starter,
      `import { bunSpawn } from ${JSON.stringify(kernel)};
import { linkedPanes } from ${JSON.stringify(runner)};
const env = ${JSON.stringify(environment(folder))};
const panes = linkedPanes({ spawn: bunSpawn(env), socketPath: ${JSON.stringify(socket)}, environmentNames: Object.keys(env), now: () => Date.now(), sleep: ms => Bun.sleep(ms) });
await panes.start(${JSON.stringify(pane(folder, 'exec sleep 60'))});
console.log('started');
await Bun.sleep(60_000);
`,
    );
    // A group of its own, ended whole, as a service manager that kills the link would at most with KillMode=process.
    const child = Bun.spawn([process.execPath, starter], { stdout: 'pipe', stderr: 'inherit', detached: true });
    const reader = child.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('started\n');

    process.kill(-child.pid, 'SIGKILL');
    await child.exited;

    expect(await panes.alive('f1')).toBeTrue();
    expect(await panes.stop('f1', 'now')).toBeTrue();
  });
});
