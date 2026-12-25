import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopSteps } from './support/board-steps.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * THE LOOPS WORDS OF THE BOARD INSTRUCTION, with the real CLI and a real daemon (the other half of `board-steps-real-daemon.test.ts`, split so each
 * file stays far under the 30 s a test file may take): `round start`, `round show` and `watch start` parse and reach a check with Loops on; with
 * Loops off they say it is off, which is why the text names no `round` or `watch` command.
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

  it('Loops off: the Loops commands say it is off', async () => {
    const daemon = await bootRealDaemon(
      [{ id: 'fx-lead', mode: 'auto' }],
      {},
      { workOn: 'work: on\nplugins:\n  loops: off\n' },
    );
    try {
      console.log((await loopSteps(daemon, false, scratch)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });
});
