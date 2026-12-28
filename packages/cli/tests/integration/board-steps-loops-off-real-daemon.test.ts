import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopSteps, noWordOfLoops } from './support/board-steps.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * THE LOOPS WORDS OF THE BOARD INSTRUCTION, with Loops switched off (the other half of `board-steps-loops-real-daemon.test.ts`, one daemon each so
 * every file stays far under the 30 s a test file may take): `round start` and `round show` say Loops is off, which is why the text
 * names no `round` command. A watch starts all the same.
 */

setDefaultTimeout(180_000);

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-board-loops-off-'));
});
afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

describe('the Loops words of the Board instruction, Loops off, with the real CLI and a real daemon', () => {
  it('the Loops commands say it is off, and nothing else says a word of it', async () => {
    // No line for it: Loops starts off, so a home that only says `work: on` has no loop.
    const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
    try {
      console.log((await loopSteps(daemon, false, scratch)).join('\n\n'));
      await noWordOfLoops(daemon, scratch);
    } finally {
      await daemon.dispose();
    }
  });
});
