import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gone, LONG, workerPerRow, written } from '../support/command-rows.ts';
import { pause, until } from '../support/real-worker.ts';

/** WHAT A COMMAND COMES TO WHEN THE LINE OR THE WORKER GOES: the same real parts as in commands.test.ts. */
const real = workerPerRow();

describe('a command and the line to its worker', () => {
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
});
