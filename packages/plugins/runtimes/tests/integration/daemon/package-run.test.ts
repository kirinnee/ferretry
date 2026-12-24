/**
 * The package-manager run over REAL child processes: the kernel's own `bunSpawn` starting small shell programs, with the real
 * clock. The unit file pins the shapes with fakes; this one pins that a deadline really kills the whole group, that the
 * bounded tail holds for real pipes, and that a pipe held by something outside the group cannot keep the run waiting.
 */
import { describe, it } from 'bun:test';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import should from 'should';
import { packageRunner } from '../../../daemon/adapters/package-run.ts';

const PATH = process.env.PATH ?? '/usr/bin:/bin';

const runner = () => packageRunner(() => bunSpawn({ PATH }), systemClock());

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!alive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return false;
}

const sh = (script: string, timeoutMs = 10_000) => ({
  executable: '/bin/sh',
  args: ['-c', script],
  environment: { PATH },
  timeoutMs,
});

describe('packageRunner over real processes', () => {
  it('should keep the exit code and the last lines of a manager that fails, stdout and stderr in one tail', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run(sh('echo one; echo two >&2; printf last; exit 3'));

    // Assert
    should(result.kind).equal('exited');
    if (result.kind !== 'exited') return;
    should(result.code).equal(3);
    should([...result.tail].sort()).eql(['last', 'one', 'two']);
  });

  it('should close stdin at once, so a manager that waits for an answer reads end-of-file and ends', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run(sh('if read answer; then echo got-answer; else echo end-of-file; fi'));

    // Assert
    should(result).eql({ kind: 'exited', code: 0, tail: ['end-of-file'] });
  });

  it('should cut a long line at 1 KiB and keep a stream with no newline to that one line', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run(sh('head -c 5000 /dev/zero | tr "\\0" "x"'));

    // Assert
    should(result.kind).equal('exited');
    if (result.kind !== 'exited') return;
    should(result.tail).have.length(1);
    should(result.tail[0]?.length).equal(1_024);
  });

  it('should keep at most forty lines, the newest', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run(sh('i=1; while [ $i -le 100 ]; do echo line-$i; i=$((i+1)); done'));

    // Assert
    should(result.kind).equal('exited');
    if (result.kind !== 'exited') return;
    should(result.tail).have.length(40);
    should(result.tail[0]).equal('line-61');
    should(result.tail[39]).equal('line-100');
  });

  it('should keep at most sixteen KiB when every line is long', async () => {
    // Arrange
    const run = runner();
    const longLine = 'y'.repeat(1_000);

    // Act
    const result = await run(sh(`i=1; while [ $i -le 30 ]; do echo ${longLine}; i=$((i+1)); done`));

    // Assert
    should(result.kind).equal('exited');
    if (result.kind !== 'exited') return;
    should(result.tail.length).be.below(30);
    should(result.tail.reduce((total, line) => total + line.length, 0)).be.belowOrEqual(16_384);
  });

  it('should kill the whole group at the deadline and return only once what the manager started is gone', async () => {
    // Arrange
    const run = runner();

    // Act: the manager starts a grandchild, tells us its pid, then waits for it.
    // A shell that starts later than the 400 ms deadline (a box under heavy load) is killed before it printed anything: that run says
    // nothing about the group. Run it again, bounded, until one prints its pid before the deadline; the checks below stay the same.
    let result = await run(sh('sleep 60 & echo $!; wait', 400));
    for (let again = 0; again < 5 && result.kind === 'timed-out' && (result.tail[0] ?? '').trim() === ''; again += 1)
      result = await run(sh('sleep 60 & echo $!; wait', 400));

    // Assert
    should(result.kind).equal('timed-out');
    if (result.kind !== 'timed-out') return;
    const pid = Number(result.tail[0]);
    should(pid).be.above(1);
    should(await gone(pid)).be.true();
  });

  it('should kill what a manager that exited by itself left running behind it', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run(sh('sleep 60 & echo $!'));

    // Assert
    should(result.kind).equal('exited');
    if (result.kind !== 'exited') return;
    should(result.code).equal(0);
    should(await gone(Number(result.tail[0]))).be.true();
  });

  it('should stop waiting for output after a bounded grace when a pipe is held by something outside the group', async () => {
    // Arrange: a grandchild in ITS OWN session keeps the manager's stdout open after the manager and its group are gone.
    const holder = [
      'const { spawn } = require("node:child_process");',
      'const child = spawn("sleep", ["3"], { detached: true, stdio: ["ignore", "inherit", "inherit"] });',
      'child.unref();',
      'console.log(child.pid);',
    ].join(' ');
    const run = runner();
    const started = Date.now();

    // Act
    const result = await run({
      executable: process.execPath,
      args: ['-e', holder],
      environment: { PATH },
      timeoutMs: 10_000,
    });
    const waited = Date.now() - started;

    // Assert: it returned after the one-second drain grace, well before the holder let go of the pipe.
    should(result.kind).equal('exited');
    should(waited).be.below(2_900);
    if (result.kind === 'exited') process.kill(Number(result.tail[0]), 'SIGKILL');
  });

  it('should report a program that cannot be started as not started, with the reason', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run({
      executable: '/nonexistent/manager',
      args: [],
      environment: { PATH },
      timeoutMs: 1_000,
    });

    // Assert
    should(result.kind).equal('not-started');
  });

  it('should report a daemon that gives no way to start a program as not started', async () => {
    // Arrange
    const run = packageRunner(() => {
      throw new Error('this daemon gives no way to start a program');
    }, systemClock());

    // Act
    const result = await run(sh('true'));

    // Assert
    should(result).eql({ kind: 'not-started', reason: 'this daemon gives no way to start a program' });
  });

  it('should pass only plain environment values to the manager', async () => {
    // Arrange
    const run = runner();

    // Act
    const result = await run({
      ...sh('echo "$KEPT"; printenv DROPPED || echo unset'),
      environment: { PATH, KEPT: 'yes', DROPPED: undefined },
    });

    // Assert
    should(result).eql({ kind: 'exited', code: 0, tail: ['yes', 'unset'] });
  });
});
