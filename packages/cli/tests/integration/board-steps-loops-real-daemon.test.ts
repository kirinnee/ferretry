import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopSteps } from './support/board-steps.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * THE LOOPS WORDS OF THE BOARD INSTRUCTION, with Loops on, with the real CLI and a real daemon (a part of `board-steps-real-daemon.test.ts`,
 * split so each file stays far under the 30 s a test file may take): `round start`, `round show` and `watch start` parse and reach a check.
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

describe('the Loops words of the Board instruction, with the real CLI and a real daemon', () => {
  it('Loops on: the words parse and reach their check', async () => {
    const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
    try {
      console.log((await loopSteps(daemon, true, scratch)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });
});
