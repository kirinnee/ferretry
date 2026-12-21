import { describe, it } from 'bun:test';
import should from 'should';
import type { WatchedDialog } from '../../daemon/lib/dialog-watch.ts';
import {
  apartFromHooksReview,
  HOOKS_ASKED_REF,
  type HooksScreen,
  HooksTrust,
  hooksTrustAsk,
  hooksTrustRef,
} from '../../daemon/lib/hooks-trust.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';

// 2026-12-21 12:00 in Pacific (20:00 UTC); a Pacific day later is +24 h, and 23:30 Pacific is a few hours on.
const DAY = Date.parse('2026-12-21T20:00:00.000Z');
const HOUR = 3_600_000;

function world(options: { readonly withoutStanding?: boolean } = {}) {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const journal: string[] = [];
  const fail = { raise: false, write: false };
  let asked: string[] = [];
  const clock = { now: DAY };
  const standing: { value: { open: boolean; closedAtMs?: number } | 'unreadable' } = { value: { open: true } };
  const notices: Pick<MachineAgendaPort, 'raiseOrUpdate' | 'standing'> = {
    raiseOrUpdate: async (ref, request, members) => {
      if (fail.raise) throw new Error('the agenda refused');
      raised.push({ ref, request, members });
    },
    ...(options.withoutStanding === true
      ? {}
      : {
          standing: async () => {
            if (standing.value === 'unreadable') throw new Error('unreadable');
            return standing.value;
          },
        }),
  };
  const listed: ListedNoticesStore = {
    read: async ref => new Set(ref === HOOKS_ASKED_REF ? asked : []),
    write: async (ref, members) => {
      if (fail.write) throw new Error('unwritable');
      if (ref === HOOKS_ASKED_REF) asked = [...members];
    },
    forget: async () => undefined,
  };
  const state = { armed: true };
  const trust = new HooksTrust({
    notices,
    listed,
    journal: type => void journal.push(type),
    armed: () => state.armed,
    nowMs: () => clock.now,
  });
  return { trust, raised, journal, fail, state, clock, standing, asked: () => asked };
}

const screen = (ferret: string, login: string | undefined, autonomous = true): HooksScreen => ({
  ferret,
  login,
  autonomous,
});

describe('the notice about Codex trusting Ferretry’s hooks', () => {
  it('should raise ONE notice for the login and let the autonomous ferret’s screen be declined once it stands', async () => {
    const w = world();
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    const [ask] = w.raised;
    should(ask?.ref).equal('warden:hooks-trust:work');
    should(ask?.members).eql(['work|2026-12-21']);
    should(ask?.request.howToResolve).match(/press 2/u);
    should(ask?.request.notice).be.true();
    should(w.asked()).eql(['work|2026-12-21']);
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should say the yes counts for that one Codex session, and that the notice stays until it is dismissed', () => {
    const ask = hooksTrustAsk('me@x');
    should(ask.why).match(/that one Codex session only/u);
    should(ask.why).match(/Look at the hooks Codex shows before you trust them/u);
    should(ask.howToResolve).match(/read the hooks it lists/u);
    should(ask.howToResolve).match(/stays until you dismiss it/u);
    should(ask.howToResolve).not.match(/closes by itself/u);
    should(hooksTrustRef('a b/c')).equal('warden:hooks-trust:a_b_c');
  });

  it('should raise once a day while the screen stands, never close, and not again the same Pacific day', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work'), screen('f2', 'work')]);
    await w.trust.look([screen('f2', 'work')]);
    w.clock.now += 2 * HOUR;
    await w.trust.look([screen('f2', 'work')]);
    should(w.raised).have.length(1);
  });

  it('should NOT close the notice when no ferret shows the screen any more, and ask again only on a LATER Pacific day', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    await w.trust.look([]);
    should(w.asked()).eql(['work|2026-12-21']);
    // The owner dismissed it; the screen is seen again the same day: nothing.
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
    // The next Pacific day it is raised again.
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
    should(w.asked()).eql(['work|2026-12-22']);
  });

  it('should count the day in Pacific time, never UTC: 20:00 UTC and 23:00 UTC are one day, 08:00 UTC the next UTC day is not another', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now = Date.parse('2026-12-22T07:00:00.000Z');
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
    w.clock.now = Date.parse('2026-12-22T09:00:00.000Z');
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should keep one record per login', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    await w.trust.look([screen('f2', 'home')]);
    should(w.asked()).eql(['work|2026-12-21', 'home|2026-12-21']);
  });

  it('should NOT let a screen be declined when the notice could not be raised, and try again at the next look', async () => {
    const w = world();
    w.fail.raise = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.journal).eql(['warden.hooks_trust_ask_failed']);
    w.fail.raise = false;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
  });

  it('should keep yesterday’s record, and still decline, when today’s raise fails', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now += 24 * HOUR;
    w.fail.raise = true;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.asked()).eql(['work|2026-12-21']);
    w.fail.raise = false;
    await w.trust.look([screen('f1', 'work')]);
    should(w.asked()).eql(['work|2026-12-22']);
  });

  it('should NOT let a screen be declined when the notice was raised but not recorded', async () => {
    const w = world();
    w.fail.write = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
  });

  it('should write nothing new once disarming has started', async () => {
    const w = world();
    w.state.armed = false;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.raised).eql([]);
    should(w.asked()).eql([]);
  });

  it('should finish a notice write already started when disarming begins, and start no other', async () => {
    const w = world();
    const hold: { release?: () => void } = {};
    const gate = new Promise<void>(resolve => {
      hold.release = resolve;
    });
    const trust = new HooksTrust({
      notices: {
        raiseOrUpdate: async () => {
          w.state.armed = false;
          await gate;
        },
      },
      listed: { read: async () => new Set<string>(), write: async () => undefined, forget: async () => undefined },
      journal: type => void w.journal.push(type),
      armed: () => w.state.armed,
      nowMs: () => DAY,
    });
    const look = trust.look([screen('f1', 'work'), screen('f2', 'home')]);
    hold.release?.();
    should(await look).eql(['f1']);
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should leave a ferret a person drives on its screen, and raise for its login all the same', async () => {
    const w = world();
    should(await w.trust.look([screen('mine', 'work', false)])).eql([]);
    should(w.raised).have.length(1);
  });

  it('should ask nothing, and decline nothing, for a ferret whose login is unknown', async () => {
    const w = world();
    should(await w.trust.look([screen('a', undefined), screen('b', '')])).eql([]);
    should(w.raised).eql([]);
  });

  it('should look one at a time, in the order asked', async () => {
    const w = world();
    await Promise.all([w.trust.look([screen('f1', 'work')]), w.trust.look([screen('f1', 'work')])]);
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });
});

describe('the dialog look and the review screen', () => {
  const dialog = (sessionId: string, kind: string): WatchedDialog => ({
    sessionId,
    name: sessionId,
    dialog: { id: `${sessionId}-${kind}`, kind },
  });

  it('should leave Codex’s review screen to the hooks trust feature alone', () => {
    const inventory = { dialogs: [dialog('a', 'hooks-review'), dialog('b', 'update')], unreadable: ['c'] };
    should(apartFromHooksReview(inventory)).eql({ dialogs: [dialog('b', 'update')], unreadable: ['c'] });
  });
});

describe('the cooldown runs from the day the owner dismissed the notice', () => {
  const EARLY = Date.parse('2026-12-21T09:00:00.000Z');

  it('should NOT reopen on the day it was dismissed, though it was raised on an earlier day, and reopen on the day after', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    // Next Pacific day: dismissed before the first look of that day.
    w.clock.now += 24 * HOUR;
    w.standing.value = { open: false, closedAtMs: w.clock.now - HOUR };
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    w.clock.now += 2 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
    should(w.raised[1]?.members).eql(['work|2026-12-23']);
  });

  it('should reopen the day after a dismissal made on the very day it was raised', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.standing.value = { open: false, closedAtMs: w.clock.now + HOUR };
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should count the dismissal in Pacific time, never UTC', async () => {
    const w = world();
    w.clock.now = EARLY;
    await w.trust.look([screen('f1', 'work')]);
    // 02:00 UTC next day is still the SAME Pacific evening of the 21st.
    w.clock.now = Date.parse('2026-12-22T05:00:00.000Z');
    w.standing.value = { open: false, closedAtMs: Date.parse('2026-12-22T04:00:00.000Z') };
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
  });

  it('should keep to the day of the last raise when the close time is not known, or the notice was never raised', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now += 24 * HOUR;
    w.standing.value = { open: false };
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should keep to the day of the last raise when the port cannot say where the notice stands', async () => {
    const w = world({ withoutStanding: true });
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should raise nothing, say so, and still let the declined screen go when the standing cannot be read', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now += 24 * HOUR;
    w.standing.value = 'unreadable';
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    should(w.journal).eql(['warden.hooks_trust_asked', 'warden.hooks_trust_standing_unreadable']);
  });
});
