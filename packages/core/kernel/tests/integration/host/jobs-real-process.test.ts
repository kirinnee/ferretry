/**
 * Real processes and threads of the kernel parity ledger (moved out of the unit tier, `unit/parity/jobs.test.ts`):
 * J-0172 a child that ignores SIGTERM is ended by SIGKILL at its spawn deadline, and J-0161 / J-0169 the worker thread the
 * kernel starts is not ended or failed by the kernel while it is idle or slow. A child finishing inside its deadline and
 * not marked timed out is `spawn-bytes.test.ts`'s; the real clock's timers are `clock.test.ts`'s.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { milliseconds } from '@ferretry/std';
import { bunSpawn, bunWorkers } from '../../../host/adapters/process.ts';

describe('the spawn deadline', () => {
  test('J-0172 a child still running at its deadline is killed with SIGKILL and the answer says it timed out', async () => {
    const spawn = bunSpawn({ PATH: process.env.PATH ?? '' });
    // The child ignores SIGTERM and says who it is, so only SIGKILL can have ended it.
    const answer = await spawn.runBytes(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM', () => {}); process.stdout.write(String(process.pid)); setInterval(() => {}, 1_000);",
      ],
      // Long enough for a fresh `bun -e` to start and write its pid on a loaded runner; the speed bound is the perf tier's.
      { timeout: milliseconds(2_000) },
    );
    expect(answer.timedOut).toBe(true);
    expect(answer.exitCode).toBe(-1);
    const pid = Number(new TextDecoder().decode(answer.stdout));
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let wait = 0; wait < 40 && alive(); wait += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const survived = alive();
    if (survived) process.kill(pid, 'SIGKILL');
    expect(survived).toBe(false);
  });
});

describe('the worker thread the kernel starts', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  /** A real worker that answers `{ id }` after `delay` ms, started the way a plugin's worker is. */
  async function start() {
    const dir = await mkdtemp(`${tmpdir()}/fy-worker-`);
    dirs.push(dir);
    const file = `${dir}/late.worker.ts`;
    await writeFile(
      file,
      'self.onmessage = e => { setTimeout(() => postMessage({ id: e.data.id }), e.data.delay); };\n',
    );
    const handle = bunWorkers().start(pathToFileURL(file), { name: 'late' });
    const answers: number[] = [];
    const exits: number[] = [];
    handle.onMessage(message => void answers.push((message as { id: number }).id));
    handle.onExit(exit => void exits.push(exit.code));
    const until = async (done: () => boolean): Promise<void> => {
      for (let wait = 0; wait < 100 && !done(); wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
    };
    return { handle, answers, exits, until };
  }

  test('J-0161 an idle worker is not ended by the kernel: it stays up and answers later, and only terminate ends it', async () => {
    const worker = await start();
    worker.handle.post({ id: 1, delay: 0 });
    await worker.until(() => worker.answers.length === 1);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(worker.exits).toEqual([]);
    worker.handle.post({ id: 2, delay: 0 });
    await worker.until(() => worker.answers.length === 2);
    expect(worker.answers).toEqual([1, 2]);
    await worker.handle.terminate();
    await worker.until(() => worker.exits.length > 0);
    expect(worker.exits).toHaveLength(1);
  });

  test('J-0169 a slow request is not failed by the kernel: no per-request deadline, the answer arrives whenever the plugin sends it', async () => {
    const worker = await start();
    worker.handle.post({ id: 7, delay: 300 });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(worker.answers).toEqual([]);
    expect(worker.exits).toEqual([]);
    await worker.until(() => worker.answers.length === 1);
    expect(worker.answers).toEqual([7]);
    expect(worker.exits).toEqual([]);
    await worker.handle.terminate();
  });
});
