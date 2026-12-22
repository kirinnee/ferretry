import { describe, it } from 'bun:test';
import should from 'should';
import { PAGE_CHANGE_MIN_GAP_MS, PageChangeAnnouncer } from '../../../daemon/worker/page-change.ts';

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
    should(told.length).be.belowOrEqual(3);
    advance(PAGE_CHANGE_MIN_GAP_MS);
    should(waiting()).equal(0);
    // The change that came last is never lost: the burst ends with a record after its last note.
    const before = told.length;
    announcer.note('p1');
    advance(PAGE_CHANGE_MIN_GAP_MS);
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
