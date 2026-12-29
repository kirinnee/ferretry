import { describe, expect, test } from 'bun:test';
import { MarkedAgain } from '../../daemon/lib/marked-again.ts';

const ID = 'github-1' as never;

/** Timers that fire only when `tick` passes their time. */
const clock = () => {
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    after: (ms: number, fn: () => void) => {
      const timer = { at: now + ms, fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    tick: (minutes: number) => {
      now += minutes * 60_000;
      for (const timer of [...timers]) {
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.fn();
        }
      }
    },
  };
};

const rig = () => {
  const time = clock();
  const looked: number[] = [];
  let minutes = 0;
  let marked = true;
  const again = new MarkedAgain({
    after: time.after,
    look: () => looked.push(minutes),
    stillMarked: () => marked,
  });
  const wait = (by: number) => {
    minutes += by;
    time.tick(by);
  };
  return { again, wait, looked, clear: () => (marked = false) };
};

describe('a marked account is looked at again now and then', () => {
  test('1 minute after the mark, then 5, then 30, then every hour after the look before, for as long as it stays marked', () => {
    const it = rig();
    it.again.marked(ID, true);
    for (const by of [1, 5, 30, 60, 60]) it.wait(by);
    expect(it.looked).toEqual([1, 6, 36, 96, 156]);
  });

  test('a second mark while the looks are running starts nothing new', () => {
    const it = rig();
    it.again.marked(ID, true);
    it.again.marked(ID, true);
    it.wait(1);
    expect(it.looked).toEqual([1]);
  });

  test('a good answer ends the looks, and a later mark begins them again from the start', () => {
    const it = rig();
    it.again.marked(ID, true);
    it.wait(1);
    it.again.marked(ID, false);
    it.wait(60);
    expect(it.looked).toEqual([1]);
    it.again.marked(ID, true);
    it.wait(1);
    expect(it.looked).toEqual([1, 62]);
  });

  test('an account that is no longer marked when a look falls due is not looked at, and the looks end', () => {
    const it = rig();
    it.again.marked(ID, true);
    it.clear();
    it.wait(1);
    it.wait(60);
    expect(it.looked).toEqual([]);
  });
});
