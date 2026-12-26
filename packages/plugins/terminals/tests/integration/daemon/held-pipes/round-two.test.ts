import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { Follower } from '../../../../daemon/adapters/held-pipes/follower.ts';
import { HELD_TOOLS, type HeldTools, runScript } from '../../../../daemon/lib/held-pipes/launch-line.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { err, ok } from '@ferretry/std';
import { HELD_PIPE_LIMITS } from '../../../../contract/held-pipes.ts';
import { heldWorld, hostProof, realClock, type Held } from '../support/held-fixture.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
for (const absent of [
  "can't find session: invented",
  'no server running on /invented/socket',
  'failed to connect',
  'error connecting to /invented/socket (No such file or directory)',
  'no current target',
])
  test(`a refused launch can retry after answered absence: ${absent}`, async () => {
    let fail = true;
    let tmux: TmuxCommandPort;
    const w = await heldWorld(
      {},
      {
        tmux: {
          execute: async args => {
            const result = await tmux.execute(args);
            return args[0] === 'has-session' && result.code !== 0 ? { code: 1, stdout: '', stderr: absent } : result;
          },
        },
      },
    );
    worlds.push(w);
    tmux = new BunTmuxProcess('tmux', w.socket);
    const service = w.service({
      launcher: {
        launch: async request => {
          if (!fail) return await w.deps.launcher.launch(request);
          fail = false;
          return err('failed');
        },
      },
    });
    expect(await service.launch(w.spec())).toEqual({ ok: false, error: 'no-tmux' });
    const result = await service.launch(w.spec());
    if (!result.ok) throw new Error(result.error);
    handles.push(result.value);
    expect(await service.alive(w.ferret)).toBe(true);
  });
for (const error of ['', 'permission denied', 'server exited unexpectedly'])
  test(`an unanswered session question still blocks: ${error || 'timeout'}`, async () => {
    const w = await heldWorld({}, { tmux: { execute: async () => ({ code: 1, stdout: '', stderr: error }) } });
    worlds.push(w);
    const launch = w.spec();
    expect(await w.pipes.launch(launch)).toEqual({ ok: false, error: 'no-tmux' });
    expect(await w.pipes.launch(launch)).toEqual({ ok: false, error: 'already-running' });
    expect(await w.pipes.reattach(w.ferret, 'start')).toEqual({ ok: true, value: undefined });
  });
test('HUP before the start mark exists never strands the child', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-held-early-stop-'));
  Bun.spawnSync(['mkfifo', '-m', '600', join(dir, 'in')]);
  const tools = Object.fromEntries(HELD_TOOLS.map(tool => [tool, Bun.which(tool) ?? tool])) as HeldTools;
  const script = runScript({
    generation: 'probe',
    work: process.cwd(),
    argv: ['/bin/sleep', '20'],
    tools,
    limits: { ...HELD_PIPE_LIMITS, stopGraceMs: 500 },
  }).replace("-c '( read -r STAT", "-c 'sleep 1; ( read -r STAT");
  expect(script).toContain("-c 'sleep 1; ( read -r STAT");
  await writeFile(join(dir, 'run'), script);
  const shell = Bun.spawn(['sh', './run'], {
    cwd: dir,
    stdout: 'ignore',
    stderr: 'ignore',
    env: { ...process.env, TMUX_PANE: '%1' },
  });
  let pid = 0;
  try {
    await Bun.sleep(300);
    shell.kill('SIGHUP');
    await Bun.sleep(3_000);
    pid = Number(await readFile(join(dir, 'pid'), 'utf8').catch(() => '0'));
    expect(pid > 0 && (await hostProof.startOf(pid)) !== undefined).toBe(false);
  } finally {
    if (pid > 0 && (await hostProof.startOf(pid)) !== undefined) {
      expect(await readlink(`/proc/${pid}/cwd`)).toBe(process.cwd());
      process.kill(pid, 'SIGKILL');
    }
    if (shell.exitCode === null && shell.signalCode === null) shell.kill('SIGKILL');
    await shell.exited;
    await rm(dir, { recursive: true, force: true });
  }
});
test('an empty read that raced final output must be followed by another read', async () => {
  let reads = 0;
  const seen: string[] = [];
  const follower = new Follower(
    {
      read: async () => {
        if (reads++ === 0) {
          follower.finish();
          return new Uint8Array();
        }
        return reads === 2 ? new TextEncoder().encode('last\n') : new Uint8Array();
      },
      close: async () => undefined,
    },
    { ...realClock, sleep: async () => undefined },
    0,
    1024,
  );
  for await (const record of follower.records())
    if (record.kind === 'lines') seen.push(new TextDecoder().decode(record.bytes));
  expect(seen).toEqual(['last\n']);
});

test('an accepted session is recovered even when the new-session response was lost', async () => {
  let tmux: TmuxCommandPort;
  const w = await heldWorld(
    {},
    {
      tmux: {
        execute: async args => {
          const result = await tmux.execute(args);
          return args[0] === 'new-session' ? { code: 1, stdout: '', stderr: '' } : result;
        },
      },
    },
  );
  worlds.push(w);
  tmux = new BunTmuxProcess('tmux', w.socket);
  const result = await w.pipes.launch(w.spec());
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  expect(await w.pipes.alive(w.ferret)).toBe(true);
});
test('answered absence recovers an interrupted startup with identity but no pid after a bounded look', async () => {
  const w = await heldWorld({ startDeadlineMs: 1_000, stopGraceMs: 50 });
  worlds.push(w);
  const generation = '0'.repeat(24);
  await w.files.create(w.ferret, generation);
  await writeFile(join(w.folder(generation), 'identity'), `${generation} %1\n`);
  const result = await w.pipes.launch(w.spec());
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  expect(result.value.generation).not.toBe(generation);
});
test('an unreadable identity path is unknown and never a cleanup permit', async () => {
  const w = await heldWorld();
  worlds.push(w);
  const generation = '0'.repeat(24);
  await w.files.create(w.ferret, generation);
  const outside = join(w.root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'kept'), 'invented sentinel');
  await rm(w.folder(generation), { recursive: true });
  await symlink(outside, w.folder(generation));
  expect(await w.pipes.launch(w.spec())).toEqual({
    ok: false,
    error: 'already-running',
  });
  expect(await readFile(join(outside, 'kept'), 'utf8')).toBe('invented sentinel');
});

test('proof appearing during the bounded startup look still blocks a replacement', async () => {
  let publish = false;
  const w = await heldWorld(
    { startDeadlineMs: 50, stopGraceMs: 50 },
    {
      tmux: {
        execute: async args => {
          if (args[0] === 'has-session' && publish) {
            publish = false;
            await writeFile(join(w.folder('0'.repeat(24)), 'start'), `${await hostProof.startOf(process.pid)}\n`);
            await writeFile(join(w.folder('0'.repeat(24)), 'pid'), `${process.pid}\n`);
          }
          return { code: 1, stdout: '', stderr: 'no server running on /invented/socket' };
        },
      },
    },
  );
  worlds.push(w);
  const generation = '0'.repeat(24);
  await w.files.create(w.ferret, generation);
  await writeFile(join(w.folder(generation), 'identity'), `${generation} %1\n`);
  publish = true;
  expect(await w.pipes.launch(w.spec())).toEqual({
    ok: false,
    error: 'already-running',
  });
});
