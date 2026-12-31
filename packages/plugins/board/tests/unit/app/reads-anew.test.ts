import { expect, it } from 'bun:test';
import { LONGEST_WAIT_MS, ReadsAnew } from '../../../app/lib/reads-anew.ts';

const turn = async (): Promise<void> => {
  for (let step = 0; step < 6; step += 1) await Promise.resolve();
};

/** Reads that a test answers, in the order they left. */
const rig = () => {
  const left: { readonly answer: (words: string) => void; readonly fail: () => void }[] = [];
  /** What waits for the clock, and for how long. */
  const clock = new Map<number, { readonly run: () => void; readonly ms: number }>();
  let timers = 0;
  const reads = new ReadsAnew({
    setTimeout: (run, ms) => {
      timers += 1;
      clock.set(timers, { run, ms });
      return timers;
    },
    clearTimeout: timer => void clock.delete(timer as number),
  });
  const heard: string[] = [];
  const ask = (who: string, anew: boolean, key = 'task F3'): void => {
    reads
      .read(
        key,
        anew,
        () => new Promise<string>((answer, no) => left.push({ answer, fail: () => no(new Error('no')) })),
      )
      .then(
        words => void heard.push(`${who}: ${words}`),
        () => void heard.push(`${who}: failed`),
      );
  };
  return { left, heard, ask, clock };
};

it('a read for a change starts after the one on its way, and a screen that opens joins it', async () => {
  const { left, heard, ask } = rig();
  ask('first', true);
  ask('a screen', false);
  ask('the change', true);
  await turn();
  expect(left).toHaveLength(1);
  left[0]?.answer('before');
  await turn();
  expect(heard).toEqual(['first: before', 'a screen: before']);
  expect(left).toHaveLength(2);
  left[1]?.answer('after');
  await turn();
  expect(heard.at(-1)).toBe('the change: after');
  // Nothing is on its way: the next one leaves at once.
  ask('later', true);
  expect(left).toHaveLength(3);
});

it('ten changes during one read make one more read, and a change during that one a third', async () => {
  const { left, heard, ask } = rig();
  ask('first', true);
  for (let each = 0; each < 10; each += 1) ask(`change ${String(each)}`, true);
  left[0]?.answer('1');
  await turn();
  expect(left).toHaveLength(2);
  ask('during the second', true);
  await turn();
  expect(left).toHaveLength(2);
  left[1]?.answer('2');
  await turn();
  expect(heard.filter(words => words.endsWith(': 2'))).toHaveLength(10);
  expect(left).toHaveLength(3);
  left[2]?.answer('3');
  await turn();
  expect(heard.at(-1)).toBe('during the second: 3');
  expect(left).toHaveLength(3);
});

it('a read that fails holds nothing back, and another thing waits for nobody', async () => {
  const { left, heard, ask } = rig();
  ask('first', true);
  ask('the change', true);
  ask('another task', true, 'task F4');
  expect(left).toHaveLength(2);
  left[0]?.fail();
  await turn();
  expect(heard).toEqual(['first: failed']);
  expect(left).toHaveLength(3);
  left[2]?.answer('after');
  await turn();
  expect(heard.at(-1)).toBe('the change: after');
});

it('a read that never answers holds the next one back for a while only', async () => {
  const { left, heard, ask, clock } = rig();
  ask('first', true);
  ask('the change', true);
  await turn();
  expect([...clock.values()].map(each => each.ms)).toEqual([LONGEST_WAIT_MS]);
  for (const each of clock.values()) each.run();
  await turn();
  expect(left).toHaveLength(2);
  // Its late answer lets nobody start a third one beside the second.
  left[0]?.answer('late');
  await turn();
  ask('another change', true);
  await turn();
  expect(left).toHaveLength(2);
  left[1]?.answer('after');
  await turn();
  expect(heard).toEqual(['first: late', 'the change: after']);
  expect(left).toHaveLength(3);
  left[2]?.answer('last');
  await turn();
  expect([heard.at(-1), clock.size]).toEqual(['another change: last', 0]);
});
