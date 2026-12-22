import { describe, it } from 'bun:test';
import should from 'should';
import { EndedBrowsers, endOf, PERSON_RETRY_MS, STOP_SETTLE_MS, type EndedPorts } from '../../../daemon/pages/ended.ts';

/** A clock the test moves by hand: every `after` is kept until `advance` reaches it. */
function world(left: () => number = () => 0, state: () => string | undefined = () => 'stopped') {
  let now = 0;
  const timers: { at: number; action: () => void; live: boolean }[] = [];
  const released: string[] = [];
  const ports: EndedPorts = {
    release: async ferret => {
      released.push(ferret);
      return left();
    },
    stateOf: async () => state(),
    after: (ms, action) => {
      const timer = { at: now + ms, action, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  return {
    ended: new EndedBrowsers(ports),
    released,
    advance: async (ms: number) => {
      now += ms;
      for (const timer of timers.filter(each => each.live && each.at <= now)) {
        timer.live = false;
        timer.action();
      }
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    },
  };
}
const change = (ferret: string, state: string, kind: string, replacing?: true) =>
  ({ ferret, state, change: kind, ...(replacing === undefined ? {} : { replacing }) }) as never;

describe('a ferret that ended keeps no browser running', () => {
  it('should call a removal or an archive an end now, a stop an end only if it holds, and nothing else an end', () => {
    should(endOf({ change: 'removed' })).equal('now');
    should(endOf({ change: 'archived' })).equal('now');
    should(endOf({ change: 'stopped' })).equal('if-still-stopped');
    should(endOf({ change: 'stopped', replacing: true })).equal('not');
    for (const kind of ['started', 'state', 'renamed', 'moved', 'revived'] as const)
      should(endOf({ change: kind })).equal('not');
  });

  it('should release at once when the ferret is removed or archived', async () => {
    const w = world();
    w.ended.changed(change('f1', 'stopped', 'removed'));
    w.ended.changed(change('f2', 'stopped', 'archived'));
    await w.advance(0);
    should(w.released).deepEqual(['f1', 'f2']);
  });

  it('should wait for a stop to settle, and release only a ferret that is still stopped', async () => {
    const w = world();
    w.ended.changed(change('f1', 'stopped', 'stopped'));
    await w.advance(STOP_SETTLE_MS - 1);
    should(w.released).deepEqual([]);
    await w.advance(1);
    should(w.released).deepEqual(['f1']);
  });

  it('should not release a ferret that was restarted, revived or moved while the stop settled', async () => {
    const w = world();
    // A restart or revive: stopped, then working again.
    w.ended.changed(change('f1', 'stopped', 'stopped'));
    w.ended.changed(change('f1', 'working', 'state'));
    // A live move: its stop says it is a replacement.
    w.ended.changed(change('f2', 'stopped', 'stopped', true));
    await w.advance(STOP_SETTLE_MS * 3);
    should(w.released).deepEqual([]);
  });

  it('should not release a ferret that is stopped when asked but working again by the time the stop settles', async () => {
    let state: string | undefined = 'stopped';
    const w = world(
      () => 0,
      () => state,
    );
    w.ended.changed(change('f1', 'stopped', 'stopped'));
    state = 'idle';
    await w.advance(STOP_SETTLE_MS);
    should(w.released).deepEqual([]);
  });

  it('should never release an idle or working ferret', async () => {
    const w = world();
    for (const state of ['idle', 'working', 'starting']) w.ended.changed(change('f1', state, 'state'));
    await w.advance(STOP_SETTLE_MS * 3);
    should(w.released).deepEqual([]);
  });

  it('should ask again while a person holds a page, and stop asking once the page is gone', async () => {
    let left = 1;
    const w = world(() => left);
    w.ended.changed(change('f1', 'stopped', 'removed'));
    await w.advance(0);
    should(w.released).deepEqual(['f1']);
    await w.advance(PERSON_RETRY_MS);
    should(w.released).deepEqual(['f1', 'f1']);
    left = 0;
    await w.advance(PERSON_RETRY_MS);
    should(w.released).deepEqual(['f1', 'f1', 'f1']);
    await w.advance(PERSON_RETRY_MS * 4);
    should(w.released).have.length(3);
  });

  it('should not close a page for a ferret that came back while its release was in flight, and not ask again for it', async () => {
    let state: string | undefined = 'stopped';
    let release: (left: number) => void = () => undefined;
    const released: string[] = [];
    let now = 0;
    const timers: { at: number; action: () => void }[] = [];
    const ended = new EndedBrowsers({
      release: async ferret => {
        released.push(ferret);
        return await new Promise<number>(resolve => {
          release = resolve;
        });
      },
      stateOf: async () => state,
      after: (ms, action) => {
        timers.push({ at: now + ms, action });
        return () => undefined;
      },
    });
    ended.changed(change('f1', 'stopped', 'stopped'));
    now += STOP_SETTLE_MS;
    for (const timer of timers.splice(0)) timer.action();
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    should(released).deepEqual(['f1']);
    // The ferret is working again while the release is still running, and a person holds a page.
    state = 'working';
    ended.changed(change('f1', 'working', 'state'));
    release(1);
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    now += PERSON_RETRY_MS * 3;
    for (const timer of timers.splice(0)) timer.action();
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    should(released).deepEqual(['f1']);
  });

  it('should read a stopped ferret again on every retry, and give up once it is working', async () => {
    let state: string | undefined = 'stopped';
    const w = world(
      () => 1,
      () => state,
    );
    w.ended.changed(change('f1', 'stopped', 'stopped'));
    await w.advance(STOP_SETTLE_MS);
    should(w.released).deepEqual(['f1']);
    state = 'idle';
    await w.advance(PERSON_RETRY_MS);
    should(w.released).deepEqual(['f1']);
  });

  it('should stop owing a held page its close when the ferret comes back, and ask no more after stop()', async () => {
    const w = world(() => 1);
    w.ended.changed(change('f1', 'stopped', 'archived'));
    await w.advance(0);
    w.ended.changed(change('f1', 'working', 'revived'));
    await w.advance(PERSON_RETRY_MS * 3);
    should(w.released).deepEqual(['f1']);
    w.ended.changed(change('f2', 'stopped', 'removed'));
    await w.advance(0);
    w.ended.stop();
    await w.advance(PERSON_RETRY_MS * 3);
    should(w.released).deepEqual(['f1', 'f2']);
  });
});
