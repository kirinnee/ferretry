import { describe, expect, test } from 'bun:test';
import type { ConfigFileStatus, ConfigStateChange } from '@ferretry/kernel/contract';
import { lockKeeper } from '../../daemon/lib/lock-keeper.ts';

type Status = ConfigFileStatus | 'throws';
const GONE: Status = { state: 'absent', inEffect: false, sentences: [] };
const VALID: Status = { state: 'valid', inEffect: true, sentences: [] };
const HELD_NEW: Status = { state: 'held', inEffect: false, sentences: ['a new shell'] };

/** The config service's account of each shell file, the state's locks by name, and what the keeper said. */
function rig(files: Record<string, Status>, locks: readonly string[], options: { removeFails?: string } = {}) {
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
      remove: async (_def, name) => {
        if (name === options.removeFails) throw new Error('cannot remove');
        held.delete(name ?? '');
      },
    },
    log: { warn: message => void warned.push(message) },
  });
  const hear = (change: ConfigStateChange) => listeners[0]?.(change);
  const settle = async () => await Bun.sleep(5);
  return { keeper, held, warned, listeners, hear, settle, cancelled: () => cancelled };
}
const wentTo = (name: string, state: ConfigStateChange['state']): ConfigStateChange =>
  ({ name, state, etag: 'x' }) as ConfigStateChange;

describe('a shell lock goes only when the daemon SAW its file go', () => {
  test('a file that goes to absent drops its lock', async () => {
    const r = rig({ web: GONE }, ['web', 'other']);
    r.keeper.watch();
    r.hear(wentTo('web', 'absent'));
    await r.settle();
    expect([...r.held]).toEqual(['other']);
  });

  test('a late answer: the event says the file went, but it was saved again and locked since: the new lock stays', async () => {
    const files: Record<string, Status> = { x: GONE };
    const r = rig(files, ['x']);
    r.keeper.watch();
    files.x = VALID;
    r.hear(wentTo('x', 'absent'));
    await r.settle();
    expect([...r.held]).toEqual(['x']);
  });

  test('a lock that lies there with no file, and no move seen (a restart, a daemon that was off): it STAYS', async () => {
    const r = rig({ gone: GONE, there: VALID }, ['gone', 'there']);
    r.keeper.watch();
    await r.settle();
    expect([...r.held].toSorted()).toEqual(['gone', 'there']);
  });

  test('a lock beside a file put there by hand that reads held (no yes on record yet): it stays, before and after the Allow', async () => {
    const files: Record<string, Status> = { again: HELD_NEW };
    const r = rig(files, ['again']);
    r.keeper.watch();
    r.hear(wentTo('again', 'held'));
    await r.settle();
    expect([...r.held]).toEqual(['again']);
    files.again = VALID; // the owner's Allow
    r.hear(wentTo('again', 'valid'));
    await r.settle();
    expect([...r.held]).toEqual(['again']);
  });

  test('a removal that is held keeps its lock, and one the owner REFUSES keeps it after the wait', async () => {
    const files: Record<string, Status> = { keep: { state: 'held', inEffect: true, sentences: ['removing'] } };
    const r = rig(files, ['keep']);
    r.keeper.watch();
    r.hear(wentTo('keep', 'held'));
    files.keep = VALID; // refused: the file is as it was
    r.hear(wentTo('keep', 'valid'));
    await r.settle();
    expect([...r.held]).toEqual(['keep']);
  });

  test('damage drops nothing: a file that does not check, a held one, one that cannot be judged', async () => {
    const r = rig(
      {
        'bad-first': { state: 'invalid', inEffect: false, sentences: ['bad yaml'] },
        'bad-later': { state: 'invalid', inEffect: true, sentences: ['bad yaml'] },
        waiting: HELD_NEW,
        unreadable: 'throws',
      },
      ['bad-first', 'bad-later', 'waiting', 'unreadable'],
    );
    r.keeper.watch();
    for (const name of ['bad-first', 'bad-later', 'waiting', 'unreadable']) r.hear(wentTo(name, 'absent'));
    await r.settle();
    expect([...r.held].toSorted()).toEqual(['bad-first', 'bad-later', 'unreadable', 'waiting']);
    expect(r.warned).toEqual(['a shell lock was kept because its file could not be judged']);
  });

  test('a doubt keeps the lock and says so: a lock that cannot be removed', async () => {
    const r = rig({ stuck: GONE, ok: GONE }, ['stuck', 'ok'], { removeFails: 'stuck' });
    r.keeper.watch();
    r.hear(wentTo('stuck', 'absent'));
    r.hear(wentTo('ok', 'absent'));
    await r.settle();
    expect([...r.held]).toEqual(['stuck']);
    expect(r.warned).toEqual(['a shell lock was kept because its file could not be judged']);
  });

  test('a move with no name, or to any state but absent, is not looked at; and it can stop listening', async () => {
    const r = rig({ a: GONE }, ['a']);
    const cancel = r.keeper.watch();
    expect(r.listeners).toHaveLength(1);
    r.hear({ state: 'absent', etag: 'x' } as ConfigStateChange);
    r.hear(wentTo('a', 'valid'));
    await r.settle();
    expect([...r.held]).toEqual(['a']);
    cancel();
    expect(r.cancelled()).toBe(1);
  });
});
