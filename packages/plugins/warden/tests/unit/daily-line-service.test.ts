import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import { DailyLineService } from '../../daemon/lib/daily-line-service.ts';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';

const NOW = Date.parse('2026-12-20T09:00:00.000Z');
const nudgeAt = (at: string): WardenAction =>
  ({ at, sessionId: 's', action: 'nudge', outcome: 'done', by: 'warden', detail: 'x' }) as WardenAction;
const NUDGE = nudgeAt('2026-12-19T10:00:00.000Z');

function world(actions: readonly WardenAction[], outages: readonly Outage[] = []) {
  const raised: { ref: string; request: MachineRaise }[] = [];
  const fail = { actions: false, raise: false };
  const state = { now: NOW, armed: true, reads: 0 };
  const make = () =>
    new DailyLineService({
      nowMs: () => state.now,
      actions: async () => {
        state.reads += 1;
        if (fail.actions) throw new Error('unreadable');
        return actions;
      },
      outages: async () => outages,
      notices: {
        raiseOnce: async (ref, request) => {
          if (fail.raise) throw new Error('the agenda refused');
          raised.push({ ref, request });
        },
      },
      armed: () => state.armed,
    });
  return { make, raised, fail, state };
}

describe('the daily line service', () => {
  it('should raise yesterday by its day’s own permanent key', async () => {
    const w = world([NUDGE]);
    should(await w.make().say()).equal('said');
    should(w.raised.map(entry => entry.ref)).eql(['warden:daily-line:2026-12-19']);
  });

  it('should say nothing for a day with nothing, and say the next day’s line when that day has activity', async () => {
    const w = world([NUDGE, nudgeAt('2026-12-20T10:00:00.000Z')]);
    w.state.now = Date.parse('2026-12-21T09:00:00.000Z');
    should(await w.make().say()).equal('said');
    should(w.raised.map(entry => entry.ref)).eql(['warden:daily-line:2026-12-20']);
    w.state.now = Date.parse('2026-12-22T09:00:00.000Z');
    should(await w.make().say()).equal('nothing');
    should(w.raised).have.length(1);
  });

  it('should try again at the next look after a read that failed, however many times it fails first', async () => {
    const w = world([NUDGE]);
    const service = w.make();
    w.fail.actions = true;
    await should(service.say()).rejectedWith(/unreadable/u);
    await should(service.say()).rejectedWith(/unreadable/u);
    should(w.raised).eql([]);
    w.fail.actions = false;
    should(await service.say()).equal('said');
  });

  it('should try again after the agenda refused the raise', async () => {
    const w = world([NUDGE]);
    const service = w.make();
    w.fail.raise = true;
    await should(service.say()).rejectedWith(/refused/u);
    w.fail.raise = false;
    should(await service.say()).equal('said');
  });

  it('should say only yesterday as of the moment it raises: a look that began before midnight says nothing, the next says the day just ended', async () => {
    const w = world([nudgeAt('2026-12-18T10:00:00.000Z'), NUDGE]);
    // The look begins at 23:59:59 Pacific on the 19th (yesterday = the 18th, which has a line) and raises after midnight.
    const clock = [Date.parse('2026-12-20T07:59:59.000Z'), Date.parse('2026-12-20T08:00:01.000Z')];
    const service = new DailyLineService({
      nowMs: () => clock.shift() ?? NOW,
      actions: async () => [nudgeAt('2026-12-18T10:00:00.000Z'), NUDGE],
      outages: async () => [],
      notices: { raiseOnce: async (ref, request) => void w.raised.push({ ref, request }) },
      armed: () => true,
    });
    should(await service.say()).equal('nothing');
    should(w.raised).eql([]);
    should(await service.say()).equal('said');
    should(w.raised.map(entry => entry.ref)).eql(['warden:daily-line:2026-12-19']);
  });

  it('should write nothing once the feature is disarmed', async () => {
    const w = world([NUDGE]);
    w.state.armed = false;
    should(await w.make().say()).equal('nothing');
    should(w.raised).eql([]);
  });
});
