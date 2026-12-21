import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { HooksTrust, type HooksScreen } from '../../daemon/lib/hooks-trust.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { wardenAsks } from '../support/asks.ts';

/** The hooks trust notice through the REAL Asks port: what a dismissal does, and when the notice comes back. */

const DAY = Date.parse('2026-12-21T20:00:00.000Z');
const HOUR = 3_600_000;
const screens: readonly HooksScreen[] = [{ ferret: 'f1', login: 'work', autonomous: true }];

const memory = (): ListedNoticesStore => {
  const members = new Map<string, readonly string[]>();
  return {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => void members.set(ref, next),
    forget: async ref => void members.delete(ref),
  };
};

function world() {
  const { asks, store } = wardenAsks();
  const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(memory());
  const clock = { now: DAY };
  const trust = new HooksTrust({
    notices,
    listed: memory(),
    journal: () => undefined,
    armed: () => true,
    nowMs: () => clock.now,
  });
  const open = async () => await findAll(asks, { in: 'machine', state: ['open'] });
  const dismiss = async (): Promise<void> => {
    // The stub stamps a close from its own clock: put it on the test's day, so the close time is the day the owner closed it.
    store.clock = (clock.now - Date.parse('2026-12-08T12:00:00.000Z')) / 1_000;
    for (const ask of await open()) await asks.close(ask.id, { reason: 'dismissed' }, { requestId: `owner-${ask.id}` });
  };
  return { trust, clock, open, dismiss, notices };
}

describe('the hooks trust notice through the real Asks port', () => {
  it('should stay open, one ask, however often the screen is seen on the same day', async () => {
    const w = world();
    await w.trust.look(screens);
    await w.trust.look(screens);
    should(await w.open()).have.length(1);
  });

  it('should NOT come back on the day the owner dismissed it', async () => {
    const w = world();
    await w.trust.look(screens);
    await w.dismiss();
    should(await w.open()).have.length(0);
    w.clock.now += 2 * HOUR;
    await w.trust.look(screens);
    should(await w.open()).have.length(0);
  });

  it('should come back when the screen is seen again on a LATER Pacific day', async () => {
    const w = world();
    await w.trust.look(screens);
    await w.dismiss();
    w.clock.now += 24 * HOUR;
    await w.trust.look(screens);
    should(await w.open()).have.length(1);
  });

  it('should not close the notice when the screen is gone, and not raise a second one on a later day while it is still open', async () => {
    const w = world();
    await w.trust.look(screens);
    await w.trust.look([]);
    w.clock.now += 24 * HOUR;
    await w.trust.look(screens);
    should(await w.open()).have.length(1);
  });

  it('should NOT reopen on the day it was dismissed when it was raised on an earlier day, and reopen the day after', async () => {
    const w = world();
    await w.trust.look(screens);
    // The owner dismisses it the next day, before any look of that day sees the screen.
    w.clock.now += 24 * HOUR;
    await w.dismiss();
    await w.trust.look(screens);
    should(await w.open()).have.length(0);
    w.clock.now += 2 * HOUR;
    await w.trust.look(screens);
    should(await w.open()).have.length(0);
    w.clock.now += 24 * HOUR;
    await w.trust.look(screens);
    should(await w.open()).have.length(1);
  });

  it('should say where the notice stands: never raised, open, or closed at the day it was closed', async () => {
    const w = world();
    should(await w.notices.standing?.('warden:hooks-trust:work')).eql({ open: false });
    await w.trust.look(screens);
    should(await w.notices.standing?.('warden:hooks-trust:work')).eql({ open: true });
    await w.dismiss();
    const closed = await w.notices.standing?.('warden:hooks-trust:work');
    should(closed?.open).be.false();
    should(closed?.closedAtMs).be.within(DAY, DAY + 60_000);
  });
});
