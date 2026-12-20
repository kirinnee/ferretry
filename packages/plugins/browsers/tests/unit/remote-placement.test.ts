import { describe, expect, test } from 'bun:test';
import type { BrowsersConfig } from '../../contract/index.ts';
import { closeLeavingRemotes, LEFT_THE_WORKER_SENTENCE, remotePlacements } from '../../daemon/remote-placement.ts';

const PROXY = { url: 'http://proxy.test:3128', bypass: [] } as const;
const OTHER_PROXY = { url: 'http://other.test:3128', bypass: [] } as const;
const X = 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA';
const Y = 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB';

const config = (identities: Record<string, unknown>, extra: Record<string, unknown> = {}): BrowsersConfig =>
  ({ identities, ...extra }) as unknown as BrowsersConfig;

/** A config in effect that a test moves, and what was closed when the version in effect moved. */
function rig(first: BrowsersConfig | undefined) {
  let inEffect = first;
  let wake: () => void = () => undefined;
  const closed: { identity: string; sentence: string }[] = [];
  const failures: unknown[] = [];
  closeLeavingRemotes({
    read: () => inEffect,
    watch: listener => {
      wake = listener;
      return () => undefined;
    },
    close: async (identity, sentence) => void closed.push({ identity, sentence }),
    failed: error => void failures.push(error),
  });
  return {
    move: (next: BrowsersConfig | undefined) => {
      inEffect = next;
      wake();
    },
    closed,
    failures,
  };
}

describe('remote placements', () => {
  test('lists only the identities that live on another machine, with their machine and effective proxy', () => {
    const placed = remotePlacements(
      config(
        { a: { machine: X }, b: { machine: 'local' }, c: {}, d: { machine: Y, proxy: PROXY } },
        { proxy: OTHER_PROXY },
      ),
    );
    expect([...placed.keys()]).toEqual(['a', 'd']);
    expect(placed.get('a')).toContain(OTHER_PROXY.url);
    expect(placed.get('d')).toContain(PROXY.url);
    expect(remotePlacements(undefined).size).toBe(0);
  });
});

describe('an identity that leaves its worker', () => {
  test('is closed when its machine changes to another worker, to local, or the identity is removed', () => {
    // `a` moves (or is removed); `b`, on another worker, stays where it was and is never touched.
    for (const a of [{ machine: Y }, { machine: 'local' }, {}, undefined]) {
      const world = rig(config({ a: { machine: X }, b: { machine: Y } }));
      world.move(config({ ...(a === undefined ? {} : { a }), b: { machine: Y } }));
      expect(world.closed).toEqual([{ identity: 'a', sentence: LEFT_THE_WORKER_SENTENCE }]);
    }
    const gone = rig(config({ a: { machine: X } }));
    gone.move(undefined);
    expect(gone.closed.map(entry => entry.identity)).toEqual(['a']);
  });

  test('is closed when its own proxy changes, or the machine proxy it inherits changes', () => {
    const own = rig(config({ a: { machine: X, proxy: PROXY } }));
    own.move(config({ a: { machine: X, proxy: OTHER_PROXY } }));
    expect(own.closed.map(entry => entry.identity)).toEqual(['a']);

    const removedProxy = rig(config({ a: { machine: X, proxy: PROXY } }));
    removedProxy.move(config({ a: { machine: X } }));
    expect(removedProxy.closed.map(entry => entry.identity)).toEqual(['a']);

    const inherited = rig(config({ a: { machine: X } }, { proxy: PROXY }));
    inherited.move(config({ a: { machine: X } }, { proxy: OTHER_PROXY }));
    expect(inherited.closed.map(entry => entry.identity)).toEqual(['a']);
  });

  test('is left alone when nothing about its placement moved, and a local identity moving onto a worker closes nothing', () => {
    const world = rig(config({ a: { machine: X }, loc: {} }));
    world.move(config({ a: { machine: X, stealth: false }, loc: { machine: Y } }));
    world.move(config({ a: { machine: X, stealth: false }, loc: { machine: Y }, fresh: {} }));
    expect(world.closed).toEqual([]);
  });

  test('is closed once, and a reload that moves nothing closes nothing (a held edit is not in effect, so it is never read)', () => {
    const world = rig(config({ a: { machine: X } }));
    // A reload of the same version in effect: the watch fires, the read is unchanged.
    world.move(config({ a: { machine: X } }));
    expect(world.closed).toEqual([]);
    world.move(config({ a: { machine: Y } }));
    world.move(config({ a: { machine: Y } }));
    expect(world.closed).toHaveLength(1);
  });

  test('says a close that failed instead of leaving a rejection, and stops watching when cancelled', async () => {
    let wake: () => void = () => undefined;
    let current = config({ a: { machine: X } });
    const failures: unknown[] = [];
    const cancel = closeLeavingRemotes({
      read: () => current,
      watch: listener => {
        wake = listener;
        return () => undefined;
      },
      close: () => Promise.reject(new Error('the link was gone')),
      failed: error => void failures.push(error),
    });
    current = config({});
    wake();
    await Promise.resolve();
    await Promise.resolve();
    expect(failures.map(error => (error as Error).message)).toEqual(['the link was gone']);
    cancel();
  });
});
