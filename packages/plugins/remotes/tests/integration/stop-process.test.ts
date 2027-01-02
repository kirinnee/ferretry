import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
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
afterEach(async () => {
  // A program the row could not end is ended hard, so the clean-up does not wait for it.
  if (it?.child().exitCode === null) it.child().kill('SIGKILL');
  await it?.stop();
  it = undefined;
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
const running = async (worker: Worker): Promise<number> => {
  await worker.allow();
  worker.run(['sh', '-c', 'echo $$ > pid; exec sleep 900']);
  const file = join(worker.home, 'pid');
  await until('the command runs', () => existsSync(file) && readFileSync(file, 'utf8').trim() !== '');
  return Number(readFileSync(file, 'utf8'));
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

  test('while it still looks for the relay: it does not link any more', async () => {
    it = await realCommandWorker({ unlinked: true, env: { FYW_TEST_RELAY_HANGS: 'yes' } });
    const worker = it;
    await until('it looks for the relay', () => worker.output().includes('asked where the relay is'));
    it.child().kill('SIGTERM');
    await until('its last word', stopped(it));
    expect(await ends(it)).toBe(0);
  }, 90_000);
});
