import { expect, test } from 'bun:test';
import {
  PERSON_ORIGIN,
  SEND_NOW_CHORDS,
  type Harness,
  type QueueOutcome,
  type Runner,
  type RunnerQueueOptions,
  type SendNowChord,
} from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A harness that names a send-now chord (Claude Code: C-x C-s interrupts the running turn and submits at once) has every
 * message to a BUSY pane typed and sent with that chord, through the runner; one that names none is queued as it always was.
 */
const CHORD: SendNowChord = ['C-x', 'C-s'];

async function running(sendNow: SendNowChord | undefined) {
  const f = additivesFixture({ queueing: { held: new Set() } });
  (f.harness as { sendNow?: SendNowChord }).sendNow = sendNow;
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const seam = (await f.service.harness(f.id))!;
  const asked: { text: string; options: RunnerQueueOptions | undefined }[] = [];
  // The fake runner records no options, so the queue is replaced by one that does.
  const record: NonNullable<Runner['queue']> = async (_handle, text, _ferret, options): Promise<QueueOutcome> => {
    asked.push({ text, options });
    return 'left';
  };
  (f.runner as { queue?: Runner['queue'] }).queue = record;
  return { ...f, seam, asked };
}

test('the only chord a harness may name is C-x C-s: a lone C-s would stash the draft, so no lone key is ever a chord', () => {
  expect(SEND_NOW_CHORDS).toEqual([['C-x', 'C-s']]);
  expect(SEND_NOW_CHORDS.every(chord => chord.length === 2)).toBe(true);
});

test('a message to a busy pane is queued with the harness’s send-now chord, once', async () => {
  const f = await running(CHORD);
  expect(await f.seam.queue('please stop and read this')).toEqual({ ok: true, value: 'left' });
  expect(f.asked).toEqual([{ text: 'please stop and read this', options: { sendNow: CHORD } }]);
});

test('a message asked plain is queued WITHOUT the chord, though the harness names one (one from a ferret that may not cut)', async () => {
  const f = await running(CHORD);
  expect(await f.seam.queue('please look', { plain: true })).toEqual({ ok: true, value: 'left' });
  expect(f.asked).toEqual([{ text: 'please look', options: undefined }]);
});

test('a harness with no chord is queued exactly as before: the runner is given no options', async () => {
  const f = await running(undefined);
  expect(await f.seam.queue('hello')).toEqual({ ok: true, value: 'left' });
  expect(f.asked).toEqual([{ text: 'hello', options: undefined }]);
});

test('the seam says whether its harness sends now, so the send path can plan for it', async () => {
  expect((await running(CHORD)).seam.sendsNow?.()).toBe(true);
  expect((await running(undefined)).seam.sendsNow?.()).toBe(false);
});

test('Harness names the chord as an optional member beside turnStop', () => {
  const harness: Pick<Harness, 'sendNow' | 'turnStop'> = {
    sendNow: CHORD,
    turnStop: { key: 'Escape', safeWhenIdle: true },
  };
  expect(harness.sendNow).toEqual(['C-x', 'C-s']);
});

test('the seam says what the harness’s own queue does now, nothing for a harness without one, and never throws', async () => {
  const f = await running(undefined);
  expect(await f.seam.queueGate?.()).toBeUndefined();
  const harness = f.harness as { queueGate?: Harness['queueGate'] };
  harness.queueGate = async () => 'shut';
  expect(await f.seam.queueGate?.()).toBe('shut');
  harness.queueGate = async () => await Promise.reject(new Error('no log'));
  expect(await f.seam.queueGate?.()).toBeUndefined();
});
