import { afterEach, expect, test } from 'bun:test';
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import { ghVerbs } from '../../../cli/gh.ts';

/**
 * The speed half of L52 (the correctness half is `tests/integration/cli/gh-head-real.test.ts`): a FIFO named `.git/HEAD` costs
 * nothing. The call is made 101 times against the one FIFO and its p99 is held to the bound; a call that hangs ends the series.
 */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOUND_MS = 100;

test('a .git/HEAD FIFO returns the argv unchanged within 100 ms', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fy-e6-fifo-'));
  roots.push(root);
  mkdirSync(join(root, '.git'));
  const head = join(root, '.git', 'HEAD');
  expect(Bun.spawnSync(['mkfifo', head]).exitCode).toBe(0);
  const bodies: unknown[] = [];
  const context = {
    client: {
      call: async (_route: string, request?: { body?: unknown }) => {
        bodies.push(request?.body);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    },
    io: { out: () => undefined, err: () => undefined, isTty: false },
    env: { PWD: root },
    exists: async (path: string) => existsSync(path),
    readText: async (path: string) => await Bun.file(path).text(),
  };
  const words = ['pr', 'create', '--title', 't'];
  const verbs = ghVerbs(context as never);
  const durations: number[] = [];
  const codes: unknown[] = [];
  for (let call = 0; call < P99_CALLS; call += 1) {
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      verbs.gh({ args: words, words: ['--', ...words], options: {} }),
      new Promise<'hung'>(resolve => {
        timer = setTimeout(() => resolve('hung'), 2_000);
      }),
    ]);
    clearTimeout(timer);
    durations.push(performance.now() - started);
    codes.push(code);
    if (code === 'hung') break; // one hang is the answer; the other calls would each wait 2 s as well
  }
  // Opening the write end lets a reader that DID block finish, so a failing run leaves nothing behind.
  closeSync(openSync(head, constants.O_RDWR));
  console.info(describeCalls(durations, BOUND_MS));
  expect(codes.every(code => code === 0)).toBe(true);
  expect(bodies).toEqual(codes.map(() => ({ argv: words, cwd: root })));
  expect(callProblems(durations, BOUND_MS)).toEqual([]);
});
