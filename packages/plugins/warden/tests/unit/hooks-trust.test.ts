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

function world() {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const journal: string[] = [];
  const fail = { raise: false, resolve: false, write: false };
  let asked: string[] = [];
  const notices: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => {
      if (fail.raise) throw new Error('the agenda refused');
      raised.push({ ref, request, members });
    },
    resolve: async ref => {
      if (fail.resolve) throw new Error('the agenda refused');
      resolved.push(ref);
    },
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
  const trust = new HooksTrust({ notices, listed, journal: type => void journal.push(type), armed: () => state.armed });
  return { trust, raised, resolved, journal, fail, state, asked: () => asked };
}

const screen = (ferret: string, login: string | undefined, autonomous = true): HooksScreen => ({
  ferret,
  login,
  autonomous,
});

describe('the ask about Codex trusting Ferretry’s hooks', () => {
  it('should raise ONE ask for the login and let the autonomous ferret’s screen be declined once it stands', async () => {
    const w = world();
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    const [ask] = w.raised;
    should(ask?.ref).equal('warden:hooks-trust:work');
    should(ask?.members).eql(['work']);
    should(ask?.request.howToResolve).match(/press 2/u);
    should(ask?.request.notice).be.true();
    should(w.asked()).eql(['work']);
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should say the yes counts for that one Codex session, and to read the hooks first', () => {
    const ask = hooksTrustAsk('me@x');
    should(ask.why).match(/that one Codex session only/u);
    should(ask.why).not.match(/every Codex ferret on this login/u);
    should(ask.why).match(/Look at the hooks Codex shows before you trust them/u);
    should(ask.howToResolve).match(/read the hooks it lists/u);
    should(ask.title).match(/me@x/u);
    should(hooksTrustRef('a b/c')).equal('warden:hooks-trust:a_b_c');
  });

  it('should keep the ask open while ANY ferret of the login still shows the screen, and ask only once', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work'), screen('f2', 'work')]);
    await w.trust.look([screen('f2', 'work')]);
    should(w.raised).have.length(1);
    should(w.resolved).eql([]);
  });

  it('should close the ask when no ferret of the login shows the screen, and ask again if it comes back', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    await w.trust.look([]);
    should(w.resolved).eql(['warden:hooks-trust:work']);
    should(w.asked()).eql([]);
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
    should(w.journal).eql(['warden.hooks_trust_asked', 'warden.hooks_trust_closed', 'warden.hooks_trust_asked']);
  });

  it('should NOT let a screen be declined when the ask could not be raised, and try again at the next look', async () => {
    const w = world();
    w.fail.raise = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.journal).eql(['warden.hooks_trust_ask_failed']);
    w.fail.raise = false;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
  });

  it('should NOT let a screen be declined when the ask was raised but not recorded', async () => {
    const w = world();
    w.fail.write = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
  });

  it('should keep an ask it could not close, and try again at the next look', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.fail.resolve = true;
    await w.trust.look([]);
    should(w.asked()).eql(['work']);
    should(w.journal.at(-1)).equal('warden.hooks_trust_close_failed');
    w.fail.resolve = false;
    await w.trust.look([]);
    should(w.resolved).eql(['warden:hooks-trust:work']);
  });

  it('should write nothing new once disarming has started: no ask, no close', async () => {
    const w = world();
    w.state.armed = false;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.raised).eql([]);
    w.state.armed = true;
    await w.trust.look([screen('f1', 'work')]);
    w.state.armed = false;
    await w.trust.look([]);
    should(w.resolved).eql([]);
  });

  it('should leave a ferret a person drives on its screen, and ask for its login all the same', async () => {
    const w = world();
    should(await w.trust.look([screen('mine', 'work', false)])).eql([]);
    should(w.raised).have.length(1);
  });

  it('should ask nothing, and decline nothing, for a ferret whose login is unknown', async () => {
    const w = world();
    should(await w.trust.look([screen('a', undefined), screen('b', '')])).eql([]);
    should(w.raised).eql([]);
  });

  it('should raise and close one at a time, in the order they were asked', async () => {
    const w = world();
    await Promise.all([w.trust.look([screen('f1', 'work')]), w.trust.look([]), w.trust.look([screen('f1', 'work')])]);
    should(w.journal).eql(['warden.hooks_trust_asked', 'warden.hooks_trust_closed', 'warden.hooks_trust_asked']);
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
