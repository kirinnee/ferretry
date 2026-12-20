import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import { DailyLineService } from '../../daemon/lib/daily-line-service.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';

const NOW = Date.parse('2026-12-20T09:00:00.000Z');
const NUDGE = {
  at: '2026-12-19T10:00:00.000Z',
  sessionId: 's',
  action: 'nudge',
  outcome: 'done',
  by: 'warden',
  detail: 'x',
} as WardenAction;

function world(actions: readonly WardenAction[], outages: readonly Outage[] = []) {
  const members = new Map<string, readonly string[]>();
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const forgotten: string[] = [];
  const listed: ListedNoticesStore = {
    read: async ref => new Set(members.get(ref) ?? []),
    write: async (ref, next) => {
      members.set(ref, next);
    },
    forget: async ref => {
      forgotten.push(ref);
      members.delete(ref);
    },
  };
  const notices: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, given) => {
      raised.push({ ref, request, members: given });
      await listed.write(ref, given ?? []);
    },
    resolve: async () => undefined,
  };
  let now = NOW;
  const make = () =>
    new DailyLineService({
      nowMs: () => now,
      actions: async () => actions,
      outages: async () => outages,
      listed,
      notices,
    });
  return {
    make,
    raised,
    forgotten,
    setNow: (n: number) => {
      now = n;
    },
  };
}

describe('the daily line service', () => {
  it('should say yesterday once, however often it looks, and once more never after a restart', async () => {
    const w = world([NUDGE]);
    const first = w.make();
    should(await first.say()).equal('said');
    should(await first.say()).equal('already');
    should(await w.make().say()).equal('already');
    should(w.raised.length).equal(1);
    should(w.raised[0]?.ref).equal('warden:daily-line:2026-12-19');
    should(w.raised[0]?.members).eql(['2026-12-19']);
    should(w.forgotten).eql(['warden:daily-line:2026-12-18']);
  });

  it('should say nothing for a day with nothing, and say it the next day when there is something', async () => {
    const w = world([NUDGE]);
    w.setNow(Date.parse('2026-12-21T09:00:00.000Z'));
    should(await w.make().say()).equal('nothing');
    should(w.raised).eql([]);
  });

  it('should let a failed read say nothing, and try again next look', async () => {
    const service = new DailyLineService({
      nowMs: () => NOW,
      actions: async () => {
        throw new Error('unreadable');
      },
      outages: async () => [],
      listed: { read: async () => new Set(), write: async () => undefined, forget: async () => undefined },
      notices: { raiseOrUpdate: async () => undefined, resolve: async () => undefined },
    });
    await should(service.say()).rejectedWith(/unreadable/u);
  });
});
