import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, olderItem } from './support/agenda-daemon.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * The item-verbs half of the `fy agenda` checks against a REAL 5.0 daemon (support/real-daemon.ts), split from one file so each takes
 * under the 30 s per-file gate on a slow runner: dismiss one item, done another, each read back from the board.
 * The real `fy` process, the real route spine, grants and Asks engine, on a temp FY_HOME; each check reads the board the
 * daemon serves afterwards (a verb that exited 0 having done nothing, or one that committed to the wrong item, shows there).
 *
 * A ferret is seeded as a 'starting' record with its own bearer (no pane, no model). `f1`…`f9` are autonomous leads, each
 * test group on its own (a session holds at most 10 open requests, and an owner's action on a ferret with no live agent
 * comes back to the owner as a card after a while, so groups must not share a board); `i1` is interactive; the owner is a
 * run with no session. Each file boots its OWN daemon with the same helper (support/agenda-daemon.ts).
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootAgendaDaemon();
});
afterAll(async () => await daemon?.dispose());
const { boardOf, openIds } = boardReader(() => daemon);

describe('fy agenda: the item verbs change the board the daemon serves', () => {
  it('V-0036, V-0037, V-0035, V-0038, V-0050: should dismiss one item, then done another, each read back', async () => {
    const one = await olderItem(daemon, 'f6', 'Rename the relay');
    expect(one.code, one.err + one.out).toBe(0);
    const two = await olderItem(daemon, 'f6', 'Cache sizing');
    expect(
      two.code,
      `${two.err.slice(-300)} open=${JSON.stringify(await openIds('f6'))} resolved=${JSON.stringify(((await boardOf('f6')).resolved ?? []).map(item => item.id))}`,
    ).toBe(0);
    const [a, b] = ((two.json as Board).items as readonly Item[]).slice(-2) as [Item, Item];
    expect(one.code, one.err).toBe(0);
    const dismissed = await daemon.fy('f6', ['agenda', 'dismiss', a.id, '--note', 'No longer needed', '--json']);
    expect(dismissed.code, dismissed.err).toBe(0);
    const closed = await daemon.fy('f6', ['agenda', 'done', b.id, '--reason', 'Settled', '--json']);
    expect(closed.code, closed.err).toBe(0);
    should(await openIds('f6')).not.containEql(a.id);
    should(await openIds('f6')).not.containEql(b.id);
    const history = await daemon.fy('f6', ['agenda', 'history', '--json']);
    expect(history.code, history.err).toBe(0);
    const resolved = ((history.json as Board).resolved ?? []).map(item => item.id);
    should(resolved).containEql(a.id);
    should(resolved).containEql(b.id);
  });
});
