/**
 * CORE-4c-3 (perf tier): the main thread is never held over 60 ms by the Codex rollout reader's masking, on the
 * worst text its caps let through. The stand-in scope holds the thread as the Vault's sync `text` does; see
 * `../support/rollouts-world.ts`. Budget: p99 of the gaps between 1 ms ticks under 60 ms (at most 2 over, none over 600).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { cleanup, F1, header, line, said, SECRET, world } from '../support/rollouts-world.ts';

afterEach(cleanup);

describe('the main thread is never held over 60 ms', () => {
  test('a tail of 512 KiB whose one failure message fills it (cap: TAIL_READ_BYTES 512 KiB, rollouts.ts)', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const message = `${SECRET} ${'x'.repeat(480 * 1024)}`;
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${line('event_msg', { type: 'error', message })}`);
    await w.rollouts.tail(F1, 5); // warm

    const { gaps, ticks } = await gapsOfRepeated(async () => await w.rollouts.tail(F1, 5));

    console.log(`codex tail 480 KiB failure: ${describeGaps(gaps, 60)}, ${ticks} ticks`);
    expect(holdProblems(gaps, 60)).toEqual([]);
  });

  test('a transcript read whose one message is 8 MiB (cap: MAX_ROLLOUT_BYTES 16 MiB, rollouts.ts)', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${said(`${SECRET} ${'y'.repeat(8 * 1024 * 1024)}`)}`);

    const { gaps, ticks } = await gapsOfRepeated(async () => await w.rollouts.transcript.read(F1));

    console.log(`codex transcript 8 MiB message: ${describeGaps(gaps, 60)}, ${ticks} ticks`);
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 60_000);
});
