import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { type AccountList, AccountListSchema, type IdentityLink, type Place } from '../../../contract/routes/index.ts';
import { SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, SignInResultSchema } from '../../../contract/sign-in-tool.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { CallCap } from '../../../daemon/lib/sign-in-tool/cap.ts';
import { type MachineSignInAnswer, SignInTool } from '../../../daemon/lib/sign-in-tool/service.ts';
import { signInWords } from '../../../daemon/lib/sign-in-tool/tool.ts';

/**
 * `sign_in` for a SAVED account as one request: the page is read first, and an Ask first password account is offered on the one
 * request the owner answers with one press. Every case where the new road does not hold is today's road, not one line different.
 * Made-up sites only.
 */

const AT = '2026-12-29T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, label: string, signIns: string[]) => ({
  kind: 'login',
  id,
  label,
  username: 'made.up@example.com',
  fields: { password: true },
  factors: [],
  signIns,
  createdAt: AT,
  updatedAt: AT,
});
const signIn = (n: number, accountId: string, place: Place, via?: string) => ({
  id: SI(n),
  account: accountId,
  place,
  method: via === undefined ? { kind: 'password' } : { kind: 'github', via },
  ...(via === undefined ? {} : { via: { account: { id: via, label: via }, signIn: SI(1) } }),
  createdAt: AT,
  updatedAt: AT,
});

const AUTH = 'AUTH_ONE';
const OTHER = 'AUTH_TWO';
const SOCIAL = 'SOCIAL';
const listing = (extra: { accounts?: unknown[]; signIns?: unknown[] } = {}): AccountList =>
  AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [account(AUTH, 'Auth one', [SI(1)]), account('PLAIN', 'Plain', [SI(5)]), ...(extra.accounts ?? [])],
    signIns: [
      signIn(1, AUTH, site('auth.example.com')),
      signIn(5, 'PLAIN', site('plain.example.com')),
      ...(extra.signIns ?? []),
    ],
  });

interface Options {
  readonly listing?: AccountList;
  readonly switches?: Record<string, AccountSwitch>;
  readonly strength?: 'app' | 'off' | 'passkey';
  readonly fresh?: (ask: { ferret: string; profile: string; url: string; signIn?: string }) => MachineSignInAnswer;
  readonly covered?: boolean;
  readonly links?: IdentityLink[];
  readonly noGate?: boolean;
  readonly cap?: number;
}

function world(options: Options = {}) {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const switches = options.switches ?? {};
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(view), view),
    strength: () => options.strength ?? 'app',
    switchOf: handle => switches[handle] ?? 'ask-first',
    nowMs: () => 1_000_000,
  });
  const seen = {
    fresh: [] as { ferret: string; profile: string; url: string; signIn?: string }[],
    machine: [] as { host: string }[],
    need: 0,
  };
  const tool = new SignInTool({
    accounts: { listing: async () => options.listing ?? listing() },
    // By default the sign-in was seen signed out here: the graph's route is the cleared one, so today's road is reachable.
    links: { links: async () => options.links ?? [out(5)] },
    choice: { of: async () => ({ defaults: {} }) as never },
    switchOf: handle => switches[handle] ?? 'ask-first',
    profileOf: async () => 'agent',
    need: async (ferret, chain) => {
      seen.need += 1;
      return await grants.need(ferret, chain);
    },
    cap: new CallCap(options.cap ?? SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, () => 1_000_000),
    machine: async ask => {
      seen.machine.push({ host: ask.host });
      return { status: 'signed-in' };
    },
    fresh: async ask => {
      seen.fresh.push(ask);
      return (options.fresh ?? (() => ({ status: 'waiting', request: 'req_one' })))(ask);
    },
    ...(options.noGate === true
      ? {}
      : {
          strength: () => options.strength ?? 'app',
          covered: (ferret, chain) => options.covered ?? grants.covers(ferret, chain),
        }),
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { tool, seen, open, grants };
}

/** Seen in the profile and signed out since: the route the machine would run (the heal case). */
const out = (n: number, identity = 'agent'): IdentityLink => ({
  signIn: SI(n),
  identity,
  seenAt: AT,
  lastSeenSignedOut: '2026-12-29T09:30:00.000Z',
  how: 'filled',
});
const live = (n: number, identity = 'agent'): IdentityLink => ({ signIn: SI(n), identity, seenAt: AT, how: 'filled' });

const ONE = { status: 'waiting', request: 'req_one', window: 'machine' };
const NO_STEP: MachineSignInAnswer = { status: 'stopped', why: 'No sign-in step here.', noStep: true };
const savedAt = (host: string): MachineSignInAnswer => ({ status: 'stopped', why: 'saved here', savedAt: host });

describe('a saved account on the one request', () => {
  it('should open the one request with that account when it is Ask first, strength app, and nothing covers it', async () => {
    const w = world();
    should(await w.tool.run('f1', { site: 'https://plain.example.com/login?next=1' })).eql(ONE);
    should(w.seen.fresh).eql([
      { ferret: 'f1', profile: 'agent', url: 'https://plain.example.com/login?next=1', signIn: SI(5) },
    ]);
    // No grant request was raised: the owner sees one request at most.
    should(w.seen.need).equal(0);
    should(w.open()).have.length(0);
  });

  it("should go on with today's road when the page shows no sign-in step, and ask once, never twice", async () => {
    const w = world({ fresh: () => NO_STEP });
    const answer = await w.tool.run('f1', { site: 'plain.example.com' });
    should(answer.status).equal('waiting');
    should((answer as { window?: string }).window).equal(undefined);
    should(w.seen.fresh).have.length(1);
    should(w.seen.need).equal(1);
    should(w.open()).have.length(1);
  });

  it("should go on with today's road when no window could be opened or the call failed", async () => {
    const stopped = world({ fresh: () => ({ status: 'stopped', why: 'no window' }) });
    should((await stopped.tool.run('f1', { site: 'plain.example.com' })).status).equal('waiting');
    should(stopped.seen.need).equal(1);
    const failed = new SignInTool({
      accounts: { listing: async () => listing() },
      links: { links: async () => [out(5)] },
      choice: { of: async () => ({ defaults: {} }) as never },
      switchOf: () => 'ask-first',
      profileOf: async () => 'agent',
      need: async () => ({ kind: 'unavailable', message: 'later' }),
      cap: new CallCap(10, 1000, () => 0),
      machine: async () => ({ status: 'stopped', why: 'x' }),
      fresh: async () => {
        throw new Error('down');
      },
      strength: () => 'app',
      covered: () => false,
    });
    should(await failed.run('f1', { site: 'plain.example.com' })).match({ status: 'stopped', step: 'request' });
  });

  it("should take today's road, not one line different, for Use automatically, Never, strength passkey or off, and a covering grant", async () => {
    const auto = world({ switches: { PLAIN: 'auto' }, links: [out(5)] });
    should((await auto.tool.run('f1', { site: 'plain.example.com' })).status).equal('signed-in');
    should(auto.seen.fresh).eql([]);
    should(auto.seen.machine).eql([{ host: 'plain.example.com' }]);

    const never = world({ switches: { PLAIN: 'never' } });
    should(await never.tool.run('f1', { site: 'plain.example.com' })).match({ status: 'stopped', step: 'switch' });
    should(never.seen.fresh).eql([]);

    for (const strength of ['passkey', 'off'] as const) {
      const w = world({ strength });
      await w.tool.run('f1', { site: 'plain.example.com' });
      should(w.seen.fresh).eql([]);
    }

    const covered = world({ covered: true });
    await covered.tool.run('f1', { site: 'plain.example.com' });
    should(covered.seen.fresh).eql([]);
    should(covered.seen.need).equal(1);
  });

  it('should not open the new road for two matching accounts, an SSO chain, or a Browsers with no such window', async () => {
    const two = world({
      listing: listing({
        accounts: [account(OTHER, 'Auth two', [SI(2)])],
        signIns: [signIn(2, OTHER, site('plain.example.com'))],
      }),
    });
    should(await two.tool.run('f1', { site: 'plain.example.com' })).match({ status: 'stopped', step: 'account' });
    should(two.seen.fresh).eql([]);

    const sso = world({
      listing: listing({
        accounts: [account(SOCIAL, 'Social', [SI(3)])],
        signIns: [signIn(3, SOCIAL, site('social.example.com'), AUTH)],
      }),
    });
    await sso.tool.run('f1', { site: 'social.example.com' });
    should(sso.seen.fresh).eql([]);

    const bare = world({ noGate: true });
    should((await bare.tool.run('f1', { site: 'plain.example.com' })).status).equal('waiting');
    should(bare.seen.fresh).eql([]);
    should(bare.seen.need).equal(1);
  });

  it("should not open it for an address that is not https, and keep today's road", async () => {
    const w = world();
    should((await w.tool.run('f1', { site: 'http://plain.example.com/login' })).status).equal('waiting');
    should(w.seen.fresh).eql([]);
    should(w.seen.need).equal(1);
  });
});

describe('a page that leads to the host where the account is saved', () => {
  const lead =
    (to: string) =>
    (ask: { url: string; signIn?: string }): MachineSignInAnswer =>
      ask.signIn === undefined && ask.url.startsWith('https://app.example.com')
        ? savedAt(to)
        : { status: 'waiting', request: 'req_one' };

  it("should run the call again as if the ferret named that host, and keep the ferret's own address for the one request", async () => {
    const w = world({ fresh: lead('auth.example.com') });
    should(await w.tool.run('f1', { site: 'https://app.example.com/start?x=1' })).eql(ONE);
    should(w.seen.fresh).eql([
      { ferret: 'f1', profile: 'agent', url: 'https://app.example.com/start?x=1' },
      { ferret: 'f1', profile: 'agent', url: 'https://app.example.com/start?x=1', signIn: SI(1) },
    ]);
    should(w.seen.need).equal(0);
  });

  it('should count as ONE call for the cap', async () => {
    const w = world({ fresh: lead('auth.example.com'), cap: 1 });
    should((await w.tool.run('f1', { site: 'https://app.example.com/start' })).status).equal('waiting');
    should(await w.tool.run('f1', { site: 'https://app.example.com/start' })).match({
      status: 'stopped',
      step: 'limit',
    });
  });

  it('should do exactly what sign_in on that host does for Use automatically, Never and two accounts', async () => {
    const auto = world({ fresh: lead('auth.example.com'), switches: { [AUTH]: 'auto' }, links: [out(1)] });
    should((await auto.tool.run('f1', { site: 'https://app.example.com/' })).status).equal('signed-in');
    should(auto.seen.machine).eql([{ host: 'auth.example.com' }]);
    should(auto.seen.fresh).have.length(1);

    const never = world({ fresh: lead('auth.example.com'), switches: { [AUTH]: 'never' } });
    should(await never.tool.run('f1', { site: 'https://app.example.com/' })).match({
      status: 'stopped',
      step: 'switch',
    });
    should(never.seen.fresh).have.length(1);

    const two = world({
      fresh: lead('auth.example.com'),
      listing: listing({
        accounts: [account(OTHER, 'Auth two', [SI(2)])],
        signIns: [signIn(2, OTHER, site('auth.example.com'))],
      }),
    });
    should(await two.tool.run('f1', { site: 'https://app.example.com/' })).match({
      status: 'stopped',
      step: 'account',
    });
    should(two.seen.fresh).have.length(1);
  });

  it('should stop at a second lead in the same call, never a circle', async () => {
    const w = world({ fresh: () => savedAt('auth.example.com') });
    const answer = await w.tool.run('f1', { site: 'https://app.example.com/start' });
    should(answer).match({ status: 'stopped', step: 'run' });
    // The first call to app, the second at the saved host\'s own account on the ferret\'s address: no third.
    should(w.seen.fresh).have.length(2);
  });

  it('should stop at a second lead when the first host has no saved account and the second does not either', async () => {
    const w = world({ fresh: () => savedAt('nowhere.example.com') });
    should(await w.tool.run('f1', { site: 'https://app.example.com/' })).match({ status: 'stopped', step: 'run' });
    should(w.seen.fresh).have.length(2);
  });

  it('should treat a start that IS the saved host as before: the new road at once', async () => {
    const w = world();
    should(await w.tool.run('f1', { site: 'https://auth.example.com/login' })).eql(ONE);
    should(w.seen.fresh).eql([
      { ferret: 'f1', profile: 'agent', url: 'https://auth.example.com/login', signIn: SI(1) },
    ]);
  });

  it('should follow a lead from a call host whose own account is Ask first, once', async () => {
    const w = world({
      fresh: ask =>
        ask.signIn === SI(5) && ask.url.startsWith('https://plain.example.com')
          ? savedAt('auth.example.com')
          : { status: 'waiting', request: 'req_one' },
    });
    should(await w.tool.run('f1', { site: 'https://plain.example.com/x' })).eql(ONE);
    should(w.seen.fresh.map(each => each.signIn)).eql([SI(5), SI(1)]);
    should(w.seen.fresh.map(each => each.url)).eql(['https://plain.example.com/x', 'https://plain.example.com/x']);
  });
});

describe('a live grant', () => {
  it('should be seen by the read that the new road asks, without raising or spending anything', async () => {
    const w = world();
    const chain = {
      profile: 'agent',
      root: SI(5),
      target: SI(5),
      nodes: [
        { signIn: SI(5), account: { id: 'PLAIN', label: 'Plain' }, place: site('plain.example.com'), signedIn: false },
      ],
      needs: [SI(5)],
    } as never;
    should(w.grants.covers('f1', chain)).equal(false);
    // Asking once, then the owner's yes, would cover it: here the read alone changes nothing.
    should(w.open()).have.length(0);
  });
});

describe('the route of the graph does not stop a saved account that never signed in here', () => {
  it('should open the one request for an account with no edge at all, Ask first and Use automatically', async () => {
    const ask = world({ links: [] });
    should(await ask.tool.run('f1', { site: 'plain.example.com' })).eql(ONE);
    should(ask.seen.need).equal(0);
    const auto = world({ switches: { PLAIN: 'auto' }, links: [] });
    should(await auto.tool.run('f1', { site: 'plain.example.com' })).eql(ONE);
    should(auto.seen.machine).eql([]);
    should(auto.seen.need).equal(0);
  });

  it('should do the same for an account seen in ANOTHER profile only', async () => {
    const ask = world({ links: [live(5, 'work')] });
    should(await ask.tool.run('f1', { site: 'plain.example.com' })).eql(ONE);
    const auto = world({ switches: { PLAIN: 'auto' }, links: [live(5, 'work')] });
    should(await auto.tool.run('f1', { site: 'plain.example.com' })).eql(ONE);
  });

  it("should keep a cleared route for Use automatically on today's machine, and still offer Ask first the one request", async () => {
    const auto = world({ switches: { PLAIN: 'auto' }, links: [out(5)] });
    should((await auto.tool.run('f1', { site: 'plain.example.com' })).status).equal('signed-in');
    should(auto.seen.fresh).eql([]);
    should(auto.seen.machine).eql([{ host: 'plain.example.com' }]);
    const ask = world({ links: [out(5)] });
    should(await ask.tool.run('f1', { site: 'plain.example.com' })).eql(ONE);
  });

  it('should stop at the route when the page shows no step and the route is not cleared, as it always did', async () => {
    const w = world({ fresh: () => NO_STEP, links: [] });
    should(await w.tool.run('f1', { site: 'plain.example.com' })).match({ status: 'stopped', step: 'run' });
    should(w.seen.need).equal(0);
  });

  it('should say the words of the run itself, never those of the route, when no run could be opened and the route is not cleared', async () => {
    const BUSY = 'The profile is busy with another turn, so no sign-in was opened.';
    const w = world({ fresh: () => ({ status: 'stopped', why: BUSY }), links: [] });
    const answer = await w.tool.run('f1', { site: 'plain.example.com' });

    should(answer).match({ status: 'stopped', step: 'run' });
    should(JSON.stringify(answer)).containEql(BUSY);
    should(JSON.stringify(answer).includes('different account')).equal(false);
    should(w.seen.need).equal(0);
  });

  it('should keep the road of today when the run could not be opened and the route IS cleared', async () => {
    const w = world({ fresh: () => ({ status: 'stopped', why: 'The profile is busy.' }) });
    should((await w.tool.run('f1', { site: 'plain.example.com' })).status).equal('waiting');
    should(w.seen.need).equal(1);
  });

  it('should stop at the chain, as today, when another account is live at the site in this profile', async () => {
    const w = world({
      switches: { [OTHER]: 'never' },
      links: [live(2)],
      listing: listing({
        accounts: [account(OTHER, 'Auth two', [SI(2)])],
        signIns: [signIn(2, OTHER, site('plain.example.com'))],
      }),
    });
    should(await w.tool.run('f1', { site: 'plain.example.com' })).match({ status: 'stopped', step: 'chain' });
    should(w.seen.fresh).eql([]);
  });

  it('should keep ROUTE_WORDS for two nodes or an SSO account, whatever the route says', async () => {
    const w = world({
      listing: listing({
        accounts: [account(SOCIAL, 'Social', [SI(3)])],
        signIns: [signIn(3, SOCIAL, site('social.example.com'), AUTH)],
      }),
    });
    should(await w.tool.run('f1', { site: 'social.example.com' })).match({ status: 'stopped', step: 'run' });
    should(w.seen.fresh).eql([]);
  });
});

describe('an account whose session ran out, reached by another address', () => {
  const lead = (ask: { url: string; signIn?: string }): MachineSignInAnswer =>
    ask.signIn === undefined ? savedAt('auth.example.com') : { status: 'waiting', request: 'req_one' };

  it('should offer the one request when the graph still holds the edge as live, never answer signed in', async () => {
    const w = world({ fresh: lead, links: [live(1)] });
    should(await w.tool.run('f1', { site: 'https://app.example.com/start' })).eql(ONE);
    should(w.seen.fresh.map(each => each.signIn)).eql([undefined, SI(1)]);
    should(w.seen.need).equal(0);
    should(w.seen.machine).eql([]);
  });

  it('should run the machine for THAT host, for Use automatically with a cleared route, and never trust the old edge', async () => {
    const w = world({ fresh: lead, links: [live(1)], switches: { [AUTH]: 'auto' } });
    const answer = await w.tool.run('f1', { site: 'https://app.example.com/start' });
    should(answer.status).equal('signed-in');
    should(w.seen.machine).eql([{ host: 'auth.example.com' }]);
    should(w.seen.fresh).have.length(1);
  });
});

describe('a site the graph holds as signed in is looked at first', () => {
  const HOME = { site: 'https://auth.example.com/login' };
  /** The site signed out: its login page shows, and the Vault says whose it is. */
  const signedOut = (ask: { signIn?: string }): MachineSignInAnswer =>
    ask.signIn === undefined ? savedAt('auth.example.com') : { status: 'waiting', request: 'req_one' };

  it('should say signed in when the page shows no sign-in step, and ask nobody', async () => {
    const w = world({ links: [live(1)], fresh: () => NO_STEP });
    const answer = await w.tool.run('f1', HOME);
    should(answer).match({ status: 'signed-in', noStep: true });
    should(SignInResultSchema.safeParse(answer).success).be.true();
    // An open front page is no proof: the ferret reads what was seen, never "signed in".
    should(signInWords(answer)).startWith('No sign-in step shows at that address').and.containEql('call sign_in again');
    // Looked at once, with no account named.
    should(w.seen.fresh).eql([{ ferret: 'f1', profile: 'agent', url: 'https://auth.example.com/login' }]);
    should(w.open()).have.length(0);
    should(w.seen.machine).eql([]);
  });

  it('should open the one request with the account when the site signed it out, never answer signed in', async () => {
    const w = world({ links: [live(1)], fresh: signedOut });
    should(await w.tool.run('f1', HOME)).eql(ONE);
    should(w.seen.fresh.map(each => each.signIn)).eql([undefined, SI(1)]);
    should(w.seen.need).equal(0);
  });

  it('should run the machine for Use automatically when the site signed it out, and raise no request', async () => {
    const w = world({ links: [live(1)], fresh: signedOut, switches: { [AUTH]: 'auto' } });
    should((await w.tool.run('f1', HOME)).status).equal('signed-in');
    should(w.seen.machine).eql([{ host: 'auth.example.com' }]);
    should(w.open()).have.length(0);
  });

  it('should tell its own words, never signed in, when the page could not be looked at', async () => {
    const w = world({ links: [live(1)], fresh: () => ({ status: 'stopped', why: 'The window is busy.' }) });
    should(await w.tool.run('f1', HOME)).match({ status: 'stopped', step: 'run', why: 'The window is busy.' });
  });

  it('should hand on the request when the address led to a login page of nobody saved', async () => {
    const w = world({ links: [live(1)] });
    should(await w.tool.run('f1', HOME)).eql(ONE);
    should(w.seen.fresh.map(each => each.signIn)).eql([undefined]);
  });

  it('should keep the word of the graph for an address the machine does not open', async () => {
    const w = world({ links: [live(1)] });
    const answer = await w.tool.run('f1', { site: 'http://auth.example.com/login' });
    should(answer.status).equal('signed-in');
    should(answer).not.have.property('noStep');
    should(w.seen.fresh).eql([]);
  });
});

describe('the one saved account of a login page a ferret opened itself', () => {
  const page = { ferret: 'f1', profile: 'agent', origin: 'https://plain.example.com' };

  it('should be named when it was never used in this profile, or signed in there before, with Ask first', async () => {
    should(await world({ links: [] }).tool.savedFor(page)).equal(SI(5));
    should(await world({ links: [out(5)] }).tool.savedFor(page)).equal(SI(5));
    // The graph still says signed in; the page that shows a login knows better.
    should(await world({ links: [live(5)] }).tool.savedFor(page)).equal(SI(5));
  });

  it('should be named with Use automatically only until the account has signed in in this profile', async () => {
    const switches: Record<string, AccountSwitch> = { PLAIN: 'auto' };
    should(await world({ links: [], switches }).tool.savedFor(page)).equal(SI(5));
    should(await world({ links: [out(5)], switches }).tool.savedFor(page)).equal(undefined);
  });

  it('should be nobody on Never, with two accounts, with another account signed in there, under a grant, or a strength that is not one yes', async () => {
    const second = {
      accounts: [account(OTHER, 'Auth two', [SI(6)])],
      signIns: [signIn(6, OTHER, site('plain.example.com'))],
    };
    should(await world({ switches: { PLAIN: 'never' } }).tool.savedFor(page)).equal(undefined);
    should(await world({ listing: listing(second), links: [] }).tool.savedFor(page)).equal(undefined);
    should(
      await world({ listing: listing(second), links: [live(6)], switches: { [OTHER]: 'never' } }).tool.savedFor(page),
    ).equal(undefined);
    should(await world({ covered: true }).tool.savedFor(page)).equal(undefined);
    should(await world({ strength: 'passkey' }).tool.savedFor(page)).equal(undefined);
    should(await world({ noGate: true }).tool.savedFor(page)).equal(undefined);
  });

  it('should be nobody at an address no account signs in at, at no address, and when the accounts cannot be read', async () => {
    should(await world().tool.savedFor({ ...page, origin: 'https://nobody.example.com' })).equal(undefined);
    should(await world().tool.savedFor({ ...page, origin: 'not an address' })).equal(undefined);
    const w = world({
      get listing(): AccountList {
        throw new Error('the file cannot be read');
      },
    });
    should(await w.tool.savedFor(page)).equal(undefined);
  });

  it('should raise nothing, open nothing and spend no call', async () => {
    const w = world({ links: [], cap: 0 });
    should(await w.tool.savedFor(page)).equal(SI(5));
    should(w.seen).eql({ fresh: [], machine: [], need: 0 });
    should(w.open()).have.length(0);
  });
});
