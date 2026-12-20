import { describe, it } from 'bun:test';
import should from 'should';
import { HooksTrust, hooksTrustAsk, hooksTrustRef } from '../../daemon/lib/hooks-trust.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';

function world(logins: Record<string, string | undefined | 'throw'>) {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const listedRefs = new Set<string>();
  const journal: string[] = [];
  const notices: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => {
      raised.push({ ref, request, members });
      listedRefs.add(ref);
    },
    resolve: async ref => {
      resolved.push(ref);
      listedRefs.delete(ref);
    },
  };
  const listed: ListedNoticesStore = {
    read: async ref => new Set(listedRefs.has(ref) ? ['x'] : []),
    write: async () => undefined,
    forget: async () => undefined,
  };
  const trust = new HooksTrust({
    loginOf: async ferret => {
      const login = logins[ferret];
      if (login === 'throw') throw new Error('unreadable');
      return login;
    },
    notices,
    listed,
    journal: type => void journal.push(type),
  });
  return { trust, raised, resolved, journal };
}

describe('the ask about Codex trusting Ferretry’s hooks', () => {
  it('should raise ONE ask for the login, naming where to press, and say the yes counts for the whole login', async () => {
    const w = world({ f1: 'work' });
    await w.trust.seen('f1');
    should(w.raised.length).equal(1);
    const [ask] = w.raised;
    should(ask?.ref).equal('warden:hooks-trust:work');
    should(ask?.members).eql(['work']);
    should(ask?.request.howToResolve).match(/Hooks need review/u);
    should(ask?.request.howToResolve).match(/press 2/u);
    should(ask?.request.why).match(/every Codex ferret on this login/u);
    should(ask?.request.notice).be.true();
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should ask nothing for a ferret whose login is unknown or cannot be read', async () => {
    const w = world({ a: undefined, b: '', c: 'throw' });
    await w.trust.seen('a');
    await w.trust.seen('b');
    await w.trust.seen('c');
    await w.trust.seen('missing');
    should(w.raised).eql([]);
  });

  it('should close by itself when a hook report of that login arrives', async () => {
    const w = world({ f1: 'work', f2: 'work' });
    await w.trust.seen('f1');
    await w.trust.reported('f2');
    should(w.resolved).eql(['warden:hooks-trust:work']);
    should(w.journal).eql(['warden.hooks_trust_asked', 'warden.hooks_trust_closed']);
  });

  it('should do nothing for a report of a login that was never asked, or whose login is unknown', async () => {
    const w = world({ f1: 'work', f2: undefined, f3: 'throw' });
    await w.trust.reported('f1');
    await w.trust.reported('f2');
    await w.trust.reported('f3');
    should(w.resolved).eql([]);
  });

  it('should spell a login outside the key alphabet with underscores, and write the login into the words', () => {
    should(hooksTrustRef('a b/c')).equal('warden:hooks-trust:a_b_c');
    should(hooksTrustAsk('me@x').title).match(/me@x/u);
  });
});
