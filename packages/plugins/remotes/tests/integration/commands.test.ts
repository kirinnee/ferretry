import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LONG, gone, workerPerRow, written } from '../support/command-rows.ts';
import { ownerPasskey } from '../support/owner-passkey.ts';
import { FERRET, runs } from '../support/real-command-worker.ts';

/**
 * COMMANDS ON A WORKER, WITH NOTHING REPLACED BUT THE NETWORK'S ADDRESS: the worker's own program as a process, the real rendezvous, the real
 * session and key exchange, real processes that write their numbers down, and a passkey whose signature the worker checks itself.
 */
const real = workerPerRow();

describe('a command on a worker', () => {
  test('runs only after the owner’s own yes, as it was written, and tells both streams and its end', async () => {
    const worker = await real({ env: { FY_SOMETHING: 'x', PLAIN_ONE: 'y' } });
    expect(await worker.run(['touch', 'never']).ended).toMatchObject({ kind: 'refused' });
    const stranger = await ownerPasskey();
    expect(await worker.allow(FERRET, 60, stranger)).toMatchObject({ kind: 'denied' });
    expect(await worker.run(['touch', 'never']).ended).toMatchObject({ kind: 'refused' });
    expect(existsSync(join(worker.home, 'never'))).toBe(false);

    expect(await worker.allow()).toMatchObject({ kind: 'ok' });
    const said = worker.run(['sh', '-c', 'echo "$1"; echo oh >&2; exit 3', 'sh', 'a; touch never $(touch never)']);
    expect(await said.ended).toMatchObject({ kind: 'ended', code: 3, dropped: 0 });
    expect(said.heard).toEqual({ out: 'a; touch never $(touch never)\n', err: 'oh\n' });
    expect(existsSync(join(worker.home, 'never'))).toBe(false);

    const environment = worker.run(['env']);
    await environment.ended;
    expect(environment.heard.out).toContain('PLAIN_ONE=y');
    expect(environment.heard.out).not.toMatch(/^FY_|^FYW_HOME|^FYW_NAME/mu);
    expect(await worker.run(['no-such-program-here']).ended).toMatchObject({ kind: 'refused' });
    expect(await worker.run(['true'], { ferret: 'mother01-0000000c' }).ended).toMatchObject({ kind: 'refused' });
  }, 90_000);

  test('the rendezvous sees none of it: no command, no output, no name, no word of the computer', async () => {
    const worker = await real();
    await worker.allow();
    const marker = 'MARKERxyz0123456789abcdef';
    const run = worker.run(['sh', '-c', `echo ${marker}out; echo ${marker}err >&2`]);
    await run.ended;
    expect(run.heard.out).toContain(marker);
    const seen = Buffer.concat(worker.relay.bytes).toString('latin1');
    expect(seen.length).toBeGreaterThan(1_000);
    for (const word of [
      marker,
      Buffer.from(marker).toString('base64').slice(0, 30),
      'office-box',
      FERRET,
      '"run"',
      'Look why',
    ])
      expect(seen).not.toContain(word);
  }, 90_000);

  test('a stop ends one command with everything it started, also what left its group', async () => {
    const worker = await real();
    await worker.allow();
    const run = worker.run(LONG);
    const pids = await written(worker, 'one', 'two');
    run.stop();
    expect(await run.ended).toMatchObject({ kind: 'ended', code: null });
    await gone(pids);
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'ended', code: 0 });
  }, 90_000);

  test('what a command leaves running is said, lives for the next command, and ends with the yes', async () => {
    const worker = await real();
    await worker.allow();
    const run = worker.run(['sh', '-c', 'sleep 300 > /dev/null 2>&1 & echo $! > one']);
    expect(await run.ended).toMatchObject({ kind: 'ended', code: 0, left: 'ours' });
    const pids = await written(worker, 'one');
    await worker.run(['true']).ended;
    expect(pids.every(runs)).toBe(true);
    worker.grants.clear();
    worker.commands.over(worker.worker, FERRET);
    await gone(pids);
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'refused' });
  }, 90_000);

  test('much output comes whole, and past the bound it is counted', async () => {
    const worker = await real();
    await worker.allow();
    const whole = worker.run(['sh', '-c', 'head -c 3000000 /dev/zero | tr "\\0" a']);
    expect(await whole.ended).toMatchObject({ code: 0, dropped: 0 });
    expect(whole.heard.out.length).toBe(3_000_000);
    const more = worker.run(['sh', '-c', 'head -c 5000000 /dev/zero | tr "\\0" a']);
    expect(await more.ended).toMatchObject({ code: 0, dropped: 5_000_000 - 4 * 1_048_576 });
  }, 90_000);
});

describe('the user the commands run as', () => {
  test('is the system’s own word, whatever the USER variable says', () => {
    const file = join(import.meta.dir, '../../agent/commands/user.ts');
    const said = (env: Record<string, string>) =>
      spawnSync(
        process.execPath,
        ['-e', `import { userHere } from ${JSON.stringify(file)}; console.log(userHere());`],
        {
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
        },
      ).stdout.trim();
    const name = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
    expect(name).not.toBe('');
    expect([said({}), said({ USER: 'guest', LOGNAME: 'guest' })]).toEqual([name, name]);
  });
});
