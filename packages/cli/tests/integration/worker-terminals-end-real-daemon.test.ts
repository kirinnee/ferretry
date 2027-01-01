import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runs, WORKER, workerComputer, type WorkerComputer } from './support/worker-computer.ts';
import { workerTerminals } from './support/worker-terminals.ts';

/**
 * HOW A LIVE TERMINAL ON A WORKER COMPUTER ENDS, WHOLE: by the owner, closed here, and with the worker killed. In a file of its own beside
 * `worker-terminals-real-daemon.test.ts`, for each file has its own seconds.
 */
setDefaultTimeout(120_000);

let it: WorkerComputer;
let on: ReturnType<typeof workerTerminals>;

beforeAll(async () => {
  it = await workerComputer();
  on = workerTerminals(it);
});
afterAll(async () => {
  await on?.dispose();
});

describe('the end of a live terminal on a worker computer', () => {
  test('End takes the shell and what it started in the background; the pane says so and holds no shell', async () => {
    await on.yes();
    await on.open('build');
    await on.shows('build', /runs there\./u);
    // The job writes its own number: in a shell with a person at it `setsid` leaves one process for another, and `$!` names the one that is gone.
    await on.type('build', `echo $$ > shell; setsid sh -c 'echo $$ > job; exec sleep 300' &`);
    const [shell, job] = [await it.pidIn('shell'), await it.pidIn('job')];
    expect([runs(shell), runs(job)]).toEqual([true, true]);
    await on.end();
    await it.until('both are gone', () => !runs(shell) && !runs(job), 10_000);
    await on.shows('build', /The owner ended it\. The terminal on office-box was ended\./u);
    // What is typed now goes nowhere; a key closes the pane, once the second is over in which late typing is no such key.
    await it.until(
      'the pane is gone',
      async () => {
        await on.type('build', 'echo still-here > after');
        return !(await on.fy('terminal', 'list')).out.includes('build');
      },
      20_000,
    );
    for (const place of [it.root, it.daemon.home]) expect(existsSync(join(place, 'after'))).toBe(false);
  });

  test('closed here, it ends there; the list holds the terminal and not one typed word', async () => {
    await on.yes();
    await on.open('second');
    await on.shows('second', /runs there\./u);
    await on.type('second', 'echo $$ > second-shell; echo typed-and-not-kept');
    const shell = await it.pidIn('second-shell');
    await on.fy('terminal', 'close', 'second');
    await it.until('it is gone', () => !runs(shell), 10_000);
    const list = JSON.stringify(await it.person('GET', `/v1/worker-access/workers/${WORKER}/commands`));
    expect(list).toContain('"terminal":"second"');
    expect(list).not.toContain('typed-and-not-kept');
  });

  test('the worker is killed hard: its shell ends, and the pane here says that the link is lost', async () => {
    await on.open('third');
    await on.shows('third', /runs there\./u);
    await on.type('third', 'echo $$ > third-shell');
    const shell = await it.pidIn('third-shell');
    it.worker.kill('SIGKILL');
    await it.until('it is gone', () => !runs(shell), 15_000);
    await on.shows('third', /The link to office-box was lost/u);
  });
});
