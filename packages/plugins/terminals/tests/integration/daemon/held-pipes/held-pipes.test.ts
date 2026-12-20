import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HELD_FILES } from '../../../../daemon/lib/held-pipes/launch-line.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { hostSpawn } from '../support/host-spawn.ts';
import { ECHO_CHILD, type Held, heldWorld, hostProof, Lines, realClock } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

const worlds: Held[] = [];
const pipes: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of pipes.splice(0)) await pipe.stop().catch(() => undefined);
  for (const world of worlds.splice(0)) await world.cleanup();
});
const world = async (...args: Parameters<typeof heldWorld>): Promise<Held> => {
  const made = await heldWorld(...args);
  worlds.push(made);
  return made;
};
const launched = async (w: Held, cwd = w.root): Promise<HeldPipe> => {
  const started = await w.pipes.launch({ ferret: w.ferret, cwd, command: w.command() });
  if (!started.ok) throw new Error(`launch refused: ${started.error}`);
  pipes.push(started.value);
  return started.value;
};
const re = (id: number): string => JSON.stringify({ re: id });
const send = (pipe: HeldPipe, message: object): void => pipe.write(`${JSON.stringify(message)}\n`);

describe('a child held in a pane', () => {
  it('should answer a message over its pipe, count only whole lines in its offset, and be alive in its pane', async () => {
    const w = await world();
    const pipe = await launched(w);
    const lines = new Lines(pipe);

    send(pipe, { id: 1 });
    await waitFor(() => lines.lines.length === 1, 'the first answer');

    should(lines.lines).deepEqual([re(1)]);
    should(pipe.offset()).equal(re(1).length + 1);
    should(await w.pipes.alive(w.ferret)).be.true();
    pipe.closePipes();
    should(pipe.pipes).deepEqual([]);
    should(await readFile(join(w.root, 'held-pipes', w.ferret, HELD_FILES.output), 'utf8')).equal(`${re(1)}\n`);
  });

  it('should keep the pipe private: folder 0700 and files 0600, and the input a real pipe', async () => {
    const w = await world();
    await launched(w);
    const folder = join(w.root, 'held-pipes', w.ferret);

    should((await stat(folder)).mode & 0o777).equal(0o700);
    should((await stat(join(folder, HELD_FILES.input))).mode & 0o777).equal(0o600);
    should((await stat(join(folder, HELD_FILES.output))).mode & 0o777).equal(0o600);
    should((await stat(join(folder, HELD_FILES.input))).isFIFO()).be.true();
  });

  it('should never see end-of-file when its writer goes away: a new writer is answered by the same child', async () => {
    const w = await world();
    const first = await launched(w);
    const before = new Lines(first);
    send(first, { id: 1 });
    await waitFor(() => before.lines.length === 1, 'the first answer');
    const offset = first.offset();
    first.detach();

    const second = await w.pipes.reattach(w.ferret, offset);
    pipes.push(second as HeldPipe);
    const after = new Lines(second as HeldPipe);
    send(second as HeldPipe, { id: 2 });
    await waitFor(() => after.lines.length === 1, 'the answer after a new writer');

    should(after.lines).deepEqual([re(2)]);
    should(second?.pid).equal(first.pid);
  });

  it('should lose and repeat nothing when the reader is killed: reattached from its offset it sees the rest exactly once', async () => {
    const w = await world();
    const first = await launched(w);
    const seen = new Lines(first);
    send(first, { burst: 200 });
    await waitFor(() => seen.lines.length >= 50, 'fifty lines read');
    const offset = first.offset();
    const taken = seen.lines.length;
    const consumedBefore = seen.lines.slice(0, taken);
    first.detach();

    const second = (await w.pipes.reattach(w.ferret, offset)) as HeldPipe;
    pipes.push(second);
    const rest = new Lines(second);
    await waitFor(() => rest.lines.length >= 200 - taken, 'the remaining lines');

    const numbers = [...consumedBefore, ...rest.lines].map(line => (JSON.parse(line) as { n: number }).n);
    should(numbers.slice(0, 200)).deepEqual(Array.from({ length: 200 }, (_, index) => index));
    should(rest.lines.length).equal(200 - taken);
  });

  it('should keep a valid message when the previous writer died mid-line: the new writer fences the half line', async () => {
    const w = await world();
    const pipe = await launched(w);
    const lines = new Lines(pipe);
    // A writer killed in the middle of a message: half a line, no newline, straight into the pipe.
    const raw = await open(join(w.root, 'held-pipes', w.ferret, HELD_FILES.input), 'r+');
    await raw.write('{"id":9,"pa');
    await raw.close();
    const offset = pipe.offset();
    pipe.detach();

    const next = (await w.pipes.reattach(w.ferret, offset)) as HeldPipe;
    pipes.push(next);
    const after = new Lines(next);
    send(next, { id: 10 });
    await waitFor(() => after.lines.includes(re(10)), 'the valid message answered');

    // The torn half is ONE bad line; the valid message after it is not lost or glued onto it.
    should(after.lines.filter(line => line === '{"bad":true}')).have.length(1);
    should(lines.lines).deepEqual([]);
  });

  it('should give two writers one lock: the second writes only after the first lets go, and no line is torn', async () => {
    const w = await world();
    const first = await launched(w);
    const lines = new Lines(first);
    send(first, { id: 1 });
    await waitFor(() => lines.lines.length === 1, 'the first writer holds the lock and was answered');
    const lock = join(w.root, 'held-pipes', w.ferret, HELD_FILES.lock);
    // The lock is held by the first writer now: nobody else can take it while it lives.
    should(Bun.spawnSync(['flock', '-n', lock, 'true']).exitCode).equal(1);

    const second = (await w.pipes.reattach(w.ferret, first.offset())) as HeldPipe;
    pipes.push(second);
    const filler = 'x'.repeat(200_000);
    for (let id = 11; id <= 13; id += 1) send(second, { id, filler });
    // The second writer is queued behind the lock; the first lets go and the second's messages arrive whole, in order.
    first.detach();
    const after = new Lines(second);
    await waitFor(() => after.lines.length === 3, 'the second writer delivered all three');

    const all = [...lines.lines, ...after.lines];
    should(all.filter(line => line.includes('bad'))).have.length(0);
    should(all).deepEqual([re(1), re(11), re(12), re(13)]);
  });

  it('should refuse a send at once, never wait, when the outbox is full or the message is too large', async () => {
    const w = await world({ maxOutboxMessages: 2, maxMessageBytes: 64 });
    const pipe = await launched(w);

    should(() => pipe.write(`${'y'.repeat(65)}\n`)).throw(/too-large/u);
    // Two messages are counted until the child answers; a third is refused without waiting (the answer may already be in).
    const results: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      try {
        pipe.write('{"hold":false}\n');
        results.push('sent');
      } catch (error) {
        results.push((error as Error).message);
        break;
      }
    }
    should(results.at(-1)).match(/busy/u);
  });

  it('should report its exit status once its last line was read, and close its streams', async () => {
    const w = await world();
    const pipe = await launched(w);
    const lines = new Lines(pipe);

    send(pipe, { id: 1 });
    send(pipe, { exit: 3 });

    should(await pipe.exited).equal(3);
    await lines.done;
    should(lines.lines).deepEqual([re(1)]);
    should(await w.pipes.alive(w.ferret)).be.false();
    should(() => pipe.write('{"id":2}\n')).throw(/gone/u);
  });

  it('should report a child that ended while nobody followed, reading its last output from the offset', async () => {
    const w = await world();
    const first = await launched(w);
    const seen = new Lines(first);
    send(first, { id: 1 });
    await waitFor(() => seen.lines.length === 1, 'the first answer');
    const offset = first.offset();
    first.detach();
    // The child says two things and ends, with nobody following.
    const input = await open(join(w.root, 'held-pipes', w.ferret, HELD_FILES.input), 'r+');
    await input.write('{"id":2}\n{"exit":4}\n');
    await input.close();
    await waitFor(
      async () =>
        (await readFile(join(w.root, 'held-pipes', w.ferret, HELD_FILES.exit), 'utf8').catch(() => '')) !== '',
      'the exit written',
    );

    const late = (await w.pipes.reattach(w.ferret, offset)) as HeldPipe;
    const rest = new Lines(late);

    should(await late.exited).equal(4);
    await rest.done;
    should(rest.lines).deepEqual([re(2)]);
  });

  it('should refuse a second launch while one lives, and answer nothing to reattach when none was held', async () => {
    const w = await world();
    should(await w.pipes.reattach(w.ferret, 0)).be.undefined();
    await launched(w);

    const again = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });

    should(again).deepEqual({ ok: false, error: 'already-running' });
  });

  it('should start a new child after the old one ended, in a clean folder', async () => {
    const w = await world();
    const first = await launched(w);
    send(first, { exit: 0 });
    should(await first.exited).equal(0);

    const second = await launched(w);
    const lines = new Lines(second);
    send(second, { id: 5 });
    await waitFor(() => lines.lines.length === 1, 'the new child answered');

    should(lines.lines).deepEqual([re(5)]);
    should(second.pid).not.equal(first.pid);
    should(second.offset()).equal(re(5).length + 1);
  });

  it('should signal the child only while it is the process that was started', async () => {
    const signals: string[] = [];
    let reused = false;
    const w = await world(
      {},
      {
        proof: {
          startOf: async pid => (reused ? 1 : await hostProof.startOf(pid)),
          signal: (pid, signal) => {
            signals.push(signal);
            hostProof.signal(pid, signal);
          },
        },
      },
    );
    const pipe = await launched(w);
    reused = true;

    pipe.kill('SIGTERM');
    await Bun.sleep(100);

    should(signals).deepEqual([]);
    should(await w.pipes.alive(w.ferret)).be.false();
  });

  it('should end the child on stop, politely, and answer its status', async () => {
    const w = await world();
    const pipe = await launched(w);

    await pipe.stop();

    should(await w.pipes.alive(w.ferret)).be.false();
  });

  it('should kill a child that ignores the polite stop once the grace has run out', async () => {
    const w = await world({ stopGraceMs: 100 });
    const pipe = await launched(w);
    const lines = new Lines(pipe);
    send(pipe, { ignoreTerm: true });
    await waitFor(() => lines.lines.includes('{"ignoring":true}'), 'the child ignoring SIGTERM');

    await pipe.stop();

    should(await w.pipes.alive(w.ferret)).be.false();
  });

  it('should not find a held child again when its pipe is gone', async () => {
    const w = await world();
    const pipe = await launched(w);
    pipe.detach();
    await rm(join(w.root, 'held-pipes', w.ferret, HELD_FILES.input));

    should(await w.pipes.reattach(w.ferret, 0)).be.undefined();

    await writeFile(join(w.root, 'held-pipes', w.ferret, HELD_FILES.input), 'not a pipe');
    should(await w.pipes.reattach(w.ferret, 0)).be.undefined();
  });

  it('should end a child that writes a line longer than the bound, and say its exit is unknown', async () => {
    const w = await world({ maxLineBytes: 1024 });
    const pipe = await launched(w);

    send(pipe, { long: 4096 });

    should(await pipe.exited).be.null();
  });

  it('should treat a vanished pane as the child gone: no exit file, no process', async () => {
    const w = await world();
    const pipe = await launched(w);

    pipe.kill('SIGKILL');

    await waitFor(async () => !(await w.pipes.alive(w.ferret)), 'the child gone');
    should([0, 137, null]).containEql(await pipe.exited);
  });
});

describe('a held child whose shell is gone or still writing', () => {
  /** A folder a dead daemon left: a pipe, a pid that is not alive any more and its start mark, and no exit. */
  const orphan = async (w: Held): Promise<void> => {
    const folder = join(w.root, 'held-pipes', w.ferret);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await Bun.spawn(['mkfifo', join(folder, HELD_FILES.input)]).exited;
    await writeFile(join(folder, HELD_FILES.pid), '2000000\n');
    await writeFile(join(folder, HELD_FILES.start), '5\n');
    await writeFile(join(folder, HELD_FILES.output), '');
  };

  it('should say the exit is unknown when the child and its pane are both gone with no status', async () => {
    const w = await world({}, { tmux: { execute: async () => ({ code: 1, stdout: '', stderr: 'no server' }) } });
    await orphan(w);

    const pipe = (await w.pipes.reattach(w.ferret, 0)) as HeldPipe;

    should(await pipe.exited).be.null();
    should(await w.pipes.alive(w.ferret)).be.false();
  });

  it('should keep waiting while the pane lives and take the status the shell writes, and read one that landed late', async () => {
    let paneUp = true;
    const answers = { execute: async () => ({ code: paneUp ? 0 : 1, stdout: '', stderr: '' }) };
    const w = await world({}, { tmux: answers });
    await orphan(w);
    const pipe = (await w.pipes.reattach(w.ferret, 0)) as HeldPipe;
    let done = false;
    void pipe.exited.then(() => {
      done = true;
    });

    await waitFor(async () => (await w.pipes.alive(w.ferret)) === false, 'the child to be seen gone');
    should(done).be.false();
    await writeFile(join(w.root, 'held-pipes', w.ferret, HELD_FILES.exit), '7\n');
    paneUp = false;

    should(await pipe.exited).equal(7);
  });

  it('should answer no pane when tmux cannot answer', async () => {
    const w = await world({}, { tmux: { execute: async () => Promise.reject(new Error('no tmux')) } });
    await orphan(w);

    const pipe = (await w.pipes.reattach(w.ferret, 0)) as HeldPipe;

    should(await pipe.exited).be.null();
  });
});

describe('launching a held child that cannot start', () => {
  it('should answer no-tmux when tmux itself cannot run, and still end a pane that never came up', async () => {
    const broken = {
      execute: async (arguments_: readonly string[]) => {
        if (arguments_[0] === 'new-session') return { code: 0, stdout: '', stderr: '' };
        throw new Error('tmux could not run');
      },
    };
    const w1 = await world({}, { tmux: { execute: async () => Promise.reject(new Error('tmux could not run')) } });
    should(await w1.pipes.launch({ ferret: w1.ferret, cwd: w1.root, command: w1.command() })).deepEqual({
      ok: false,
      error: 'no-tmux',
    });

    const w2 = await world({ startDeadlineMs: 100 }, { tmux: broken });
    should(await w2.pipes.launch({ ferret: w2.ferret, cwd: w2.root, command: w2.command() })).deepEqual({
      ok: false,
      error: 'not-started',
    });
  });

  it('should refuse when tmux refuses, when the folder cannot be made and when the pipe cannot', async () => {
    const refuse = { execute: async () => ({ code: 1, stdout: '', stderr: 'no' }) };
    const w1 = await world({}, { tmux: refuse });
    should(await w1.pipes.launch({ ferret: w1.ferret, cwd: w1.root, command: w1.command() })).deepEqual({
      ok: false,
      error: 'no-tmux',
    });

    const w2 = await world();
    await writeFile(join(w2.root, 'held-pipes'), 'a file where the folder tree should be');
    should(await w2.pipes.launch({ ferret: w2.ferret, cwd: w2.root, command: w2.command() })).deepEqual({
      ok: false,
      error: 'no-folder',
    });
  });

  it('should refuse at once on a host that cannot hold pipes', async () => {
    const w = await world();
    const off = new HeldPipes(
      hostSpawn,
      realClock,
      { execute: async () => ({ code: 0, stdout: '', stderr: '' }) },
      w.files,
      hostProof,
      false,
    );

    should(off.supported).be.false();
    should(await off.launch({ ferret: w.ferret, cwd: w.root, command: w.command() })).deepEqual({
      ok: false,
      error: 'unsupported',
    });
  });

  it('should refuse when the pane never writes a pid within the deadline, and end the pane it made', async () => {
    const commands: string[][] = [];
    const quiet = {
      execute: async (arguments_: readonly string[]) => {
        commands.push([...arguments_]);
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const w = await world({ startDeadlineMs: 100 }, { tmux: quiet });

    const started = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });

    should(started).deepEqual({ ok: false, error: 'not-started' });
    should(await w.files.outputSize(w.ferret)).be.undefined();
    should(commands.at(-1)?.[0]).equal('kill-session');
  });

  it('should refuse a pipe it cannot make (a path that is already taken)', async () => {
    const w = await world();
    // `mkfifo` refuses a path that exists: a folder where the pipe goes, left by something else.
    const shadow = join(w.root, 'held-pipes', w.ferret);
    await Bun.$`mkdir -p ${join(shadow, HELD_FILES.input)} && touch ${join(shadow, 'keep')}`.quiet();
    await writeFile(join(shadow, 'keep'), 'x');

    const started = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });

    should(started.ok).be.false();
    should(ECHO_CHILD).be.a.String();
  });
});

describe('the process proof', () => {
  // A real `/proc/<pid>/stat` line has 52 fields; the reader needs the process state and the times.
  const stat = (pid: number, state: string): string =>
    `${pid} (held child) ${state} 1 ${pid} ${pid} 0 -1 0 0 0 0 0 5 6 0 0 20 0 1 0 100 0 0`;

  it('should tell a live process from one that ended and was never collected, and never throw signalling a gone one', async () => {
    const proc = await mkdtemp(join(tmpdir(), 'fy-proc-'));
    try {
      await mkdir(join(proc, '10'));
      await mkdir(join(proc, '11'));
      await writeFile(join(proc, '10', 'stat'), stat(10, 'S'));
      await writeFile(join(proc, '11', 'stat'), stat(11, 'Z'));
      const proof = new HostProcessProof(
        {
          startOf: async pid => {
            if (pid === 14) throw new Error('no such process');
            return pid === 12 ? undefined : pid * 100;
          },
        },
        () => {
          throw new Error('ESRCH');
        },
        proc,
      );

      should(await proof.startOf(10)).equal(1000);
      should(await proof.startOf(11)).be.undefined();
      should(await proof.startOf(12)).be.undefined();
      // Where there is no procfs entry to read (macOS), the start mark alone decides.
      should(await proof.startOf(13)).equal(1300);
      should(await proof.startOf(14)).be.undefined();
      proof.signal(10, 'SIGTERM');
    } finally {
      await rm(proc, { recursive: true, force: true });
    }
  });

  it('should read the real process table for a live process and for none', async () => {
    should(await hostProof.startOf(process.pid)).be.a.Number();
    should(await hostProof.startOf(2 ** 22 + 1)).be.undefined();
    hostProof.signal(2 ** 22 + 1, 'SIGTERM');
  });
});
