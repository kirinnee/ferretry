/**
 * THE POOL of the changed-plugin scope. Reading the import graph of the real workspace parses ~13 000 files and then analyses
 * ~1 000 tests, one after another, and that is almost all of its time. What is found in a file is a function of its bytes
 * alone, so the files are dealt over a few workers and each answer comes back with the hash of the bytes it was made from; the
 * caller uses an answer only for a file whose bytes still hash to it. Nothing here changes an answer: a worker that cannot
 * start, a file a worker could not parse, a pool that fails half way: the caller computes those itself, serially, and says
 * the same thing it always said.
 */
import { availableParallelism } from 'node:os';
import { rememberRecord, type ModuleRecord } from '../gen/lib/imports.ts';
import type { Answer, Job } from './scope-pool-worker.ts';

/** Below this many files the workers cost more than they save (a fixture workspace of a test). */
const MIN_FILES = 400;
const MAX_WORKERS = 8;

/** A worker that has not answered by then is given up on: the caller computes its files itself (a hang would be a job timeout). */
const DEADLINE_MS = 120_000;

/** The deadline: `FY_SCOPE_POOL_DEADLINE_MS` (a test makes it tiny), else two minutes. */
export function deadlineMs(env: Record<string, string | undefined> = process.env): number {
  const asked = env.FY_SCOPE_POOL_DEADLINE_MS;
  return asked !== undefined && /^\d+$/.test(asked) ? Number(asked) : DEADLINE_MS;
}

/** How many workers to use: `FY_SCOPE_WORKERS` (0 = none), else the machine's cores less one, at most 8. */
export function workerCount(files: number, env: Record<string, string | undefined> = process.env): number {
  if (files < MIN_FILES) return 0;
  const asked = env.FY_SCOPE_WORKERS;
  if (asked !== undefined && /^\d+$/.test(asked)) return Math.min(Number(asked), MAX_WORKERS);
  return Math.max(0, Math.min(MAX_WORKERS, availableParallelism() - 1));
}

/** Runs `kind` over `files` on workers; resolves with every answer that came back (none when no pool is worth it). */
async function run(kind: Job['kind'], files: readonly string[], count: number): Promise<Answer> {
  if (count < 2) return [];
  // Dealt round-robin: neighbouring files are alike in size, so every worker gets about the same work.
  const chunks = Array.from({ length: count }, (_, index) =>
    files.filter((_file, position) => position % count === index),
  );
  const answers = await Promise.all(
    chunks.map(
      files =>
        new Promise<Answer>(resolve => {
          try {
            const worker = new Worker(new URL('./scope-pool-worker.ts', import.meta.url).href);
            const timer = setTimeout(() => done([]), deadlineMs());
            const done = (answer: Answer): void => {
              clearTimeout(timer);
              worker.terminate();
              resolve(answer);
            };
            worker.onmessage = (event: MessageEvent<Answer>): void => done(event.data);
            worker.onerror = (): void => done([]);
            worker.addEventListener('close', () => done([]));
            worker.postMessage({ kind, files } satisfies Job);
          } catch {
            resolve([]);
          }
        }),
    ),
  );
  return answers.flat();
}

/** Parses `files` on workers and remembers each module record (imports.ts), under the hash of the bytes it was made from. */
export async function warmRecords(files: readonly string[]): Promise<void> {
  for (const [file, hash, record] of await run('records', files, workerCount(files.length)))
    rememberRecord(file, hash, record as ModuleRecord);
}

/** What each test file of `files` that the text gate does not clear may read, with the hash of the bytes it was found in. */
export async function warmReads(
  files: readonly string[],
): Promise<Map<string, { readonly hash: string; readonly reasons: string[] }>> {
  const found = new Map<string, { readonly hash: string; readonly reasons: string[] }>();
  for (const [file, hash, reasons] of await run('reads', files, workerCount(files.length)))
    found.set(file, { hash, reasons: reasons as string[] });
  return found;
}
