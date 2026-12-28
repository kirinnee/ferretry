import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loopSteps } from './support/board-steps.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * THE LOOPS WORDS OF THE BOARD INSTRUCTION, with Loops on, with the real CLI and a real daemon (a part of `board-steps-real-daemon.test.ts`,
 * split so each file stays far under the 30 s a test file may take): `round start`, `round show` and `watch start` parse and reach a check,
 * and a tiny task with a loop is told to start its rounds.
 * The same words with Loops off are in `board-steps-loops-off-real-daemon.test.ts`.
 */

setDefaultTimeout(180_000);

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-board-loops-'));
});
afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

/** Rounds can run only where somebody else can review: two runtimes, none of them ever launched here. */
const TWO_RUNTIMES = {
  'config/logins/test.yaml': 'harness: claude-code\nstore: ferretry\n',
  'config/profiles/plain.yaml': 'contents: []\n',
  'config/runtimes/build.yaml': 'login: test\nprofile: plain\n',
  'config/runtimes/check.yaml': 'login: test\nprofile: plain\n',
};

describe('the Loops words of the Board instruction, with the real CLI and a real daemon', () => {
  it('Loops on: the words parse and reach their check', async () => {
    const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], TWO_RUNTIMES, {
      workOn: 'work: on\nplugins:\n  rounds: on\n',
    });
    try {
      // The ferret's folder is the one beside the daemon's home: rounds need a repository there.
      const folder = dirname(daemon.home);
      for (const args of [
        ['init', '-q'],
        [
          '-c',
          'user.name=pebble',
          '-c',
          'user.email=pebble@example.test',
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          'start',
        ],
      ])
        expect(Bun.spawnSync(['git', '-C', folder, ...args]).exitCode).toBe(0);
      console.log((await loopSteps(daemon, true, scratch)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });
});
