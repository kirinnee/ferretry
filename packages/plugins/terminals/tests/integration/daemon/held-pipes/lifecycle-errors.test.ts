import { afterEach, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { heldWorld, hostProof, realClock, Lines, type Held } from '../support/held-fixture.ts';
import { hostSpawn, BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';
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
async function launched(w: Held) {
  const r = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
  if (!r.ok) throw new Error(r.error);
  handles.push(r.value);
  return r.value;
}
test('a failed lookup cannot poison the next operation on the ferret lifecycle queue', async () => {
  const w = await world();
  let lookups = 0;
  const service = new HeldPipes(
    hostSpawn,
    realClock,
    new BunTmuxProcess('tmux', w.socket),
    w.files,
    hostProof,
    true,
    undefined,
    process.execPath,
    async () => {
      if (lookups++ === 0) throw new Error('invented lookup failure');
      return process.execPath;
    },
  );
  const launch = { ferret: w.ferret, cwd: w.root, command: ['lookup', w.command()[1] as string] as const };
  const first = service.launch(launch).then(
    () => '',
    error => (error as Error).message,
  );
  const second = service.launch(launch);
  expect(await first).toBe('invented lookup failure');
  const result = await second;
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  expect(await service.alive(w.ferret)).toBe(true);
});
test('unavailable pane proof during an interrupted start refuses a replacement', async () => {
  const w = await world(
    {},
    {
      tmux: {
        execute: async () => {
          throw new Error('unavailable tmux');
        },
      },
    },
  );
  await w.files.create(w.ferret, '0'.repeat(24));
  expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
    ok: false,
    error: 'already-running',
  });
  expect(await w.pipes.alive(w.ferret)).toBe(false);
});
for (const failedCommand of ['if-shell', 'display-message'])
  test(`a failed ${failedCommand} stop request is retryable`, async () => {
    let refuse = true;
    let tmux: TmuxCommandPort;
    const w = await world(
      { stopGraceMs: 0 },
      {
        tmux: {
          execute: async args => {
            if (refuse && args[0] === failedCommand) throw new Error('invented stop failure');
            return await tmux.execute(args);
          },
        },
      },
    );
    tmux = new BunTmuxProcess('tmux', w.socket);
    const pipe = await launched(w);
    try {
      expect(await pipe.stop()).toEqual({ ok: false, error: 'still-running' });
      expect(await w.pipes.alive(w.ferret)).toBe(true);
    } finally {
      refuse = false;
      expect((await pipe.stop()).ok).toBe(true);
    }
  });
test('unreadable output never yields a writable reattachment', async () => {
  const w = await world();
  const pipe = await launched(w);
  pipe.detach();
  await rm(join(w.folder(pipe.generation), 'out.jsonl'));
  await waitFor(
    () => Bun.spawnSync(['flock', '-n', join(w.folder(pipe.generation), 'lock'), 'true']).exitCode === 0,
    'old writer released',
  );
  const result = await w.pipes.reattach(w.ferret, { generation: pipe.generation, offset: 0 });
  expect(result).toEqual({ ok: false, error: 'writer-busy' });
  expect(() => w.pipes.reattach(w.ferret, { generation: pipe.generation, offset: -1 })).toThrow('offset');
  expect(await w.pipes.alive(w.ferret)).toBe(true);
});
test('kill requests terminate the owned agent without fabricating an exit', async () => {
  const w = await world();
  const pipe = await launched(w);
  const lines = new Lines(pipe);
  pipe.write('{"id":3}\n');
  await waitFor(() => lines.lines.length === 1, 'reply');
  pipe.kill('SIGKILL');
  await pipe.exited;
  expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
  pipe.kill();
});
