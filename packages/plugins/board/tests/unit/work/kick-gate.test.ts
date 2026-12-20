import { expect, test } from 'bun:test';
import { KICK_WINDOW_MS, KickGate } from '../../../daemon/lib/work/kick-gate.ts';

/** A clock a test advances: `wait` resolves when `tick` has passed its time, or rejects when its signal aborts. */
const clock = () => {
  const waits: { ms: number; release: () => void }[] = [];
  return {
    waits,
    wait: (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        waits.push({ ms, release: resolve });
        signal.addEventListener('abort', () => reject(new Error('stopped')));
      }),
    release: () => waits.shift()?.release(),
  };
};
const settle = async () => await new Promise(resolve => setTimeout(resolve, 0));

test('a burst of requests is ONE kick, after the window', async () => {
  const time = clock();
  const kicks: number[] = [];
  const gate = new KickGate({ kick: () => kicks.push(1), sleep: time.wait });
  for (let each = 0; each < 20; each += 1) gate.request();
  expect(gate.gathering).toBe(true);
  expect(time.waits.map(each => each.ms)).toEqual([KICK_WINDOW_MS]);
  expect(kicks).toEqual([]);
  time.release();
  await settle();
  expect(kicks).toEqual([1]);
  expect(gate.gathering).toBe(false);
});

test('a request after the kick opens the next window', async () => {
  const time = clock();
  const kicks: number[] = [];
  const gate = new KickGate({ kick: () => kicks.push(1), sleep: time.wait, windowMs: 50 });
  gate.request();
  time.release();
  await settle();
  gate.request();
  expect(time.waits.map(each => each.ms)).toEqual([50]);
  time.release();
  await settle();
  expect(kicks).toEqual([1, 1]);
});

test('stopping ends the open window with no kick and refuses new ones', async () => {
  const time = clock();
  const kicks: number[] = [];
  const errors: unknown[] = [];
  const gate = new KickGate({ kick: () => kicks.push(1), sleep: time.wait, onError: error => errors.push(error) });
  gate.request();
  gate.stop();
  await settle();
  gate.request();
  expect(kicks).toEqual([]);
  expect(errors).toEqual([]);
  expect(gate.gathering).toBe(false);
  expect(time.waits).toHaveLength(1);
});

test('a window that ends early without a rejection still does not kick once stopped', async () => {
  const kicks: number[] = [];
  let finish: () => void = () => undefined;
  const gate = new KickGate({
    kick: () => kicks.push(1),
    sleep: () => new Promise<void>(resolve => (finish = resolve)),
  });
  gate.request();
  gate.stop();
  finish();
  await settle();
  expect(kicks).toEqual([]);
});

test('a wait that fails is reported, the gate opens again, and nothing throws', async () => {
  const errors: unknown[] = [];
  const kicks: number[] = [];
  const gate = new KickGate({
    kick: () => kicks.push(1),
    sleep: () => Promise.reject(new Error('clock broke')),
    onError: error => errors.push(error),
  });
  gate.request();
  await settle();
  expect(errors).toHaveLength(1);
  expect(gate.gathering).toBe(false);
  const quiet = new KickGate({ kick: () => undefined, sleep: () => Promise.reject(new Error('x')) });
  quiet.request();
  await settle();
  expect(kicks).toEqual([]);
});
