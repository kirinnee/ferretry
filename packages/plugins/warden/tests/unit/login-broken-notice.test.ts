import { describe, it } from 'bun:test';
import should from 'should';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { wardenAsks } from '../support/asks.ts';
import { LoginBrokenNotices, loginBrokenRef } from '../../daemon/lib/login-broken-notice.ts';

const NOW = Date.parse('2026-11-06T09:00:00.000Z');
const HOUR = 60 * 60_000;

function world() {
  const raised: { ref: string; request: MachineRaise }[] = [];
  const resolved: { ref: string; note: string | undefined }[] = [];
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
    resolve: async (ref, note) => void resolved.push({ ref, note }),
  };
  return { raised, resolved, notices: new LoginBrokenNotices(machine, () => '2026-11-06T09:00:00.000Z') };
}

describe("LoginBrokenNotices: the owner's one item for a login a moved ferret gave no sign of life on", () => {
  it('should name the login and until when, and hang on the LOGIN (no ferret is named: it may be stopped)', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);

    should(raised).have.length(1);
    should(raised[0]?.ref).equal(loginBrokenRef('claude-b-login'));
    should(raised[0]?.request.subject).equal('claude-b-wrapper did not start');
    should(raised[0]?.request.context).containEql('leaves claude-b-wrapper alone until');
    should(raised[0]?.request.notice).equal(true);
    should(raised[0]?.request.ping).equal(undefined);
  });

  it('should name the ferret that was moved there and say that it has stopped (it is never said to "not work")', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR, 'Leola');

    const request = raised[0]?.request;
    should(request?.why).containEql('Leola was moved to claude-b-wrapper');
    should(request?.context).containEql('Leola has stopped');
    should(request?.context).not.containEql('does not work');
  });

  it('should say apart who was moved there and how many more ended on it and wait (they were not all moved there after it)', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR, 'Leola', 2);

    const request = raised[0]?.request;
    should(request?.why).containEql(
      'Leola was moved to claude-b-wrapper by the Warden and gave no sign of life at its start.',
    );
    should(request?.why).containEql('2 more that ended on it wait too.');
    should(request?.why).not.containEql('Leola and 2 more');
    should(request?.context).containEql('Leola has stopped, and 2 more wait; the Warden moves them on');
  });

  it('should say that the ferrets have gone on, and not that a ferret has stopped, when nobody waits on the login any more', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR, undefined, 0, 0, false);

    const request = raised[0]?.request;
    should(request?.context).containEql('The ferrets that were moved there have gone on to other logins.');
    should(request?.context).not.containEql('has stopped');
  });

  it('should count the ferrets that still wait, without naming the one that has gone on', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR, undefined, 2);

    const request = raised[0]?.request;
    should(request?.why).containEql('2 that ended on it wait.');
    should(request?.context).containEql('2 that ended on it wait; the Warden moves them on');
    should(request?.context).not.containEql('has stopped');
  });

  it('should be the same item for the same login and another for another login, and close by its ref', async () => {
    const { raised, resolved, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);
    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + 2 * HOUR);
    await notices.raise('claude-c-login', 'claude-c-wrapper', NOW + HOUR);
    await notices.clear('claude-b-login', 'A move there worked.');

    should(new Set(raised.map(entry => entry.ref)).size).equal(2);
    should(resolved).deepEqual([{ ref: loginBrokenRef('claude-b-login'), note: 'A move there worked.' }]);
  });
});

describe('LoginBrokenNotices over the real Asks', () => {
  function realWorld() {
    const { asks, store } = wardenAsks();
    const members = new Map<string, readonly string[]>();
    const index: ListedNoticesStore = {
      read: async ref => new Set(members.get(ref) ?? []),
      write: async (ref, next) => void members.set(ref, next),
      forget: async ref => void members.delete(ref),
    };
    const notices = new LoginBrokenNotices(
      new AsksWardenAgenda(asks, new NoticeEntries()).machineNotices(index),
      () => '2026-11-06T09:00:00.000Z',
    );
    const open = () => findAll(asks, { in: 'machine', state: ['open'] });
    /** The owner presses Got it: the item is closed over Asks, and the list of what was told stays as it was. */
    const dismiss = async () => {
      const [row] = await open();
      await store.view('agenda').close(row!.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });
    };
    return { notices, open, dismiss };
  }

  it('should put ONE item on the agenda that names the login, and close it', async () => {
    const world = realWorld();

    await world.notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);
    await world.notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);

    const open = await world.open();
    should(open).have.length(1);
    should(JSON.stringify(open)).containEql('claude-b-wrapper did not start');

    await world.notices.clear('claude-b-login', 'A move there worked.');
    should(await world.open()).have.length(0);
  });

  it('should raise it again for a NEW strike of the same login after the owner closed the first', async () => {
    const world = realWorld();
    await world.notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);
    await world.dismiss();
    should(await world.open()).have.length(0);

    await world.notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);
    should(await world.open()).have.length(0);

    await world.notices.raise('claude-b-login', 'claude-b-wrapper', NOW + 5 * HOUR);
    should(await world.open()).have.length(1);
  });
});
