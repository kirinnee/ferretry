import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import type { WeeklyReading } from '../../daemon/lib/daily-line.ts';
import { DailyLineService } from '../../daemon/lib/daily-line-service.ts';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';

const NOW = Date.parse('2026-12-20T09:00:00.000Z');
const nudgeAt = (at: string): WardenAction =>
  ({ at, sessionId: 's', action: 'nudge', outcome: 'done', by: 'warden', detail: 'x' }) as WardenAction;
const NUDGE = nudgeAt('2026-12-19T10:00:00.000Z');

const weekly = { rows: [] as readonly WeeklyReading[], fail: false };
const w = {
  weekly: async () => {
    if (weekly.fail) throw new Error('logins unreadable');
    return weekly.rows;
  },
};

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
      weekly: async () => w.weekly(),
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
      weekly: async () => [],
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

describe('the daily line service and the weekly readings', () => {
  it('should say nothing when the look spans Pacific midnight, and say that day at the next look', async () => {
    const before = Date.parse('2026-12-20T07:59:59.000Z');
    const w1 = world([NUDGE, nudgeAt('2026-12-19T23:59:58.000Z')]);
    w1.state.now = before;
    const original = w.weekly;
    w.weekly = async () => {
      w1.state.now = Date.parse('2026-12-20T08:00:01.000Z');
      return await original();
    };
    const service = w1.make();
    should(await service.say()).equal('nothing');
    should(w1.raised).eql([]);
    w.weekly = original;
    should(await service.say()).equal('said');
  });

  it('should judge a reading by the clock after the reads: one that ages past two hours while Logins is read is not said', async () => {
    const stamp = NOW - 2 * 3_600_000 + 1_000;
    weekly.rows = [{ login: 'codex-1', usedPercent: 91, readAtMs: stamp }];
    const w1 = world([]);
    const make = w1.make();
    const slow = { ...w };
    weekly.fail = false;
    const original = w.weekly;
    w.weekly = async () => {
      w1.state.now = NOW + 2_000;
      return await original();
    };
    should(await make.say()).equal('nothing');
    w.weekly = slow.weekly;
    weekly.rows = [];
  });

  it('should say a reading taken during the look instead of rejecting it as future', async () => {
    const w1 = world([]);
    const original = w.weekly;
    w.weekly = async () => {
      w1.state.now = NOW + 5_000;
      weekly.rows = [{ login: 'codex-1', usedPercent: 91, readAtMs: NOW + 4_000 }];
      return await original();
    };
    should(await w1.make().say()).equal('said');
    w.weekly = original;
    weekly.rows = [];
  });

  const NOW_MS = NOW;
  it('should say a day with only a login above 80 %, and still say the line when Logins cannot be read', async () => {
    weekly.rows = [{ login: 'codex-1', usedPercent: 91, readAtMs: NOW_MS - 60_000 }];
    const w1 = world([]);
    should(await w1.make().say()).equal('said');
    should(w1.raised[0]?.request.why).equal('Above 80 % of the week used: codex-1 91 %.');

    weekly.fail = true;
    const w2 = world([NUDGE]);
    should(await w2.make().say()).equal('said');
    should(w2.raised[0]?.request.why).equal('Warden nudged 1.');
    weekly.fail = false;
    weekly.rows = [];
  });
});
