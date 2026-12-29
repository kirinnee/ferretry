import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserIdentityGuide, BrowserLoginFacts, BrowserRecoveryAct } from '../../../contract/port.ts';
import { loginEvidenceSource, recogniseLogin } from '../../../daemon/challenges/recognise.ts';
import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import {
  LoginRecovery,
  type LoginRecoveryPorts,
  type Outcome,
  type RecoveryRaised,
} from '../../../daemon/tools/recovery.ts';
import { RecoveryPage, type RecoveryBrowser, type RecoveryControl } from '../../../daemon/tools/recovery-page.ts';

/**
 * A PAGE THAT OPENS ON A LOGIN IS SIGNED BACK IN BY WHAT ACCOUNTS SAYS (W-124 U7): Browsers' half. Pages and the guide are
 * fakes; the real Chrome journey is `accounts/tests/integration/daemon/identity-recovery-chrome.test.ts`.
 */

const facts = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  url: `https://${host}/home`,
  login: false,
  chooser: false,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});
const control = { guard: () => undefined, handOver: async () => undefined };
const runner: LoginRecoveryPorts['act'] = async (_target, _op, work) => ({ ok: true, value: await work({} as never) });
const asked = { sessionId: 's1', page: 'site', identity: 'work', from: 'site.example', origin: 'https://site.example' };

/** A world of pages: each step of the guide moves to the next page; the guide answers from `script`. */
function world(
  pages: readonly BrowserLoginFacts[],
  script: readonly BrowserRecoveryAct[],
  readFailures = 0,
  profile: string | null = 'work',
  options: {
    /** What the identity observer says: signed in (default) or not. */
    readonly signedIn?: boolean;
    /** The sign-in root Accounts names, by site. */
    readonly roots?: Readonly<Record<string, string>>;
    /** Whether the profile's turn is still ours, read at each question. */
    readonly live?: () => boolean;
    /**
     * A real "signed in" mark instead of the `signedIn` stub: made at this instant (ms) before the recovery began, cleared by
     * `walled`, honoured by `since` like the identity observer does. `noSince`/`noWalled` switch one guard off.
     */
    readonly mark?: { readonly at: number; readonly noSince?: boolean; readonly noWalled?: boolean };
  } = {},
) {
  const seen: string[] = [];
  const turns: string[] = [];
  const logged: string[] = [];
  let at = 0;
  const raised: unknown[] = [];
  const handed: string[] = [];
  const walled: string[] = [];
  const since: number[] = [];
  let marked = options.mark !== undefined;
  const lifetime = new PageLifetime();
  let reads = 0;
  const guide: BrowserIdentityGuide = {
    identityFor: async () => ({ none: true }),
    names: async () => ['gee'],
    beginSignIn: async () => {
      turns.push('begin');
      return { release: () => void turns.push('release'), live: options.live ?? (() => true) };
    },
    root: async ask => options.roots?.[ask.from],
    signedIn: async ask => {
      since.push(ask.since);
      return options.mark === undefined
        ? options.signedIn !== false
        : marked && (options.mark.noSince === true || options.mark.at >= ask.since);
    },
    ...(options.mark?.noWalled === true
      ? {}
      : {
          walled: async (ask: { readonly page: string }) => {
            walled.push(ask.page);
            marked = false;
          },
        }),
    signedBack: async ask => void logged.push(ask.host),
    next: async ask => {
      const act = script[Math.min(at, script.length - 1)] as BrowserRecoveryAct;
      if (ask.probe !== true) seen.push(JSON.stringify(act));
      return act;
    },
  };
  const ports = (
    raise: (
      ferret: string,
      card: Parameters<LoginRecoveryPorts['raise']>[1],
    ) => Promise<RecoveryRaised | RecoveryRaised['outcome']>,
  ): LoginRecoveryPorts => ({
    guide: () => guide,
    act: runner,
    browser: {
      pageLifetime: () => lifetime,
      status: async () =>
        ({
          state: 'running',
          pages: ['site', 'one', 'two', 'three'].map(id => ({ id, identity: 'work' })),
        }) as never,
      actOnPage: async (_s, _k, action, guard) => {
        if (action.action === 'read' && ++reads <= readFailures) throw new Error('navigation not settled');
        const current = pages[Math.min(at, pages.length - 1)] as BrowserLoginFacts;
        const after = await guard?.({
          document: async () => String(at),
          origin: async () => 'https://site.example',
          host: async () => current.host,
          login: async () => current,
        });
        if (action.action === 'click') {
          seen.push(JSON.stringify(action));
          at += 1;
        }
        await after?.({ document: async () => String(at) });
        return {} as never;
      },
    },
    raise: async (ferret, card) => {
      raised.push(card);
      at += 1;
      const out = await raise(ferret, card);
      return typeof out === 'string' ? { outcome: out, settled: Promise.resolve('refused' as const) } : out;
    },
    sleep: async () => undefined,
    nowMs: () => 1000,
    profileOf: async () => profile ?? undefined,
  });
  return {
    ports,
    walled,
    since,
    turns,
    logged,
    advance: () => {
      at += 1;
    },
    reads: () => reads,
    seen,
    raised,
    handed,
    control: { ...control, lifetime, handOver: async () => void handed.push('owner') },
  };
}

describe('the recovery loop of a page that opened on a login', () => {
  it('should retry a guarded read during navigation and never reuse stale facts', async () => {
    const { ports, control, reads } = world([facts('site.example')], [{ do: 'none' }], 2);
    should(await new LoginRecovery(ports(async () => 'refused')).recover(asked, control)).equal(undefined);
    should(reads()).equal(3);
  });
  it('should press what the guide names, then raise the Vault’s card for a login form, and say it is back in', async () => {
    const { ports, seen, raised, control } = world(
      [
        facts('site.example', { buttons: [{ selector: 'a', label: 'Sign in', host: 'idp.example' }] }),
        facts('idp.example', {
          url: 'https://idp.example/login',
          login: true,
          passwordForm: true,
          fields: [
            { selector: 'input:nth-of-type(1)', role: 'username' },
            { selector: 'input:nth-of-type(2)', role: 'password' },
          ],
        }),
        facts('site.example'),
      ],
      [
        { do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true },
        { do: 'raise', signIn: 'si_1' },
        { do: 'none' },
      ],
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('signed back in');
    should(seen[1]).equal('{"action":"click","selector":"a"}');
    should(raised).have.length(1);
    should(raised[0]).match({
      target: { kind: 'page', key: 'site' },
      secretHint: 'si_1',
      fields: [
        { id: 'username', sensitivity: 'plain', element: { kind: 'selector', selector: 'input:nth-of-type(1)' } },
        { id: 'password', sensitivity: 'secret', element: { kind: 'selector', selector: 'input:nth-of-type(2)' } },
      ],
    });
  });

  it('should tell where the page is after each of its own reads, so a trail through the provider is seen', async () => {
    const { ports, control } = world(
      [
        facts('site.example', { buttons: [{ selector: 'a', label: 'Sign in', host: 'idp.example' }] }),
        facts('idp.example', { url: 'https://idp.example/login', login: true, passwordForm: true }),
        facts('site.example'),
      ],
      [
        { do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true },
        { do: 'none' },
        { do: 'none' },
      ],
    );
    const landed: string[] = [];
    const wired: LoginRecoveryPorts = {
      ...ports(async () => 'filled'),
      landed: (page, url, lifetime) =>
        void landed.push(`${page} ${new URL(url).host} ${lifetime === control.lifetime?.id}`),
    };

    await new LoginRecovery(wired).recover(asked, control);

    should(landed[0]).equal('site site.example true');
    should(landed.some(each => each.startsWith('site idp.example'))).equal(true);
    should(landed.every(each => each.endsWith('true'))).equal(true);
  });

  it('should stop at the owner’s card when no standing rule covers the login, and type nothing', async () => {
    const { ports, control } = world(
      [facts('idp.example', { passwordForm: true, fields: [{ selector: 'input', role: 'password' }] })],
      [{ do: 'raise', signIn: 'si_1' }],
    );

    const said = await new LoginRecovery(ports(async () => 'asked')).recover(asked, control);

    should(said).containEql('No standing rule covers it');
    should(said).containEql('Nothing was typed');
  });

  it('should hand the page to the owner for a passkey, and press and raise nothing', async () => {
    const { ports, seen, raised, handed, control } = world(
      [facts('idp.example', { verify: true })],
      [{ do: 'hand-over' }],
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('passkey or to verify it is you');
    should(seen).eql(['{"do":"hand-over"}']);
    should(raised).eql([]);
    should(handed).eql(['owner']);
  });

  it('should refuse an actual landing outside the provider origin or authentication page before raising or clicking again', async () => {
    for (const landing of [facts('evil.example'), facts('idp.example')]) {
      const { ports, raised, seen, control } = world(
        [facts('site.example'), landing],
        [
          { do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true },
          { do: 'raise', signIn: 'si_1' },
        ],
      );
      const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);
      should(said).containEql('outside the authorized sign-in destination');
      should(raised).eql([]);
      should(seen).have.length(2);
    }
  });

  it('should say nothing when the page shows no login the guide acts on', async () => {
    const { ports, control } = world([facts('site.example')], [{ do: 'none' }]);

    should(await new LoginRecovery(ports(async () => 'filled')).recover(asked, control)).equal(undefined);
  });

  it('should stop when the page does not change after a step, instead of pressing the same thing again', async () => {
    const same = facts('idp.example', { buttons: [{ selector: 'b', label: 'Continue', mentions: [0] }] });
    const { ports, control } = world(
      [same, same, same],
      [{ do: 'click', selector: 'b', origins: ['https://idp.example'], provider: false }],
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('the page did not change');
  });
});

const wall = (over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts =>
  facts('site.example', { login: true, passwordForm: true, fields: [{ selector: 'p', role: 'password' }], ...over });
const askedBy = (page: string, from = 'site.example') => ({
  ...asked,
  page,
  from,
  origin: `https://${from}`,
});
const later = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));
const deferred = (): { promise: Promise<Outcome>; open: (outcome?: Outcome) => void } => {
  let open: (outcome?: Outcome) => void = () => undefined;
  return { promise: new Promise<Outcome>(resolve => (open = (outcome = 'answered') => resolve(outcome))), open };
};

describe('only the live shared profile heals', () => {
  it('should do nothing for an incognito or throwaway page, whatever its page id says', async () => {
    const { ports, control, raised, turns, seen } = world([wall()], [{ do: 'raise', signIn: 'si_1' }], 0, null);

    should(await new LoginRecovery(ports(async () => 'filled')).recover(asked, control)).equal(undefined);

    should(raised).eql([]);
    should(turns).eql([]);
    should(seen).eql([]);
  });

  it('should do nothing when the page’s profile is not the identity that holds the site', async () => {
    const { ports, control, raised, turns } = world([wall()], [{ do: 'raise', signIn: 'si_1' }], 0, 'other');

    should(await new LoginRecovery(ports(async () => 'filled')).recover(asked, control)).equal(undefined);

    should(raised).eql([]);
    should(turns).eql([]);
  });
});

describe('one recovery, one owner request', () => {
  it('should coalesce overlapping recoveries on one profile and sign-in root, and tell a later act one is under way', async () => {
    const owner = deferred();
    const { ports, control, raised, turns } = world([wall()], [{ do: 'raise', signIn: 'si_1' }]);
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: owner.promise })));

    const [first, second] = await Promise.all([
      recovery.recover(askedBy('one'), control),
      recovery.recover(askedBy('two'), control),
    ]);
    const third = await recovery.recover(askedBy('three'), control);

    should(first).containEql('owner has an input request');
    should(second).equal(undefined);
    should(third).containEql('already under way');
    should(raised).have.length(1);
    should(turns).eql(['begin']);
    owner.open();
    await later();
    should(turns).eql(['begin', 'release']);
  });

  it('should not raise again when the owner refuses, even for a recovery queued behind it', async () => {
    const owner = deferred();
    const { ports, control, raised, turns, logged } = world([wall(), wall()], [{ do: 'raise', signIn: 'si_1' }]);
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: owner.promise })));

    await recovery.recover(askedBy('one'), control);
    should(await recovery.recover(askedBy('two'), control)).containEql('already under way');
    owner.open('refused');
    await later();

    should(raised).have.length(1);
    should(turns).eql(['begin', 'release']);
    should(logged).eql([]);
  });

  it('should run ONE recovery for two sites under one provider root, and ask the owner once', async () => {
    const owner = deferred();
    const { ports, control, raised, turns } = world([wall()], [{ do: 'raise', signIn: 'si_1' }], 0, 'work', {
      roots: { 'site.example': 'si_idp', 'other.example': 'si_idp' },
    });
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: owner.promise })));

    await recovery.recover(askedBy('one'), control);
    const second = await recovery.recover(askedBy('two', 'other.example'), control);

    should(second).containEql('already under way');
    should(raised).have.length(1);
    should(turns).eql(['begin']);
    owner.open('refused');
    await later();
    should(turns).eql(['begin', 'release']);
  });

  it('should keep two sites with different roots apart', async () => {
    const owner = deferred();
    const { ports, control, raised } = world([wall()], [{ do: 'raise', signIn: 'si_1' }], 0, 'work', {
      roots: { 'site.example': 'si_a', 'other.example': 'si_b' },
    });
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: owner.promise })));

    await recovery.recover(askedBy('one'), control);
    const second = await recovery.recover(askedBy('two', 'other.example'), control);

    should(second).not.containEql('already under way');
    should(raised.length).be.above(0);
    owner.open('refused');
    await later();
  });

  it('should hand a second step that needs the owner over, never raising a second unlinked request', async () => {
    const card = deferred();
    const handedBack = deferred();
    const code = wall({ fields: [{ selector: 'c', role: 'code' }] });
    const { ports, control, raised, turns, logged, handed, advance } = world(
      [wall(), code, facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );
    // Every raise would wait for the owner: the second one must not be made.
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: card.promise })));
    const withBack = { ...control, handOver: async () => (handed.push('owner'), { handedBack: handedBack.promise }) };

    should(await recovery.recover(asked, withBack)).containEql('owner has an input request');
    card.open();
    await later();

    should(raised).have.length(1);
    should(handed).eql(['owner']);
    should(turns).eql(['begin']);
    advance();
    handedBack.open();
    await later();
    should(turns).eql(['begin', 'release']);
    should(logged).eql(['site.example']);
  });

  it('should stop, not hand over twice, when a third step needs the owner', async () => {
    const card = deferred();
    const handedBack = deferred();
    const code = wall({ fields: [{ selector: 'c', role: 'code' }] });
    const { ports, control, raised, handed, turns } = world(
      [wall(), code, wall({ fields: [{ selector: 'd', role: 'code' }] })],
      [{ do: 'raise', signIn: 'si_1' }],
    );
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: card.promise })));

    await recovery.recover(asked, {
      ...control,
      handOver: async () => (handed.push('owner'), { handedBack: handedBack.promise }),
    });
    card.open();
    await later();
    handedBack.open();
    await later();

    should(raised).have.length(1);
    should(handed).eql(['owner']);
    should(turns).eql(['begin', 'release']);
  });
});

describe('a resumed recovery holds a valid profile turn and treats a timeout as a timeout', () => {
  it('should press and raise nothing once the turn ended while the owner was answering', async () => {
    const card = deferred();
    let ours = true;
    const { ports, control, raised, turns, logged, seen } = world(
      [wall(), wall()],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
      0,
      'work',
      { live: () => ours },
    );
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: card.promise })));

    await recovery.recover(asked, control);
    const before = seen.length;
    ours = false;
    card.open();
    await later();

    should(raised).have.length(1);
    should(seen).have.length(before);
    should(logged).eql([]);
    should(turns).eql(['begin', 'release']);
  });

  it('should not start a step under a turn that was already gone', async () => {
    const { ports, control, raised, seen } = world([wall()], [{ do: 'raise', signIn: 'si_1' }], 0, 'work', {
      live: () => false,
    });

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('turn on this browser profile ended');
    should(raised).eql([]);
    should(seen).eql([]);
  });

  it('should stop at a polling timeout: it is not the owner’s answer, so nothing advances or is logged', async () => {
    const card = deferred();
    const { ports, control, raised, logged, turns, reads } = world(
      [wall(), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: card.promise })));

    await recovery.recover(asked, control);
    const before = reads();
    card.open('timeout');
    await later();

    should(reads()).equal(before);
    should(raised).have.length(1);
    should(logged).eql([]);
    should(turns).eql(['begin', 'release']);
  });
});

describe('only a verified sign-in is logged', () => {
  it('should log the sign-back-in once the owner has answered and the live page shows the wall gone', async () => {
    const owner = deferred();
    const { ports, control, logged } = world(
      [wall(), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: owner.promise })));

    await recovery.recover(asked, control);
    should(logged).eql([]);
    owner.open();
    await later();

    should(logged).eql(['site.example']);
  });

  it('should log the sign-back-in after a hand-over comes back to a signed-in page, and not before', async () => {
    const handedBack = deferred();
    const { ports, control, logged, advance } = world(
      [facts('site.example', { login: true, verify: true }), facts('site.example')],
      [{ do: 'hand-over' }, { do: 'none' }],
    );
    const recovery = new LoginRecovery(ports(async () => 'filled'));

    const said = await recovery.recover(asked, {
      ...control,
      handOver: async () => ({ handedBack: handedBack.promise }),
    });
    should(said).containEql('passkey or to verify it is you');
    should(logged).eql([]);
    advance();
    handedBack.open();
    await later();

    should(logged).eql(['site.example']);
  });

  it('should log nothing for a same-site wall that shows no field and no recognised next action', async () => {
    const stuck = facts('site.example', { login: true });
    const { ports, control, logged } = world(
      [facts('site.example', { buttons: [{ selector: 'b', label: 'Continue' }] }), stuck],
      [{ do: 'click', selector: 'b', origins: ['https://site.example'], provider: false }, { do: 'none' }],
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('Read the page');
    should(logged).eql([]);
  });

  it('should hand a page over, naming the missing approval, when Accounts says no approval covers the press', async () => {
    const { ports, control, handed, seen } = world([wall()], [{ do: 'hand-over', because: 'authority' }]);

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('no approval the owner already gave covers');
    should(handed).eql(['owner']);
    should(seen).eql(['{"do":"hand-over","because":"authority"}']);
  });
});

describe('a recovery decision bound to its queued page action', () => {
  function queuedPage() {
    const state = {
      lifetime: new PageLifetime(),
      document: 'd1',
      identity: 'work',
      taken: false,
      replaceDuringRead: false,
      protection: undefined as (() => void) | undefined,
      during: undefined as 'live' | 'document' | 'host' | 'login' | undefined,
      facts: facts('site.example'),
    };
    const clicks: string[] = [];
    const browser: RecoveryBrowser = {
      pageLifetime: () => state.lifetime,
      status: async () => {
        if (state.during === 'live') state.taken = true;
        return { pages: [{ id: 'site-id', identity: state.identity }] } as never;
      },
      actOnPage: async (_session, key, action, guard) => {
        should(key).equal('site-id');
        const page = {
          document: async () => {
            if (state.during === 'document') state.taken = true;
            return state.document;
          },
          host: async () => {
            if (state.during === 'host') state.taken = true;
            return state.facts.host;
          },
          login: async () => {
            if (state.during === 'login') state.taken = true;
            if (state.replaceDuringRead) state.document = 'replacement';
            return state.facts;
          },
        };
        const after = await guard?.(page);
        if (action.action === 'click') clicks.push(action.selector ?? '');
        await after?.(page);
        return {} as never;
      },
    };
    const control: RecoveryControl = {
      lifetime: state.lifetime,
      guard: (_selector, revalidate) => async page => {
        state.protection?.();
        await revalidate?.(page);
        if (state.taken) throw new Error('owner takeover');
      },
      handOver: async () => undefined,
    };
    const page = new RecoveryPage(browser, runner, { ...asked, page: 'site-id' }, control);
    return { state, clicks, page };
  }

  it('should press nothing when takeover lands during the final live, document, host or login re-read', async () => {
    for (const during of ['live', 'document', 'host', 'login'] as const) {
      const { state, clicks, page } = queuedPage();
      const snapshot = await page.read(['gee']);
      if (snapshot === undefined) throw new Error('expected live login evidence');
      state.during = during;
      await should(
        page.click({ do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true }, snapshot),
      ).be.rejectedWith('owner takeover');
      should(clicks).eql([]);
    }
  });

  it('should discard facts when the document changes during their initial read', async () => {
    const { state, clicks, page } = queuedPage();
    state.replaceDuringRead = true;
    await should(page.read(['gee'])).be.rejectedWith('Sign-in recovery document changed during its read.');
    should(clicks).eql([]);
  });

  it('should press nothing when protection reads invalidate the recovery document', async () => {
    const { state, clicks, page } = queuedPage();
    const snapshot = await page.read(['gee']);
    if (snapshot === undefined) throw new Error('expected live login evidence');
    state.protection = () => {
      state.document = 'replacement';
    };
    await should(
      page.click({ do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true }, snapshot),
    ).be.rejectedWith('Sign-in recovery stopped: the page origin or document changed before the action.');
    should(clicks).eql([]);
  });

  it('should recheck takeover, lifetime, document, origin, identity and login evidence when the action runs', async () => {
    const changes: ((state: ReturnType<typeof queuedPage>['state']) => void)[] = [
      state => {
        state.taken = true;
      },
      state => {
        state.lifetime.end();
      },
      state => {
        state.lifetime = new PageLifetime();
      },
      state => {
        state.document = 'replacement';
      },
      state => {
        state.facts = facts('elsewhere.example');
      },
      state => {
        state.identity = 'home';
      },
      state => {
        state.facts = { ...state.facts, verify: true };
      },
    ];
    for (const change of changes) {
      const { state, clicks, page } = queuedPage();
      const snapshot = await page.read(['gee']);
      if (snapshot === undefined) throw new Error('expected live login evidence');
      change(state);
      await should(
        page.click({ do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true }, snapshot),
      ).be.rejected();
      should(clicks).eql([]);
    }
  });
});

describe('a sign-out healed at the login wall is never silent', () => {
  const back = (pages: BrowserLoginFacts[]) => world(pages, [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }]);
  const logging = (base: ReturnType<ReturnType<typeof world>['ports']>, told: unknown[], fail = false) => {
    const guide = {
      ...base.guide(),
      signedBack: async (ask: unknown) => {
        told.push(ask);
        if (fail) throw new Error('the log is full');
      },
    } as BrowserIdentityGuide;
    return { ...base, guide: () => guide };
  };
  const wall = facts('site.example', {
    login: true,
    passwordForm: true,
    fields: [{ selector: 'input', role: 'password' }],
  });

  it('should tell Accounts once the page is signed back in, naming the ferret, identity and site', async () => {
    const { ports, control } = back([wall, facts('site.example')]);
    const told: unknown[] = [];

    const said = await new LoginRecovery(
      logging(
        ports(async () => 'filled'),
        told,
      ),
    ).recover(asked, control);

    should(said).containEql('signed back in');
    should(said).not.containEql('security log');
    should(told).eql([{ ferret: 's1', identity: 'work', host: 'site.example' }]);
  });

  it('should say so when the log could not take it, and still say the page is back in', async () => {
    const { ports, control } = back([wall, facts('site.example')]);
    const told: unknown[] = [];

    const said = await new LoginRecovery(
      logging(
        ports(async () => 'filled'),
        told,
        true,
      ),
    ).recover(asked, control);

    should(said).containEql('signed back in');
    should(said).containEql('security log could not take a note');
  });

  it('should log nothing for a page that needed nothing', async () => {
    const { ports, control } = world([facts('site.example')], [{ do: 'none' }]);
    const told: unknown[] = [];

    should(
      await new LoginRecovery(
        logging(
          ports(async () => 'refused'),
          told,
        ),
      ).recover(asked, control),
    ).equal(undefined);
    should(told).eql([]);
  });

  it('should not queue a second recovery on a page while the owner is still answering the first', async () => {
    const { ports, control } = back([wall, facts('site.example')]);
    const log: string[] = [];
    let done: () => void = () => undefined;
    const settled = new Promise<Outcome>(resolve => (done = () => resolve('answered')));
    const base = ports(async () => ({ outcome: 'asked', settled }));
    const guide = {
      ...base.guide(),
      beginSignIn: async () => (log.push('begin'), { release: () => void log.push('release') }),
    } as BrowserIdentityGuide;
    const recovery = new LoginRecovery({ ...base, guide: () => guide });

    await recovery.recover(asked, control);
    should(await recovery.recover(asked, control)).containEql('already under way');
    should(log).eql(['begin']);
    done();
    // The turn goes once the live page was read again after the owner's step, not at the instant the card settles.
    await later();
    should(log).eql(['begin', 'release']);
  });
});

describe('which identity a site is opened in, as the tools ask', () => {
  const answering = (
    answer: Awaited<ReturnType<BrowserIdentityGuide['identityFor']>>,
    secure?: LoginRecoveryPorts['secure'],
    asked: string[] = [],
  ) =>
    new LoginRecovery({
      ...(secure === undefined ? {} : { secure }),
      guide: () => ({
        identityFor: async host => {
          asked.push(host);
          return answer;
        },
        names: async () => [],
        next: async () => ({ do: 'none' }),
      }),
      act: runner,
      browser: {
        pageLifetime: () => undefined,
        status: async () => ({ pages: [] }) as never,
        actOnPage: async () => ({}) as never,
      },
      raise: async () => ({ outcome: 'refused', settled: Promise.resolve('refused' as const) }),
      sleep: async () => undefined,
      nowMs: () => 1000,
      profileOf: async () => undefined,
    });

  it('never asks the graph or recovers a login for a secure ferret, whatever identity the call names', async () => {
    const asked: string[] = [];
    const recovery = answering({ identity: 'work' }, async id => id === 'secure', asked);
    const call = { url: 'http://code.example/path', identity: 'work' };

    should(await recovery.identityFor(call, 'secure')).equal(undefined);
    should(asked).eql([]);
    should((await recovery.identityFor(call, 'plain'))?.identity).equal('work');
    should(asked).eql(['code.example']);
  });

  it('fails closed when the secure setting cannot be read, and keeps an incognito page out of the graph too', async () => {
    const asked: string[] = [];
    const unreadable = answering(
      { identity: 'work' },
      async () => {
        throw new Error('the registry is unreadable');
      },
      asked,
    );
    should(await unreadable.identityFor({ url: 'http://code.example/' }, 's1')).equal(undefined);
    should(
      await answering({ identity: 'work' }, undefined, asked).identityFor(
        { url: 'http://code.example/', incognito: true },
        's1',
      ),
    ).equal(undefined);
    should(asked).eql([]);
  });

  it('should open in the identity the graph names when none is named, and recover there', async () => {
    const held = await answering({ identity: 'work' }).identityFor({ url: 'http://code.example/path' });

    should(held?.identity).equal('work');
    should(held?.refused).equal(undefined);
  });

  it('should refuse, naming the candidates, when several hold the site and none is named', async () => {
    const held = await answering({ ambiguous: ['home', 'work'] }).identityFor({ url: 'http://code.example/' });

    should(held?.refused).containEql('(home, work)');
  });

  it('should leave a named identity alone, and say nothing for a site the graph does not hold or a non-web address', async () => {
    should(
      await answering({ ambiguous: ['home', 'work'] }).identityFor({ url: 'http://code.example/', identity: 'work' }),
    ).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({ url: 'http://code.example/', identity: 'home' })).equal(
      undefined,
    );
    should(await answering({ none: true }).identityFor({ url: 'http://code.example/' })).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({ url: 'about:blank' })).equal(undefined);
    should(await answering({ identity: 'work' }).identityFor({})).equal(undefined);
  });
});

describe('what a page shows of its login (recogniseLogin)', () => {
  it('should read the fields, buttons and their hosts, and a host lower-cased', () => {
    const read = recogniseLogin({
      host: 'IDP.Example:8443',
      url: 'https://idp.example:8443/login',
      fields: [
        { selector: 'input:nth-of-type(1)', role: 'username' },
        { selector: 'input:nth-of-type(2)', role: 'password' },
        { selector: 'input:nth-of-type(3)', role: 'nonsense' },
      ],
      buttons: [{ selector: 'a:nth-of-type(1)', label: 'Sign in', host: 'idp.example', mentions: [0, 'x'] }],
      text: 'Welcome',
    });

    should(read).eql({
      host: 'idp.example:8443',
      url: 'https://idp.example:8443/login',
      login: true,
      chooser: true,
      passwordForm: true,
      step: { kind: 'unknown', why: 'no-step' },
      fields: [
        { selector: 'input:nth-of-type(1)', role: 'username' },
        { selector: 'input:nth-of-type(2)', role: 'password' },
      ],
      buttons: [
        {
          selector: 'a:nth-of-type(1)',
          label: 'Sign in',
          host: 'idp.example',
          mentions: [0],
          signIn: true,
          auth: false,
        },
      ],
      verify: false,
    });
  });

  it('should see a passkey or "verify it’s you" page, and read an answer it does not know as no page', () => {
    should(
      recogniseLogin({
        host: 'a.example',
        url: 'https://a.example/login',
        fields: [],
        buttons: [],
        text: 'Use your passkey to continue',
      })?.verify,
    ).equal(true);
    should(
      recogniseLogin({
        host: 'a.example',
        url: 'https://a.example/login',
        fields: [],
        buttons: [],
        text: 'Please verify it’s you',
      })?.verify,
    ).equal(true);
    should(recogniseLogin(null)).equal(undefined);
    should(recogniseLogin({ host: '', fields: [] })).equal(undefined);
    should(recogniseLogin('nonsense')).equal(undefined);
  });

  it('should carry the names Accounts asked about into the page’s own function, lower-cased and quoted', () => {
    should(loginEvidenceSource(['Gee "G"'])).containEql('["gee \\"g\\""]');
  });
});

describe('one login at a time per profile, in the recovery loop', () => {
  const lease = (log: string[], refused?: string) => async () => {
    log.push('begin');
    return refused === undefined ? { release: () => void log.push('release') } : { refused };
  };

  it('should take no turn for a page that needs nothing, and take it, then release it, for a login wall', async () => {
    const quiet = world([facts('site.example')], [{ do: 'none' }]);
    const quietLog: string[] = [];
    const quietBase = quiet.ports(async () => 'refused');
    const quietGuide = { ...quietBase.guide(), beginSignIn: lease(quietLog) } as BrowserIdentityGuide;
    await new LoginRecovery({ ...quietBase, guide: () => quietGuide }).recover(asked, quiet.control);
    should(quietLog).eql([]);
    should(quiet.reads()).equal(1);

    const wall = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }]);
    const log: string[] = [];
    const base = wall.ports(async () => 'filled');
    const guide = { ...base.guide(), beginSignIn: lease(log) } as BrowserIdentityGuide;
    await new LoginRecovery({ ...base, guide: () => guide }).recover(asked, wall.control);
    should(log).eql(['begin', 'release']);
  });

  it('should release the turn when the recovery throws', async () => {
    const { ports, control } = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }]);
    const log: string[] = [];
    const base = ports(async () => 'refused');
    const guide = {
      ...base.guide(),
      beginSignIn: lease(log),
      names: async () => {
        throw new Error('x');
      },
    } as BrowserIdentityGuide;
    const failing = {
      ...base,
      guide: () => guide,
      browser: { ...base.browser, status: async () => Promise.reject(new Error('gone')) },
    };

    await new LoginRecovery(failing as LoginRecoveryPorts).recover(asked, control).catch(() => undefined);

    should(log).eql(['begin', 'release']);
  });

  it('should type and press nothing, and tell why, when the turn is refused', async () => {
    const { ports, control, reads, raised } = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }]);
    const log: string[] = [];
    const base = ports(async () => 'filled');
    const guide = { ...base.guide(), beginSignIn: lease(log, 'Another sign-in is running.') } as BrowserIdentityGuide;

    const said = await new LoginRecovery({ ...base, guide: () => guide }).recover(asked, control);

    should(said).equal('Another sign-in is running.');
    should(reads()).equal(1); // the page was read only to see it shows a login wall; nothing after the refusal
    should(raised).have.length(0);
    should(log).eql(['begin']);
  });
});

describe('the profile turn is kept while the owner is the one acting', () => {
  /** A turn whose release the test watches; the settle promises are the test's to resolve. */
  const turned = (log: string[]) => ({
    begin: async () => (log.push('begin'), { release: () => void log.push('release') }),
  });
  const settle = () => {
    let done: () => void = () => undefined;
    const settled = new Promise<Outcome>(resolve => (done = () => resolve('answered')));
    return { settled, done };
  };
  const flush = async (): Promise<void> => await later();

  it('should keep the turn past a card that waits for the owner, and release it when the card settles', async () => {
    const { ports, control } = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }]);
    const log: string[] = [];
    const card = settle();
    const base = ports(async () => ({ outcome: 'asked', settled: card.settled }));
    const guide = { ...base.guide(), beginSignIn: turned(log).begin } as BrowserIdentityGuide;

    const said = await new LoginRecovery({ ...base, guide: () => guide }).recover(asked, control);
    await flush();

    should(said).containEql('input request');
    should(log).eql(['begin']);
    card.done();
    await flush();
    should(log).eql(['begin', 'release']);
  });

  it('should keep the turn while a handed-over page is with the owner, and release it when it is handed back', async () => {
    const { ports, control } = world([facts('site.example', { verify: true })], [{ do: 'hand-over' }]);
    const log: string[] = [];
    const back = settle();
    const base = ports(async () => 'filled');
    const guide = { ...base.guide(), beginSignIn: turned(log).begin } as BrowserIdentityGuide;

    const said = await new LoginRecovery({ ...base, guide: () => guide }).recover(asked, {
      ...control,
      handOver: async () => ({ handedBack: back.settled }),
    });
    await flush();

    should(said).containEql('handed to the owner');
    should(log).eql(['begin']);
    back.done();
    await flush();
    should(log).eql(['begin', 'release']);
  });

  it('should release the turn at once when the card was typed by a standing rule or refused', async () => {
    for (const outcome of ['filled', 'refused'] as const) {
      const { ports, control } = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }]);
      const log: string[] = [];
      const base = ports(async () => outcome);
      const guide = { ...base.guide(), beginSignIn: turned(log).begin } as BrowserIdentityGuide;

      await new LoginRecovery({ ...base, guide: () => guide }).recover(asked, control);
      await flush();

      should(log).eql(['begin', 'release']);
    }
  });
});

describe('two ferrets on one profile, with the owner answering the first one’s card', () => {
  /** A queue like Accounts' lock, with no timers: the second turn starts when the first releases. */
  function queue() {
    let holder: Promise<void> = Promise.resolve();
    return {
      begin: async () => {
        const before = holder;
        let release: () => void = () => undefined;
        holder = new Promise<void>(resolve => (release = resolve));
        await before;
        return { release };
      },
    };
  }

  it('should make the second sign-in wait while the owner’s card is open, then find the profile signed in', async () => {
    const turns = queue();
    const card = (() => {
      let done: () => void = () => undefined;
      return { settled: new Promise<Outcome>(resolve => (done = () => resolve('answered'))), done };
    })();
    // Ferret A: login wall, no standing rule, the owner's card is raised and stays open.
    const a = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }]);
    const aPorts = a.ports(async () => ({ outcome: 'asked', settled: card.settled }));
    const aGuide = { ...aPorts.guide(), beginSignIn: turns.begin } as BrowserIdentityGuide;
    await new LoginRecovery({ ...aPorts, guide: () => aGuide }).recover(asked, a.control);

    // Ferret B sees a login wall, so it queues; no second card is raised. Once it has its turn the page is signed in.
    const b = world([facts('site.example')], [{ do: 'none' }]);
    const bPorts = b.ports(async () => 'filled');
    let asks = 0;
    const bGuide = {
      ...bPorts.guide(),
      next: async () => (asks++ === 0 ? { do: 'raise', signIn: 'si_1' } : { do: 'none' }),
      beginSignIn: turns.begin,
    } as BrowserIdentityGuide;
    let bDone = false;
    const second = new LoginRecovery({ ...bPorts, guide: () => bGuide }).recover(asked, b.control).then(said => {
      bDone = true;
      return said;
    });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    should(bDone).equal(false);
    should(b.reads()).equal(1);
    should(b.raised).have.length(0);

    // The owner answers: the card settles, B takes its turn, reads the page again and finds it signed in.
    card.done();
    await second;
    should(bDone).equal(true);
    should(b.reads()).equal(2);
    should(asks).equal(2);
    should(b.raised).have.length(0);
  });

  it('should return at once, with no turn, for a page that needs nothing while the owner’s card is open', async () => {
    const turns = queue();
    const card = (() => {
      let done: () => void = () => undefined;
      return { settled: new Promise<Outcome>(resolve => (done = () => resolve('answered'))), done };
    })();
    const a = world([facts('site.example')], [{ do: 'raise', signIn: 'si_1' }]);
    const aPorts = a.ports(async () => ({ outcome: 'asked', settled: card.settled }));
    const aGuide = { ...aPorts.guide(), beginSignIn: turns.begin } as BrowserIdentityGuide;
    await new LoginRecovery({ ...aPorts, guide: () => aGuide }).recover(asked, a.control);

    // Ferret C: a held site that is already signed in. It must not call beginSignIn and must not wait.
    const c = world([facts('github.example')], [{ do: 'none' }]);
    const cPorts = c.ports(async () => 'filled');
    const begun: string[] = [];
    const cGuide = {
      ...cPorts.guide(),
      beginSignIn: async (...args: Parameters<typeof turns.begin>) => (begun.push('begin'), turns.begin(...args)),
    } as BrowserIdentityGuide;
    const said = await new LoginRecovery({ ...cPorts, guide: () => cGuide }).recover(asked, c.control);

    should(said).equal(undefined);
    should(begun).eql([]);
    should(c.raised).have.length(0);
    card.done();
  });
});

describe('the owner’s outcome is carried into the resumption', () => {
  const handedOver = () => deferred();
  const pages = [
    facts('site.example', {
      buttons: [{ selector: 'a', label: 'Sign in', host: 'idp.example' }],
    }),
    facts('idp.example', { url: 'https://idp.example/login', login: true, verify: true }),
    facts('site.example'),
  ];
  const script: BrowserRecoveryAct[] = [
    { do: 'click', selector: 'a', origins: ['https://idp.example'], provider: true },
    { do: 'hand-over' },
    { do: 'none' },
  ];

  it('should accept the return to the original site after a provider step the owner completed, and log it verified', async () => {
    const back = handedOver();
    const { ports, control, logged, advance } = world(pages, script);
    const recovery = new LoginRecovery(ports(async () => 'filled'));

    const said = await recovery.recover(asked, { ...control, handOver: async () => ({ handedBack: back.promise }) });
    should(said).containEql('passkey or to verify it is you');
    should(logged).eql([]);
    advance();
    back.open();
    await later();

    should(logged).eql(['site.example']);
  });

  it('should still refuse the first provider landing when it is the original site, before any owner step', async () => {
    const { ports, control, logged } = world([pages[0] as BrowserLoginFacts, pages[2] as BrowserLoginFacts], script);

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('outside the authorized sign-in destination');
    should(logged).eql([]);
  });

  it('should log nothing after a refusal, even when the page later shows the original host with no login', async () => {
    const card = deferred();
    const { ports, control, logged, advance } = world(
      [wall(), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );
    const recovery = new LoginRecovery(ports(async () => ({ outcome: 'asked', settled: card.promise })));

    await recovery.recover(asked, control);
    advance();
    card.open('refused');
    await later();

    should(logged).eql([]);
  });

  it('should log nothing when the page shows no login control but the identity observer did not see it signed in', async () => {
    const { ports, control, logged } = world(
      [wall(), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
      0,
      'work',
      { signedIn: false },
    );

    const said = await new LoginRecovery(ports(async () => 'filled')).recover(asked, control);

    should(said).containEql('could not confirm you are signed in');
    should(logged).eql([]);
  });

  it('should log nothing when Accounts offers no way to verify a sign-in', async () => {
    const { ports, control, logged } = world(
      [wall(), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, { do: 'none' }],
    );
    const base = ports(async () => 'filled');
    const { signedIn: _drop, ...rest } = base.guide() as BrowserIdentityGuide;
    const said = await new LoginRecovery({ ...base, guide: () => rest }).recover(asked, control);

    should(said).containEql('could not confirm');
    should(logged).eql([]);
  });
});

describe('a "signed in" mark from before the sign-out cannot vouch for the sign-back-in', () => {
  // The mark was made at 500; this recovery began at 1000 (the `nowMs` of `world`). The owner hands the page back on a
  // clear page without ever signing in: nothing must be logged.
  const handBack = async (options: NonNullable<Parameters<typeof world>[4]>) => {
    const back = deferred();
    const w = world([wall(), facts('site.example')], [{ do: 'hand-over' }, { do: 'none' }], 0, 'work', options);
    const recovery = new LoginRecovery(w.ports(async () => 'filled'));
    await recovery.recover(asked, { ...w.control, handOver: async () => ({ handedBack: back.promise }) });
    w.advance();
    back.open();
    await later();
    return w;
  };

  it('should log nothing when the wall cleared the mark and the owner hands back to a clear page', async () => {
    const { logged, walled } = await handBack({ mark: { at: 500, noSince: true } });
    should(walled).eql(['site']);
    should(logged).eql([]);
  });

  it('should log nothing when only the recovery start guards it (a mark older than the recovery)', async () => {
    const { logged, since } = await handBack({ mark: { at: 500, noWalled: true } });
    should(since).containEql(1000);
    should(logged).eql([]);
  });

  it('should still log a mark this recovery produced', async () => {
    const { logged } = await handBack({ mark: { at: 1000, noWalled: true } });
    should(logged).eql(['site.example']);
  });
});

describe('a session that ran out: the whole sign-in as the Vault’s one request', () => {
  const form = (host = 'site.example') =>
    facts(host, {
      login: true,
      passwordForm: true,
      fields: [
        { selector: 'input:nth-of-type(1)', role: 'username' },
        { selector: 'input:nth-of-type(2)', role: 'password' },
      ],
    });
  const WHOLE: BrowserRecoveryAct = { do: 'raise', signIn: 'si_1', whole: true };
  const opened = (settled: Promise<'answered' | 'refused'>) => ({
    request: 'req-1',
    sentence: 'One request is open.',
    settled,
  });

  it('should open the Vault’s one request on the ferret’s own page, raise no card, lend its turn and release it once at the end', async () => {
    const w = world([form(), facts('site.example')], [WHOLE, { do: 'none' }]);
    const asks: { live: unknown; ferret: string; page: string; signIn: string; identity: string; origin: string }[] =
      [];
    let answer: (how: 'answered' | 'refused') => void = () => undefined;
    const settled = new Promise<'answered' | 'refused'>(resolve => {
      answer = resolve;
    });
    const recovery = new LoginRecovery({
      ...w.ports(async () => 'refused'),
      whole: async ask => {
        asks.push(ask as never);
        return opened(settled);
      },
    });
    let finished: () => void = () => undefined;
    const done = new Promise<void>(resolve => {
      finished = resolve;
    });
    const first = await recovery.signIn(asked, w.control, async () => finished());
    should(first).eql({ kind: 'waiting', say: 'One request is open.', request: 'req-1' });

    await new Promise(resolve => setTimeout(resolve, 5));
    should(w.raised).eql([]);
    should(w.turns).eql(['begin']);
    should(asks.map(({ live, ...rest }) => ({ ...rest, lent: typeof live }))).eql([
      {
        ferret: 's1',
        page: 'site',
        signIn: 'si_1',
        identity: 'work',
        origin: 'https://site.example',
        lent: 'function',
      },
    ]);
    // The owner pressed: the page is the site again, the recovery reads it and ends on the observer's proof.
    w.advance();
    answer('answered');
    await done;
    should(w.turns).eql(['begin', 'release']);
    should(w.logged).eql(['site.example']);
  });

  const stops: ReadonlyArray<readonly [string, 'refused' | Outcome]> = [
    ['stops it', 'refused'],
    ['lets it run out', 'timeout'],
  ];
  for (const [name, how] of stops)
    it(`should end the recovery, log nothing and give the turn back once when the owner ${name}`, async () => {
      const w = world([form(), facts('site.example')], [WHOLE, { do: 'none' }]);
      const recovery = new LoginRecovery({
        ...w.ports(async () => 'refused'),
        whole: async () => opened(Promise.resolve(how as 'refused')),
      });
      let over = 0;
      const first = await recovery.signIn(asked, w.control, async () => {
        over += 1;
      });
      await new Promise(resolve => setTimeout(resolve, 5));

      should(first.kind).equal('waiting');
      should(w.raised).eql([]);
      should(w.logged).eql([]);
      should(w.turns).eql(['begin', 'release']);
      should(over).equal(1);
    });

  it('should raise the card exactly as it always did when no run was opened, or the port fails, or the port is not there', async () => {
    for (const whole of [undefined, async () => undefined, async () => await Promise.reject(new Error('no vault'))]) {
      const w = world([form(), facts('site.example')], [WHOLE, { do: 'none' }]);
      const ports = w.ports(async () => 'refused');
      const recovery = new LoginRecovery(whole === undefined ? ports : { ...ports, whole: whole as never });

      const said = await recovery.recover(asked, w.control);

      should(w.raised).have.length(1);
      should(w.raised[0]).match({ target: { kind: 'page', key: 'site' }, secretHint: 'si_1' });
      should(said).containEql('the input request was refused');
    }
  });

  it('should not ask for a run in the machine’s own window, where the owner cleared the sign-ins', async () => {
    const w = world([form(), facts('site.example')], [WHOLE, { do: 'none' }]);
    const asks: unknown[] = [];
    const recovery = new LoginRecovery({
      ...w.ports(async () => 'refused'),
      whole: async ask => {
        asks.push(ask);
        return opened(Promise.resolve('answered'));
      },
    });

    await recovery.recover(
      { ...asked, cleared: { signIn: 'si_1', nodes: ['si_1'], hosts: { si_1: ['https://site.example'] } } },
      w.control,
    );

    should(asks).eql([]);
    should(w.raised).have.length(1);
  });

  it('should not ask for a run when the page is at another address than the one the ferret opened, and raise the card', async () => {
    const w = world([form('other.example'), facts('site.example')], [WHOLE, { do: 'none' }]);
    const asks: unknown[] = [];
    const recovery = new LoginRecovery({
      ...w.ports(async () => 'refused'),
      whole: async ask => {
        asks.push(ask);
        return opened(Promise.resolve('answered'));
      },
    });

    await recovery.recover(asked, w.control);

    should(asks).eql([]);
    should(w.raised).have.length(1);
  });

  it('should not ask for a run once the owner already has this recovery’s request: the page is handed over, never a second request', async () => {
    const w = world(
      [form(), form('site.example'), facts('site.example')],
      [{ do: 'raise', signIn: 'si_1' }, WHOLE, { do: 'none' }],
    );
    const asks: unknown[] = [];
    const recovery = new LoginRecovery({
      ...w.ports(async () => ({ outcome: 'asked', settled: Promise.resolve('answered' as const) })),
      whole: async ask => {
        asks.push(ask);
        return opened(Promise.resolve('answered'));
      },
    });

    await recovery.signIn(asked, w.control);
    await new Promise(resolve => setTimeout(resolve, 5));

    should(asks).eql([]);
    should(w.raised).have.length(1);
  });

  it('should keep two ferrets on one profile and site to one request: the second is told one is under way and opens nothing', async () => {
    const w = world([form(), facts('site.example')], [WHOLE, { do: 'none' }]);
    const asks: unknown[] = [];
    const recovery = new LoginRecovery({
      ...w.ports(async () => 'refused'),
      whole: async ask => {
        asks.push(ask);
        return opened(new Promise(() => undefined));
      },
    });

    const first = await recovery.signIn(asked, w.control);
    const second = await recovery.signIn({ ...asked, sessionId: 's2', page: 'other' }, w.control);

    should(first.kind).equal('waiting');
    should(second.kind).equal('stopped');
    should(second.say).containEql('already under way');
    should(asks).have.length(1);
    should(w.raised).eql([]);
  });
});
