import { afterEach, expect, test } from 'bun:test';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';

import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import { heldWorld, hostProof, Lines, type Held } from '../support/held-fixture.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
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
  const r = await w.pipes.launch(w.spec());
  if (!r.ok) throw new Error(r.error);
  handles.push(r.value);
  return r.value;
}
test('a failed lookup cannot poison the next operation on the ferret lifecycle queue', async () => {
  const w = await world();
  let lookups = 0;
  const service = w.service({
    which: async () => {
      if (lookups++ === 0) throw new Error('invented lookup failure');
      return process.execPath;
    },
  });
  const launch = w.spec(['lookup', w.command()[1] as string]);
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
  expect(await w.pipes.launch(w.spec())).toEqual({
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
  await pipe.detach();
  await rm(join(w.folder(pipe.generation), 'out.jsonl'));
  const result = await w.pipes.reattach(w.ferret, { generation: pipe.generation, offset: 0 });
  expect(result).toEqual({ ok: false, error: 'unreadable' });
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
test('the closed lines of a deleted ferret go whole, and nothing goes while its agent runs', async () => {
  const w = await world();
  const pipe = await launched(w);
  const other = 'held-other' as typeof w.ferret;
  await w.files.create(other, '1'.repeat(24));
  expect(await w.pipes.forget(w.ferret)).toBe(false);
  expect(await w.pipes.alive(w.ferret)).toBe(true);

  await pipe.stop();
  expect(await w.pipes.forget(w.ferret)).toBe(true);
  expect(await w.files.ferrets()).toEqual([other]);
  expect(await w.files.current(other)).toBe('1'.repeat(24));
});
test('a folder that holds anything Ferretry did not put there is left as it is', async () => {
  const w = await world();
  await w.files.create(w.ferret, '2'.repeat(24));
  const folder = join(w.folder('2'.repeat(24)), '..');
  const strange = join(folder, 'notes.txt');
  await writeFile(strange, 'somebody else');
  expect(await w.files.removeFerret(w.ferret)).toBe(false);
  expect(await w.files.current(w.ferret)).toBe('2'.repeat(24));
  await rm(strange);

  // A link is never followed and never removed, and a strange file inside a generation keeps its folder.
  const away = join(w.root, 'away');
  await mkdir(away);
  await writeFile(join(away, 'out.jsonl'), 'not ours');
  await symlink(away, join(folder, '3'.repeat(24)));
  expect(await w.files.removeFerret(w.ferret)).toBe(false);
  expect(await readFile(join(away, 'out.jsonl'), 'utf8')).toBe('not ours');
  await rm(join(folder, '3'.repeat(24)));
  await writeFile(join(w.folder('2'.repeat(24)), 'notes.txt'), 'somebody else');
  expect(await w.files.removeFerret(w.ferret)).toBe(false);
  expect(await readFile(join(w.folder('2'.repeat(24)), 'notes.txt'), 'utf8')).toBe('somebody else');
});
test('a folder that cannot be read is told as not removed, and the next pass tries again', async () => {
  const unreadable = {
    entries: async () => {
      throw new Error('made-up fault');
    },
  };
  expect(await new HeldFiles(unreadable as never, {} as never, {} as never).removeFerret('held-gone')).toBe(false);
});
