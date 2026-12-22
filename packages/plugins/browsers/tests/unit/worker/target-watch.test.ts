import { describe, it } from 'bun:test';
import should from 'should';
import { TargetWatch, type TargetInfo } from '../../../daemon/worker/target-watch.ts';

const tab = (targetId: string, title: string, url = `https://${targetId}.test/`): TargetInfo => ({
  targetId,
  type: 'page',
  title,
  url,
});

/** A watch over a browser whose tabs a test sets by hand. */
function world(open = true) {
  let tabs: readonly TargetInfo[] = [];
  let calls = 0;
  let release: (() => void) | undefined;
  const changed: string[] = [];
  const watch = new TargetWatch(
    async () => {
      calls += 1;
      if (release !== undefined) await new Promise<void>(resolve => (release = resolve));
      return tabs;
    },
    id => changed.push(id),
    () => open,
  );
  return {
    watch,
    changed,
    calls: () => calls,
    set: (next: readonly TargetInfo[]) => {
      tabs = next;
    },
    hold: () => {
      release = () => undefined;
    },
    free: () => {
      const wake = release;
      release = undefined;
      wake?.();
    },
  };
}

describe('a title or address that changes with no navigation', () => {
  it('reports a tab whose title changed, and only that one; a tab seen for the first time is reported once', async () => {
    const { watch, changed, set } = world();
    set([tab('a', 'Loading...'), tab('b', 'Two')]);
    await watch.poll();
    should(changed).deepEqual(['a', 'b']);
    set([tab('a', 'Inbox (3)'), tab('b', 'Two'), tab('c', 'New')]);
    await watch.poll();
    should(changed).deepEqual(['a', 'b', 'a', 'c']);
    await watch.poll();
    should(changed).deepEqual(['a', 'b', 'a', 'c']);
  });

  it('reports a changed address, ignores what is not a page, and forgets a tab that went away', async () => {
    const { watch, changed, set } = world();
    set([
      tab('a', 'One', 'https://a.test/one'),
      { targetId: 's', type: 'service_worker', title: 'x', url: 'https://a.test/sw' },
    ]);
    await watch.poll();
    changed.length = 0;
    set([
      tab('a', 'One', 'https://a.test/two'),
      { targetId: 's', type: 'service_worker', title: 'y', url: 'https://a.test/sw' },
    ]);
    await watch.poll();
    should(changed).deepEqual(['a']);
    set([]);
    await watch.poll();
    changed.length = 0;
    set([tab('a', 'Other')]);
    await watch.poll();
    // Seen again after it went away: as new as the first time, and not once more.
    await watch.poll();
    should(changed).deepEqual(['a']);
  });

  it('asks the browser one call at a time, and not at all while no page is open', async () => {
    const closed = world(false);
    await closed.watch.poll();
    should(closed.calls()).equal(0);

    const { watch, calls, hold, free } = world();
    hold();
    const first = watch.poll();
    await watch.poll();
    should(calls()).equal(1);
    free();
    await first;
    await watch.poll();
    should(calls()).equal(2);
  });

  it('survives a browser that does not answer', async () => {
    const changed: string[] = [];
    const watch = new TargetWatch(
      async () => {
        throw new Error('the browser is gone');
      },
      id => changed.push(id),
      () => true,
    );
    await watch.poll();
    should(changed).deepEqual([]);
  });
});
