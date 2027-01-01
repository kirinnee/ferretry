import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerPasskey } from '../support/owner-passkey.ts';
import { FERRET, realCommandWorker, runs } from '../support/real-command-worker.ts';
import { pause, until } from '../support/real-worker.ts';

/**
 * COMMANDS ON A WORKER, WITH NOTHING REPLACED BUT THE NETWORK'S ADDRESS: the worker's own program as a process, the real rendezvous, the real
 * session and key exchange, real processes that write their numbers down, and a passkey whose signature the worker checks itself.
 */
type Worker = Awaited<ReturnType<typeof realCommandWorker>>;
let open: Worker | undefined;
const real = async (...given: Parameters<typeof realCommandWorker>): Promise<Worker> => {
  open = await realCommandWorker(...given);
  return open;
};
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

/** A shell that writes the numbers of itself and of a child it leaves in the background, then waits. */
const pidOf = (worker: Worker, name: string): number => Number(readFileSync(join(worker.home, name), 'utf8'));
const written = async (worker: Worker, ...names: string[]): Promise<number[]> => {
  await until(`${names} written`, () =>
    names.every(name => existsSync(join(worker.home, name)) && pidOf(worker, name) > 0),
  );
  return names.map(name => pidOf(worker, name));
};
const LONG = ['sh', '-c', 'echo $$ > one; setsid sleep 300 & echo $! > two; sleep 300'];
const gone = async (pids: readonly number[], ms = 12_000) =>
  await until(`${pids} gone`, () => pids.every(pid => !runs(pid)), ms);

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

  test.each([
    [
      'changed',
      (bytes: Uint8Array) => [Uint8Array.from(bytes, (byte, at) => (at === bytes.length - 1 ? byte ^ 1 : byte))],
    ],
    ['sent twice', (bytes: Uint8Array) => [bytes, bytes]],
  ])(
    'bytes %s on the way end the link, what ran ends, and nothing is run a second time',
    async (name, change) => {
      const worker = await real();
      await worker.allow();
      worker.run(LONG);
      const pids = await written(worker, 'one', 'two');
      worker.relay.toWorker = change;
      const run = worker.run(['sh', '-c', 'echo x >> count']);
      expect((await run.ended).kind).toBe('lost');
      worker.relay.toWorker = undefined;
      await gone(pids);
      await worker.linked();
      await pause(300);
      // Changed: it never ran. Sent twice: the first was good and may have run, once.
      const count = existsSync(join(worker.home, 'count')) ? readFileSync(join(worker.home, 'count'), 'utf8') : '';
      expect(count.length).toBeLessThanOrEqual(name === 'changed' ? 0 : 2);
    },
    90_000,
  );

  test('the link lost in the middle: what ran ends, the yes stays, and the same run is never run again', async () => {
    const worker = await real();
    await worker.allow();
    const run = worker.run(
      ['sh', '-c', 'echo x >> count; echo $$ > one; echo go; setsid sleep 300 & echo $! > two; sleep 300'],
      {
        id: 'theonlyrun000001',
      },
    );
    const pids = await written(worker, 'one', 'two');
    await until('its output', () => run.heard.out === 'go\n');
    for (const socket of [...worker.relay.sockets]) socket.close();
    expect(await run.ended).toMatchObject({ kind: 'lost', started: true });
    await gone(pids);
    await until('the next link', () => worker.commands.workers().length === 1);
    const again = worker.run(['sh', '-c', 'echo x >> count'], { id: 'theonlyrun000001' });
    expect(await again.ended).toMatchObject({ kind: 'refused' });
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'ended', code: 0 });
    expect(readFileSync(join(worker.home, 'count'), 'utf8')).toBe('x\n');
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

  test('a yes that ended while the computer was away ends there at the next link', async () => {
    const worker = await real();
    await worker.allow();
    worker.grants.clear();
    for (const socket of [...worker.relay.sockets]) socket.close();
    await until('it went', () => worker.commands.workers().length === 0);
    await worker.linked();
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'refused' });
  }, 90_000);

  test('the worker killed hard: its keeper ends what ran, and a new start knows no yes any more', async () => {
    const worker = await real();
    await worker.allow();
    worker.run(LONG);
    const pids = await written(worker, 'one', 'two');
    worker.child().kill('SIGKILL');
    await gone(pids);
    await until('it went', () => worker.commands.workers().length === 0);
    await worker.restart();
    expect(await worker.run(['true']).ended).toMatchObject({ kind: 'refused' });
  }, 90_000);

  test('the computer taken away in the app: what ran ends and the worker stops for good', async () => {
    const worker = await real();
    await worker.allow();
    worker.run(LONG);
    const pids = await written(worker, 'one', 'two');
    await worker.machine.revoke(worker.worker);
    await gone(pids);
    await until('the program ended', () => worker.child().exitCode !== null);
    expect(worker.output()).toContain('removed in the app');
    expect(worker.commands.workers()).toEqual([]);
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
