import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, open, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { HELD_FILES } from '../../../../daemon/lib/held-pipes/launch-line.ts';
import { heldWorld, hostProof, Lines, realClock, reattached, type Held } from '../support/held-fixture.ts';
import { hostSpawn, BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function world(...args: Parameters<typeof heldWorld>) {
  const w = await heldWorld(...args);
  worlds.push(w);
  return w;
}
async function launch(w: Held, command = w.command()) {
  const result = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command });
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  return result.value;
}
async function resume(w: Held, pipe: HeldPipe, offset: number) {
  const result = await reattached(w, pipe.generation, offset);
  handles.push(result);
  return result;
}
const send = (pipe: HeldPipe, message: object) => pipe.write(`${JSON.stringify(message)}\n`);

describe('generation-owned pane pipes', () => {
  test('round-trips whole lines and gives the durable sink their exact offsets', async () => {
    const w = await world();
    const pipe = await launch(w);
    const lines = new Lines(pipe);
    send(pipe, { id: 1 });
    await waitFor(() => lines.lines.length === 1, 'first answer');
    expect(lines.lines).toEqual(['{"re":1}']);
    expect(lines.offset).toBe(9);
    expect(lines.records[0]).toEqual({ kind: 'lines', bytes: new TextEncoder().encode('{"re":1}\n'), offset: 9 });
    expect(await w.pipes.alive(w.ferret)).toBe(true);
    pipe.closePipes();
    expect(pipe.pipes).toEqual([]);
    expect(await new Response(pipe.stderr).text()).toBe('');
  });
  test('makes the folder 0700, every entry 0600 and the input a FIFO', async () => {
    const w = await world();
    const pipe = await launch(w);
    const folder = w.folder(pipe.generation);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    for (const file of [
      HELD_FILES.input,
      HELD_FILES.output,
      HELD_FILES.errors,
      HELD_FILES.pid,
      HELD_FILES.start,
      HELD_FILES.identity,
      HELD_FILES.lock,
    ])
      expect((await stat(join(folder, file))).mode & 0o777).toBe(0o600);
    expect((await stat(join(folder, HELD_FILES.input))).isFIFO()).toBe(true);
  });
  test('keeps stdin alive after detach and keeps generation stable across daemon replacement', async () => {
    const w = await world();
    const first = await launch(w);
    const before = new Lines(first);
    send(first, { id: 1 });
    await waitFor(() => before.lines.length === 1, 'first reply');
    first.detach();
    const service = new HeldPipes(
      hostSpawn,
      realClock,
      new BunTmuxProcess('tmux', w.socket),
      w.files,
      hostProof,
      true,
      undefined,
      process.execPath,
    );
    let next: HeldPipe | undefined;
    await waitFor(async () => {
      const result = await service.reattach(w.ferret, { generation: first.generation, offset: before.offset });
      if (result.ok) next = result.value;
      return next !== undefined;
    }, 'new daemon writer');
    const pipe = next as HeldPipe;
    handles.push(pipe);
    const after = new Lines(pipe);
    send(pipe, { id: 2 });
    await waitFor(() => after.lines.length === 1, 'reattached reply');
    expect(pipe.generation).toBe(first.generation);
    expect(pipe.pid).toBe(first.pid);
    expect(after.lines).toEqual(['{"re":2}']);
  });
  test('resumes 200 lines without losing or repeating a record', async () => {
    const w = await world();
    const first = await launch(w);
    const before = new Lines(first);
    send(first, { burst: 200 });
    await waitFor(() => before.lines.length >= 50, 'fifty lines');
    const taken = before.lines.slice();
    const offset = before.offset;
    first.detach();
    const next = await resume(w, first, offset);
    const after = new Lines(next);
    await waitFor(() => after.lines.length === 200 - taken.length, 'remaining lines');
    expect([...taken, ...after.lines].map(line => JSON.parse(line).n)).toEqual(
      Array.from({ length: 200 }, (_, n) => n),
    );
  });
  test('fences a previous half-message before accepting another writer', async () => {
    const w = await world();
    const first = await launch(w);
    const before = new Lines(first);
    const fd = await open(join(w.folder(first.generation), 'in'), 'r+');
    await fd.write('{"id":9,"pa');
    await fd.close();
    first.detach();
    const next = await resume(w, first, before.offset);
    const after = new Lines(next);
    send(next, { id: 10 });
    await waitFor(() => after.lines.includes('{"re":10}'), 'valid message after fence');
    expect(after.lines.filter(line => line === '{"bad":true}')).toHaveLength(1);
  });
  test('refuses a competing writer before a send and later takes large messages whole', async () => {
    const w = await world();
    const first = await launch(w);
    expect(await w.pipes.reattach(w.ferret, { generation: first.generation, offset: 0 })).toEqual({
      ok: false,
      error: 'writer-busy',
    });
    first.detach();
    const next = await resume(w, first, 0);
    const lines = new Lines(next);
    for (let id = 11; id < 14; id++) send(next, { id, filler: 'x'.repeat(200_000) });
    await waitFor(() => lines.lines.length === 3, 'three large inputs');
    expect(lines.lines).toEqual(['{"re":11}', '{"re":12}', '{"re":13}']);
  });
  test('refuses oversized input and a full outbox synchronously', async () => {
    const w = await world({ maxOutboxMessages: 2, maxMessageBytes: 64 });
    const pipe = await launch(w);
    expect(() => pipe.write('x'.repeat(65))).toThrow('too-large');
    pipe.write('{"hold":false}\n');
    pipe.write('{"hold":false}\n');
    expect(() => pipe.write('{"id":3}\n')).toThrow('busy');
  });
  test('leaves unread final records available after exit without an eager reader', async () => {
    const w = await world();
    const pipe = await launch(w);
    send(pipe, { id: 1 });
    send(pipe, { exit: 3 });
    expect(await pipe.exited).toBe(3);
    const lines = new Lines(pipe);
    await lines.done;
    expect(lines.lines).toEqual(['{"re":1}']);
    expect(() => pipe.write('x')).toThrow('gone');
    expect(await w.pipes.alive(w.ferret)).toBe(false);
  });
  test('reads output and status written while detached, without another writer', async () => {
    const w = await world();
    const first = await launch(w);
    first.detach();
    const fd = await open(join(w.folder(first.generation), 'in'), 'r+');
    await fd.write('{"id":2}\n{"exit":4}\n');
    await fd.close();
    await waitFor(
      async () => (await readFile(join(w.folder(first.generation), 'exit'), 'utf8').catch(() => '')) !== '',
      'exit file',
    );
    const next = await resume(w, first, 0);
    const lines = new Lines(next);
    expect(await next.exited).toBe(4);
    await lines.done;
    expect(lines.lines).toEqual(['{"re":2}']);
  });
  test('changes generation on a new launch and refuses a cursor from an older generation', async () => {
    const w = await world();
    const first = await launch(w);
    send(first, { exit: 0 });
    await first.exited;
    await waitFor(async () => !(await w.pipes.alive(w.ferret)), 'first pane ended');
    const second = await launch(w);
    expect(second.generation).not.toBe(first.generation);
    expect(await w.pipes.reattach(w.ferret, { generation: first.generation, offset: 10 })).toEqual({
      ok: true,
      value: undefined,
    });
    await first.stop();
    const lines = new Lines(second);
    send(second, { id: 5 });
    await waitFor(() => lines.lines.length === 1, 'replacement survived old stop');
  });
  test('does not reattach if the named pipe is missing or has been replaced by a file', async () => {
    const w = await world();
    const first = await launch(w);
    first.detach();
    const input = join(w.folder(first.generation), 'in');
    await rm(input);
    expect(await w.pipes.reattach(w.ferret, { generation: first.generation, offset: 0 })).toEqual({
      ok: true,
      value: undefined,
    });
    await writeFile(input, 'invented ordinary file');
    expect(await w.pipes.reattach(w.ferret, { generation: first.generation, offset: 0 })).toEqual({
      ok: true,
      value: undefined,
    });
  });
  test('reports an oversized record with its range and keeps reading afterwards', async () => {
    const w = await world({ maxLineBytes: 4 });
    const pipe = await launch(w);
    const sink = new Lines(pipe);
    const output = await open(join(w.folder(pipe.generation), 'out.jsonl'), 'a');
    await output.write('abcde');
    await output.write('fg\nok\n');
    await output.close();
    await waitFor(() => sink.records.length === 2, 'oversize marker and next line');
    expect(sink.records[0]).toEqual({ kind: 'oversize', from: 0, offset: 8 });
    expect(sink.lines).toEqual(['ok']);
  });
  test('stops through the generation-owned pane even if the child ignores SIGTERM', async () => {
    const w = await world();
    const pipe = await launch(w);
    const lines = new Lines(pipe);
    send(pipe, { ignoreTerm: true });
    await waitFor(() => lines.lines.includes('{"ignoring":true}'), 'signal handler installed');
    await pipe.stop();
    await waitFor(async () => (await hostProof.startOf(pipe.pid)) === undefined, 'child stopped with pane');
    expect(await w.pipes.alive(w.ferret)).toBe(false);
  });
  test('refuses a folder reached through an alias without touching its contents', async () => {
    const w = await world();
    const outside = join(w.root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'out.jsonl'), 'invented sentinel');
    await mkdir(join(w.root, 'held-pipes'));
    await symlink(outside, join(w.root, 'held-pipes', w.ferret));
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'no-folder',
    });
    expect(await readFile(join(outside, 'out.jsonl'), 'utf8')).toBe('invented sentinel');
  });
  test('refuses unsupported hosts, unavailable executables, and a missing tmux', async () => {
    const w = await world();
    const off = new HeldPipes(hostSpawn, realClock, new BunTmuxProcess('tmux', w.socket), w.files, hostProof, false);
    expect(await off.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'unsupported',
    });
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: ['invented-unavailable-program'] })).toEqual({
      ok: false,
      error: 'not-started',
    });
    const broken = await world(
      {},
      {
        tmux: {
          execute: async () => {
            throw new Error('unavailable');
          },
        },
      },
    );
    expect(await broken.pipes.launch({ ferret: broken.ferret, cwd: broken.root, command: broken.command() })).toEqual({
      ok: false,
      error: 'no-tmux',
    });
  });
  test('refuses a launch that never records its process identity', async () => {
    const w = await world(
      { startDeadlineMs: 50 },
      { tmux: { execute: async () => ({ code: 0, stdout: '', stderr: '' }) } },
    );
    expect(await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).toEqual({
      ok: false,
      error: 'not-started',
    });
    expect(await w.pipes.reattach(w.ferret, { generation: '0'.repeat(24), offset: 0 })).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe('one readable process incarnation', () => {
  const procStat = (pid: number, state: string) =>
    `${pid} (invented child) ${state} 1 ${pid} ${pid} 0 -1 0 0 0 0 0 5 6 0 0 20 0 1 0 100 0 0`;
  test('fails closed for missing, malformed and zombie proc entries', async () => {
    const w = await world();
    const proof = new HostProcessProof(w.root);
    for (const [pid, content] of [
      [10, procStat(10, 'S')],
      [11, procStat(11, 'Z')],
      [12, 'malformed'],
      [13, procStat(13, 'X')],
    ] as const) {
      await mkdir(join(w.root, String(pid)));
      await writeFile(join(w.root, String(pid), 'stat'), content);
    }
    expect(await proof.startOf(10)).toBe(100);
    for (const pid of [11, 12, 13, 14, -1]) expect(await proof.startOf(pid)).toBeUndefined();
    expect(await hostProof.startOf(process.pid)).toBeGreaterThan(0);
    expect(await hostProof.startOf(2 ** 22 + 1)).toBeUndefined();
  });
});
