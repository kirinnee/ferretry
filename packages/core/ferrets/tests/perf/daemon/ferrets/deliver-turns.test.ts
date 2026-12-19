import { describe, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import type { RunnerHandle, RunnerLook } from '../../../../contract/index.ts';
import { started, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

const BUDGET_MS = 1_000;

/** ruling #45 (a), the SPEED half: a send to a working ferret is answered in under 1 s. The answer is unit's. */
describe('ruling #45 (a): one look before deliver, so a send to a working ferret is answered busy at once', () => {
  const WORKING: RunnerLook = { frame: 'working', working: true, atPrompt: false, permission: false };
  /** The delivery's own readiness wait, standing in for its ~27 s: it never answers within the test's window. */
  const waitsOutItsReadiness = (w: World): void => {
    w.runner.deliver = async () => await new Promise<never>(() => undefined);
  };
  const within = async <T>(ms: number, work: Promise<T>): Promise<T | 'timed out'> =>
    await Promise.race([work, new Promise<'timed out'>(resolve => setTimeout(() => resolve('timed out'), ms))]);

  /** A fresh daemon and a working ferret for every call (a world is ~60 ms, so 11 calls, a p90), built outside the clock; only the send is timed. */
  const sendsOnce = async (screen: RunnerLook, text: string) => {
    const w = await world();
    const id = await started(w);
    const handle = w.registry.get(id as never)?.handle as RunnerHandle;
    w.runner.screens.set(handle, screen);
    waitsOutItsReadiness(w);
    const seam = await w.service.harness(id as never);
    const began = performance.now();
    const answer = await within(BUDGET_MS, seam!.deliver({ text }));
    return { answer, took: performance.now() - began };
  };

  test('ruling #45 send to a working ferret answers in under 1 s: busy, nothing typed, the readiness wait never entered', async () => {
    const durations: number[] = [];
    let last: Awaited<ReturnType<typeof sendsOnce>>['answer'] | undefined;
    for (let call = 0; call < P90_CALLS; call += 1) {
      const sent = await sendsOnce(WORKING, 'FIXTURE report to a busy lead');
      durations.push(sent.took);
      last = sent.answer;
    }
    expect(last).toEqual(err({ refused: 'not_ready', why: 'busy' }));
    console.info(describeCalls(durations, BUDGET_MS));
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });

  test('m2 a pane parked on a permission prompt answers not_ready dialog in under 1 s: nothing typed, the readiness wait never entered', async () => {
    const durations: number[] = [];
    let last: Awaited<ReturnType<typeof sendsOnce>>['answer'] | undefined;
    for (let call = 0; call < P90_CALLS; call += 1) {
      const sent = await sendsOnce({ ...WORKING, permission: true }, 'FIXTURE words to a parked ferret');
      durations.push(sent.took);
      last = sent.answer;
    }
    expect(last).toEqual(err({ refused: 'not_ready', why: 'dialog' }));
    console.info(describeCalls(durations, BUDGET_MS));
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });
});
