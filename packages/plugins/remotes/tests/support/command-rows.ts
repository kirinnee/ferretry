import { afterEach } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { realCommandWorker, runs } from './real-command-worker.ts';
import { until } from './real-worker.ts';

export type Worker = Awaited<ReturnType<typeof realCommandWorker>>;

/** A worker for each row of a file, stopped after it. */
export const workerPerRow = (): ((...given: Parameters<typeof realCommandWorker>) => Promise<Worker>) => {
  let open: Worker | undefined;
  afterEach(async () => {
    await open?.stop();
    open = undefined;
  });
  return async (...given) => {
    open = await realCommandWorker(...given);
    return open;
  };
};

/** A shell that writes the numbers of itself and of a child it leaves in the background, then waits. */
export const LONG = ['sh', '-c', 'echo $$ > one; setsid sleep 300 & echo $! > two; sleep 300'];

const pidOf = (worker: Worker, name: string): number => Number(readFileSync(join(worker.home, name), 'utf8'));
export const written = async (worker: Worker, ...names: string[]): Promise<number[]> => {
  await until(`${names} written`, () =>
    names.every(name => existsSync(join(worker.home, name)) && pidOf(worker, name) > 0),
  );
  return names.map(name => pidOf(worker, name));
};
export const gone = async (pids: readonly number[], ms = 12_000) =>
  await until(`${pids} gone`, () => pids.every(pid => !runs(pid)), ms);
