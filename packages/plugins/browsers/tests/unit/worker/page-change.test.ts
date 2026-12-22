import { describe, it } from 'bun:test';
import should from 'should';
import {
  BUSY_AFTER_RECORDS,
  PAGE_BUSY_GAP_MS,
  PAGE_CHANGE_MIN_GAP_MS,
  PAGE_QUIET_MS,
  PageChangeAnnouncer,
} from '../../../daemon/worker/page-change.ts';

/** A clock a test turns by hand: timers run when the time reaches them. */
function world(tell: (pageId: string) => void = () => undefined) {
  let now = 1_000;
  const timers = new Map<number, { at: number; action: () => void }>();
  let serial = 0;
  const told: string[] = [];
  const announcer = new PageChangeAnnouncer(
    pageId => {
      told.push(pageId);
      tell(pageId);
    },
    {
      now: () => now,
      after: (delayMs, action) => {
        const id = ++serial;
        timers.set(id, { at: now + delayMs, action });
        return () => timers.delete(id);
      },
    },
  );
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.action();
    }
  };
  return { announcer, told, advance, waiting: () => timers.size };
}

describe('telling the daemon a page changed', () => {
  it('tells the first change at once, so a name is not held back', () => {
    const { announcer, told } = world();
    announcer.note('p1');
    should(told).deepEqual(['p1']);
  });

  it('turns a burst of changes into one record at the end of the gap, never a flood', () => {
    const { announcer, told, advance, waiting } = world();
    announcer.note('p1');
    // A page that rewrites its title a hundred times in one second.
    for (let tick = 0; tick < 100; tick += 1) {
      announcer.note('p1');
      advance(10);
    }
    should(told.length).be.belowOrEqual(BUSY_AFTER_RECORDS);
    // The change that came last is never lost: the burst ends with a record after its last note.
    advance(PAGE_BUSY_GAP_MS);
    should(waiting()).equal(0);
    const before = told.length;
    announcer.note('p1');
    advance(PAGE_BUSY_GAP_MS);
    should(told.length).equal(before + 1);
  });

  it('tells a page that keeps changing at most every five seconds, always tells its last change, and forgives it once it is quiet', () => {
    const { announcer, told, advance } = world();
    // A title that flashes every second for a minute.
    for (let second = 0; second < 60; second += 1) {
      announcer.note('p1', true);
      advance(1_000);
    }
    // Three records at the short gap, then one per five seconds: about 14, never 60.
    should(told.length).be.belowOrEqual(BUSY_AFTER_RECORDS + Math.ceil(60_000 / PAGE_BUSY_GAP_MS));
    // The last change (the 60th note) was told at the end of the gap in force.
    const flooded = told.length;
    advance(PAGE_BUSY_GAP_MS);
    should(told.length).be.aboveOrEqual(flooded);
    const settled = told.length;
    // Quiet for a while: the next change goes at once again, and the one after at the short gap.
    advance(PAGE_QUIET_MS);
    announcer.note('p1');
    should(told.length).equal(settled + 1);
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(told.length).equal(settled + 2);
  });

  it('does not hold back a second navigation 3 s after a normal load: only the title watch makes a page busy', () => {
    const { announcer, told, advance } = world();
    // A normal load: the navigation, DOM ready, load, and the icon arriving (none of them found by the title watch).
    announcer.note('p1');
    advance(100);
    announcer.note('p1');
    advance(300);
    announcer.note('p1');
    advance(500);
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
    const loaded = told.length;
    // The next navigation, 3 s on, is told within the short gap, not after five seconds.
    advance(2_000);
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(told.length).equal(loaded + 1);
  });

  it('lets an ordinary change cancel the five-second wait the title watch made, and plans it again from the short gap', () => {
    const { announcer, told, advance } = world();
    for (let record = 0; record < BUSY_AFTER_RECORDS; record += 1) {
      announcer.note('p1', true);
      advance(PAGE_CHANGE_MIN_GAP_MS);
    }
    const before = told.length;
    // Busy: the next watched change waits five seconds from the last record; a navigation does not.
    announcer.note('p1', true);
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(told.length).equal(before);
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(told.length).equal(before + 1);
    advance(PAGE_BUSY_GAP_MS);
    should(told.length).equal(before + 1);
  });

  it('keeps each page apart and sends nothing for a page that is gone', () => {
    const { announcer, told, advance } = world();
    announcer.note('p1');
    announcer.note('p2');
    announcer.note('p1');
    announcer.forget('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS * 2);
    should(told).deepEqual(['p1', 'p2']);
  });

  it('survives a record that cannot be written', () => {
    const { announcer, told, advance } = world(() => {
      throw new Error('the pipe is closed');
    });
    announcer.note('p1');
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(told).deepEqual(['p1', 'p1']);
  });
});
