import { describe, expect, test } from 'bun:test';
import type { ConfigFileStatus, ConfigStateChange } from '@ferretry/kernel/contract';
import { lockKeeper } from '../../daemon/lib/lock-keeper.ts';

type Status = ConfigFileStatus | 'throws';
const GONE: Status = { state: 'absent', inEffect: false, sentences: [] };
const VALID: Status = { state: 'valid', inEffect: true, sentences: [] };

/** The config service's account of each shell file, the state's locks by name, and what the keeper said. */
function rig(
  files: Record<string, Status>,
  locks: readonly string[],
  options: { listFails?: boolean; removeFails?: string } = {},
) {
  const held = new Set(locks);
  const warned: string[] = [];
  const listeners: ((change: ConfigStateChange) => void)[] = [];
  let cancelled = 0;
  const keeper = lockKeeper({
    config: {
      fileState: (_def, name) => {
        const status = files[name ?? ''] ?? GONE;
        if (status === 'throws') throw new Error('unreadable folder');
        return status;
      },
      watchState: (_def, listener) => {
        listeners.push(listener);
        return () => {
          cancelled += 1;
        };
      },
    },
    state: {
      list: async () => {
        if (options.listFails === true) throw new Error('no state');
        return [...held];
      },
      remove: async (_def, name) => {
        if (name === options.removeFails) throw new Error('cannot remove');
        held.delete(name ?? '');
      },
    },
    log: { warn: message => void warned.push(message) },
  });
  return { keeper, held, warned, listeners, cancelled: () => cancelled };
}

describe('the rows of the review', () => {
  test('a) a late delete: the file went, the watch is slow, the name was saved again and its new lock written: the new lock stays', async () => {
    const files: Record<string, Status> = { x: GONE };
    const r = rig(files, ['x']);
    r.keeper.watch();
    files.x = VALID; // saved again and locked before the keeper's turn
    r.listeners[0]?.({ name: 'x', state: 'absent', etag: 'absent' });
    await Bun.sleep(5);
    expect([...r.held]).toEqual(['x']);
  });

  test('b) removed while the daemon was off: no event ever comes, only the boot sweep sees it', async () => {
    const r = rig({ gone: GONE, there: VALID }, ['gone', 'there']);
    expect(r.listeners).toHaveLength(0);
    await r.keeper.sweep();
    expect([...r.held]).toEqual(['there']);
  });

  test('c) a lock left from before beside a HELD add of the same name at boot: the lock goes, and after the Allow there is none to inherit', async () => {
    const files: Record<string, Status> = { again: { state: 'held', inEffect: false, sentences: ['a new shell'] } };
    const r = rig(files, ['again']);
    await r.keeper.sweep();
    expect([...r.held]).toEqual([]);
    files.again = VALID; // the owner's Allow
    r.keeper.watch();
    r.listeners[0]?.({ name: 'again', state: 'valid', etag: 'x' });
    await Bun.sleep(5);
    expect([...r.held]).toEqual([]);
  });

  test('d) a removal the owner REFUSES: the file stays in effect through the wait and after it, and so does its lock', async () => {
    const files: Record<string, Status> = { keep: { state: 'held', inEffect: true, sentences: ['removing'] } };
    const r = rig(files, ['keep']);
    r.keeper.watch();
    r.listeners[0]?.({ name: 'keep', state: 'held', etag: 'x' });
    await r.keeper.sweep();
    files.keep = VALID; // refused: the file is as it was
    r.listeners[0]?.({ name: 'keep', state: 'valid', etag: 'x' });
    await Bun.sleep(5);
    expect([...r.held]).toEqual(['keep']);
  });

  test('e) damage drops nothing: a file that does not check, one that cannot be judged, locks that cannot be listed', async () => {
    const r = rig(
      {
        'bad-first': { state: 'invalid', inEffect: false, sentences: ['bad yaml'] },
        'bad-later': { state: 'invalid', inEffect: true, sentences: ['bad yaml'] },
        unreadable: 'throws',
      },
      ['bad-first', 'bad-later', 'unreadable'],
    );
    await r.keeper.sweep();
    expect([...r.held].toSorted()).toEqual(['bad-first', 'bad-later', 'unreadable']);
    const none = rig({}, ['x'], { listFails: true });
    await none.keeper.sweep();
    expect([...none.held]).toEqual(['x']);
  });

  test('f) a config folder that is away at boot reads as held removals of files still in effect: every lock stays', async () => {
    const held: Status = { state: 'held', inEffect: true, sentences: ['removing'] };
    const r = rig({ a: held, b: held, c: held }, ['a', 'b', 'c']);
    await r.keeper.sweep();
    expect([...r.held].toSorted()).toEqual(['a', 'b', 'c']);
  });
});

describe('a shell lock goes with its file', () => {
  test('boot: a lock whose file is gone, or only a new save still waiting, is dropped; every file in effect keeps its lock', async () => {
    const r = rig(
      {
        gone: GONE,
        waiting: { state: 'held', inEffect: false, sentences: ['a new shell'] },
        fine: VALID,
        'held-remove': { state: 'held', inEffect: true, sentences: ['removing'] },
        broken: { state: 'invalid', inEffect: true, sentences: ['bad yaml'] },
        'never-checked': { state: 'invalid', inEffect: false, sentences: ['bad yaml'] },
      },
      ['gone', 'waiting', 'fine', 'held-remove', 'broken', 'never-checked', 'unlisted'],
    );
    await r.keeper.sweep();
    // `unlisted` has no record at all: the config service knows it as absent, so its lock goes too.
    expect([...r.held].toSorted()).toEqual(['broken', 'fine', 'held-remove', 'never-checked']);
    expect(r.warned).toEqual([]);
  });

  test('a doubt keeps the lock and says so: a file that cannot be judged, a lock that cannot be removed, locks that cannot be listed', async () => {
    const r = rig({ unreadable: 'throws', stuck: GONE, ok: GONE }, ['unreadable', 'stuck', 'ok'], {
      removeFails: 'stuck',
    });
    await r.keeper.sweep();
    expect([...r.held].toSorted()).toEqual(['stuck', 'unreadable']);
    expect(r.warned).toEqual([
      'a shell lock was kept because its file could not be judged',
      'a shell lock was kept because its file could not be judged',
    ]);
    const none = rig({}, ['x'], { listFails: true });
    await none.keeper.sweep();
    expect([...none.held]).toEqual(['x']);
    expect(none.warned).toEqual(['the shell locks could not be listed, so none was checked against its file']);
  });

  test('watching: a file that moves to gone drops its lock; one still in effect, or a move with no name, does not; it can stop listening', async () => {
    const files: Record<string, Status> = { a: VALID, b: VALID };
    const r = rig(files, ['a', 'b']);
    const cancel = r.keeper.watch();
    expect(r.listeners).toHaveLength(1);
    const hear = (change: ConfigStateChange) => r.listeners[0]?.(change);
    hear({ state: 'valid', etag: 'x' });
    hear({ name: 'a', state: 'valid', etag: 'x' });
    // A late answer: the event says the file went, but it was saved again and locked since. The config is read AGAIN right before a lock
    // goes, so the lock just written is not taken (and if it ever were, the shell says "not locked", never old content).
    hear({ name: 'a', state: 'absent', etag: 'absent' });
    await Bun.sleep(5);
    expect([...r.held].toSorted()).toEqual(['a', 'b']);
    files.b = GONE;
    hear({ name: 'b', state: 'absent', etag: 'absent' });
    await Bun.sleep(5);
    expect([...r.held]).toEqual(['a']);
    cancel();
    expect(r.cancelled()).toBe(1);
  });
});
