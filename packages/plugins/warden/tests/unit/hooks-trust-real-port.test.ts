import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { HooksTrust, hooksTrustAsk, type HooksScreen } from '../../daemon/lib/hooks-trust.ts';
import { wardenAsks } from '../support/asks.ts';

/** The hooks trust notice through the REAL Asks port: what a dismissal does, and when the notice comes back. */

const DAY = Date.parse('2026-12-21T20:00:00.000Z');
const HOUR = 3_600_000;
const screens: readonly HooksScreen[] = [{ ferret: 'f1', login: 'work', autonomous: true }];

function world() {
  const { asks, store } = wardenAsks();
  const notices = new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices({
    read: async () => new Set<string>(),
    write: async () => undefined,
    forget: async () => undefined,
  });
  const clock = { now: DAY };
  const trust = new HooksTrust({
    notices,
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
    should(await w.notices.standing('warden:hooks-trust:work')).eql({ raised: false, open: false });
    await w.trust.look(screens);
    should(await w.notices.standing('warden:hooks-trust:work')).eql({ raised: true, open: true });
    await w.dismiss();
    const closed = await w.notices.standing('warden:hooks-trust:work');
    should(closed.raised).be.true();
    should(closed.open).be.false();
    should(closed.closedAtMs).be.within(DAY, DAY + 60_000);
  });
});

describe('Asks decides the day, not the reads', () => {
  it('should answer a second raise of the same day with the ask it holds, even after the owner closed it', async () => {
    const w = world();
    await w.notices.raiseOnce('warden:hooks-trust:work', hooksTrustAsk('work'), '2026-12-21');
    await w.dismiss();
    await w.notices.raiseOnce('warden:hooks-trust:work', hooksTrustAsk('work'), '2026-12-21');
    should(await w.open()).have.length(0);
    await w.notices.raiseOnce('warden:hooks-trust:work', hooksTrustAsk('work'), '2026-12-22');
    should(await w.open()).have.length(1);
  });

  it('should not reopen when the owner dismisses between the read that said open and the look going on', async () => {
    const w = world();
    await w.trust.look(screens);
    w.clock.now += 24 * HOUR;
    const reads = w.notices.standing;
    // The dismissal lands right after the read returned "open".
    w.notices.standing = async ref => {
      const answer = await reads(ref);
      await w.dismiss();
      return answer;
    };
    await w.trust.look(screens);
    should(await w.open()).have.length(0);
  });

  it('should treat a closed notice whose close time cannot be read as closed just now: nothing reopens', async () => {
    const w = world();
    await w.trust.look(screens);
    await w.dismiss();
    w.clock.now += 24 * HOUR;
    const reads = w.notices.standing;
    w.notices.standing = async ref => {
      const { closedAtMs: _lost, ...rest } = await reads(ref);
      return rest;
    };
    await w.trust.look(screens);
    should(await w.open()).have.length(0);
  });
});
