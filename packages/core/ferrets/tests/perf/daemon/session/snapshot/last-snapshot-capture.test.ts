import { describe, expect, test } from 'bun:test';
import { type Duration, milliseconds } from '@ferretry/std';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import type { Runner, RunnerHandle, RunnerLook } from '../../../../../contract/index.ts';
import { ferretId } from '../../../../../contract/testing/index.ts';
import { LastSnapshotCapture } from '../../../../../daemon/lib/session/snapshot/index.ts';

/** F-0326, the SPEED half: a look that hangs is given up inside 1 s. What is (not) written is unit's. */
const sleep = async (delay: Duration, signal?: AbortSignal): Promise<void> =>
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, delay);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    });
  });

const BUDGET_MS = 1_000;

describe('F-0326 the last screen a stop keeps (last-snapshot.txt)', () => {
  test('F-0326 a look that hangs is given up after the bound: the capture settles in under 1 s', async () => {
    const durations: number[] = [];
    for (let call = 0; call < P99_CALLS; call += 1) {
      // A fresh capture and a fresh hanging look for every call, built outside the clock.
      const capture = new LastSnapshotCapture({
        store: () => ({ write: async () => {} }),
        redaction: { read: async fn => await fn({ text: s => s, cells: grid => grid, lines: lines => lines }) },
        sleep,
        log: { warn: () => {} },
        bound: milliseconds(20),
      });
      const hanging = new Promise<RunnerLook>(() => {});
      const started = performance.now();
      await capture.capture(
        ferretId('mw7bp88g-50e00159'),
        { look: async () => await hanging } as unknown as Runner,
        '%7' as RunnerHandle,
      );
      durations.push(performance.now() - started);
    }
    console.info(describeCalls(durations, BUDGET_MS));
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });
});
