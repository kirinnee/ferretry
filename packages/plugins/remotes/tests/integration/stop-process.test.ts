import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { realCommandWorker, runs } from '../support/real-command-worker.ts';
import { until } from '../support/real-worker.ts';

/**
 * THE REAL `fyw run`, AS A PROCESS, and WHEN IT ENDS. Whoever stops it expects that what ferrets run there stops, and that the program goes,
 * whatever the line does: a service that is started again waits for it.
 */

/** What runs there has five seconds before it is killed, and the program goes a moment later. The rest is a full computer. */
const ENDS_MS = 15_000;

type Worker = Awaited<ReturnType<typeof realCommandWorker>>;
let it: Worker | undefined;
/** The command the row started. Red, a row must not leave it on the computer. */
let started: number | undefined;
afterEach(async () => {
  // A program the row could not end is ended hard, so the clean-up does not wait for it.
  if (it?.child().exitCode === null) it.child().kill('SIGKILL');
  await it?.stop();
  it = undefined;
  if (started !== undefined && runs(started)) process.kill(started, 'SIGKILL');
  started = undefined;
});

const ends = async ({ child }: Worker, within = ENDS_MS): Promise<number | null | 'still there'> => {
  const program = child();
  if (program.exitCode !== null) return program.exitCode;
  let late: ReturnType<typeof setTimeout> | undefined;
  const end = await Promise.race([
    new Promise<number | null>(done => program.once('exit', code => done(code))),
    new Promise<'still there'>(done => {
      late = setTimeout(() => done('still there'), within);
    }),
  ]);
  clearTimeout(late);
  return end;
};
const DEAF = 'trap "" TERM; echo $$ > pid; while :; do sleep 1; done';
const running = async (worker: Worker, script = 'echo $$ > pid; exec sleep 900'): Promise<number> => {
  await worker.allow();
  worker.run(['sh', '-c', script]);
  const file = join(worker.home, 'pid');
  await until('the command runs', () => existsSync(file) && readFileSync(file, 'utf8').trim() !== '');
  started = Number(readFileSync(file, 'utf8'));
  return started;
};
/** The one process of this very worker that was started as its keeper. */
const keeperOf = ({ child }: Worker): number => {
  const found = readdirSync('/proc').filter(name => {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      return parent === child().pid && readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').includes('__keep');
    } catch {
      return false;
    }
  });
  if (found.length !== 1) throw new Error(`${found.length} keepers of ${child().pid}`);
  return Number(found[0]);
};
const SIGTERM_BIT = 1n << 14n;
/** A program that is still loading hears no signal yet, and the keeper begins with the worker. One that never listens is left to the row. */
const isUp = async (pid: number): Promise<void> => {
  for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(20)) {
    const caught = /^SigCgt:\s*(\w+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? '0';
    if ((BigInt(`0x${caught}`) & SIGTERM_BIT) !== 0n) return;
  }
};
const stopped = (worker: Worker) => () => worker.output().includes('This worker was stopped.');

describe('fyw that is told to stop', () => {
  test('over a line that is dead: the command ends, and the program too', async () => {
    it = await realCommandWorker();
    const pid = await running(it);
    it.line.dead = true;
    it.child().kill('SIGTERM');
    await until('the command is gone', () => !runs(pid));
    await until('its last word', stopped(it));
    expect(await ends(it)).toBe(0);
  }, 90_000);

  test('told twice: it goes at once, and the keeper ends what still ran', async () => {
    it = await realCommandWorker();
    const pid = await running(it);
    it.line.dead = true;
    it.child().kill('SIGTERM');
    await until('its last word', stopped(it));
    it.child().kill('SIGTERM');
    expect(await ends(it, 4_000)).toBe(0);
    await until('the command is gone', () => !runs(pid));
  }, 90_000);

  test('told together with its keeper, as a service manager does, and then ended hard: the keeper still ends what does not listen', async () => {
    it = await realCommandWorker();
    const pid = await running(it, DEAF);
    const keeper = keeperOf(it);
    await isUp(keeper);
    process.kill(keeper, 'SIGTERM');
    it.child().kill('SIGTERM');
    it.child().kill('SIGKILL');
    await until('the command is gone', () => !runs(pid), 12_000);
    await until('the keeper is gone', () => !runs(keeper), 5_000);
  }, 90_000);

  test('while it still looks for the relay: it does not link any more', async () => {
    it = await realCommandWorker({ unlinked: true, env: { FYW_TEST_RELAY_HANGS: 'yes' } });
    const worker = it;
    await until('it looks for the relay', () => worker.output().includes('asked where the relay is'));
    it.child().kill('SIGTERM');
    await until('its last word', stopped(it));
    expect(await ends(it)).toBe(0);
  }, 90_000);
});
