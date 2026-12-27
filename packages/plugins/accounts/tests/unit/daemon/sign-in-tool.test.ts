import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import {
  type AccountList,
  AccountListSchema,
  type IdentityLink,
  type IdentityLinksDocument,
  type Place,
  type SignInChain,
} from '../../../contract/routes/index.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, SignInResultSchema } from '../../../contract/sign-in-tool.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { DEFAULT_SIGN_IN_PROFILE, homeProfileOfFerret } from '../../../daemon/adapters/pending-reads.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { CallCap } from '../../../daemon/lib/sign-in-tool/cap.ts';
import { pickSignIn, wordsOf } from '../../../daemon/lib/sign-in-tool/pick.ts';
import { type MachineSignInAnswer, SignInTool } from '../../../daemon/lib/sign-in-tool/service.ts';
import { signInToolHandler, signInWords } from '../../../daemon/lib/sign-in-tool/tool.ts';

/**
 * THE `sign_in` TOOL (W1-13). The world: two GitHub accounts (a work one and a personal one), a Vercel account that signs in
 * with the work GitHub, and a sudo account. Every test names what the ferret SENT and what it was TOLD; the real just-in-time
 * grant is under the service, so Use automatically, Ask first and Never are the real switch's verdicts.
 */

const SENTINEL_PASSWORD = 'FAKE-PASSWORD-7c2e91';
const SENTINEL_USER = 'sentinel.user@example.test';
const AT = '2026-12-19T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, label: string, signIns: string[]) => ({
  kind: 'login',
  id,
  label,
  username: SENTINEL_USER,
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
  createdAt: AT,
  updatedAt: AT,
});
const WORK = 'GH_WORK';
const HOME = 'GH_HOME';
const VERCEL = 'VERCEL';
const SUDO = 'SUDO';

const LISTING: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    account(WORK, 'Work GitHub', [SI(1)]),
    account(HOME, 'Personal GitHub', [SI(2)]),
    account(VERCEL, 'Vercel', [SI(3)]),
    account(SUDO, 'sudo', [SI(4)]),
  ],
  signIns: [
    signIn(1, WORK, site('github.example')),
    signIn(2, HOME, site('github.example')),
    {
      ...signIn(3, VERCEL, site('vercel.example'), WORK),
      via: { account: { id: WORK, label: 'Work GitHub' }, signIn: SI(1) },
    },
    signIn(4, SUDO, { kind: 'terminal', tool: 'sudo', host: 'box' }),
  ],
});

interface Options {
  readonly switches?: Record<string, AccountSwitch>;
  readonly defaults?: Record<string, unknown>;
  readonly links?: IdentityLink[];
  readonly profile?: string;
  readonly strength?: 'app' | 'off' | 'passkey';
  readonly listing?: AccountList;
  /** The just-in-time verdict; by default the real grants decide. */
  readonly need?: ConstructorParameters<typeof SignInTool>[0]['need'];
  /** What the machine's own window answers; by default it signs in. */
  readonly machine?: (ask: {
    ferret: string;
    profile: string;
    host: string;
    chain: SignInChain;
  }) => Promise<MachineSignInAnswer>;
}

function world(options: Options = {}) {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const state = { now: 1_000_000 };
  const switches = options.switches ?? {};
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(view), view),
    strength: () => options.strength ?? 'app',
    switchOf: handle => switches[handle] ?? 'ask-first',
    nowMs: () => state.now,
  });
  const seen = {
    profiles: [] as string[],
    choices: [] as (string | undefined)[],
    machine: [] as { ferret: string; profile: string; host: string; chain: SignInChain }[],
  };
  const tool = new SignInTool({
    accounts: { listing: async () => options.listing ?? LISTING },
    links: { links: async () => options.links ?? [] },
    choice: {
      of: async ferret => {
        seen.choices.push(ferret);
        return { defaults: options.defaults ?? {} } as never;
      },
    },
    switchOf: handle => switches[handle] ?? 'ask-first',
    profileOf: async () => {
      seen.profiles.push(options.profile ?? 'agent');
      return options.profile ?? 'agent';
    },
    need: options.need ?? (async (ferret, chain) => await grants.need(ferret, chain)),
    cap: new CallCap(SIGN_IN_CALLS_PER_HOUR, SIGN_IN_CAP_WINDOW_MS, () => state.now),
    machine: async ask => {
      seen.machine.push(ask);
      return await (options.machine ?? (async () => ({ status: 'signed-in' as const })))(ask);
    },
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { tool, state, seen, open, grants };
}

const live = (n: number, identity = 'agent'): IdentityLink => ({
  signIn: SI(n),
  identity,
  seenAt: AT,
  how: 'filled',
});

/** Seen in the profile and signed out since: the route the machine would run (the heal case). */
const out = (n: number, identity = 'agent'): IdentityLink => ({
  signIn: SI(n),
  identity,
  seenAt: AT,
  lastSeenSignedOut: '2026-12-19T09:30:00.000Z',
  how: 'filled',
});

describe('sign_in: the answer is one of three', () => {
  it('should say SIGNED IN (the account label and the profile) when the profile already holds the sign-in', async () => {
    const { tool } = world({ links: [live(1)] });
    const answer = await tool.run('f1', { site: 'github.example', words: 'work' });
    should(answer).eql({ status: 'signed-in', account: { id: WORK, label: 'Work GitHub' }, profile: 'agent' });
    should(SignInResultSchema.safeParse(answer).success).be.true();
  });

  it('should say WAITING with the request id when the account is Ask first, and ask ONCE for the chain', async () => {
    const { tool, open } = world({ profile: 'work', links: [out(1, 'work')] });
    const first = await tool.run('f1', { site: 'vercel.example' });
    const again = await tool.run('f1', { site: 'vercel.example' });
    should(first.status).equal('waiting');
    should(again).eql(first);
    should(open()).have.length(1);
    should(SignInResultSchema.safeParse(first).success).be.true();
  });

  it('should say STOPPED at the switch when the account is Never, and ask nobody', async () => {
    const { tool, open } = world({ switches: { [WORK]: 'never' }, links: [out(1)] });
    const answer = await tool.run('f1', { site: 'vercel.example' });
    should(answer).match({ status: 'stopped', step: 'switch', login: 'vercel.example' });
    should(open()).have.length(0);
  });

  it("should run the sign-in in the MACHINE'S window, in the ferret's profile, when Use automatically clears it, and say SIGNED IN only because it proved it", async () => {
    const { tool, seen, open } = world({
      profile: 'work',
      links: [out(1, 'work')],
      switches: { [WORK]: 'auto', [VERCEL]: 'auto', [HOME]: 'auto' },
    });
    const answer = await tool.run('f1', { site: 'vercel.example' });
    should(answer).eql({ status: 'signed-in', account: { id: VERCEL, label: 'Vercel' }, profile: 'work' });
    should(SignInResultSchema.safeParse(answer).success).be.true();
    should(
      seen.machine.map(({ chain, ...rest }) => ({
        ...rest,
        target: chain.target,
        nodes: chain.nodes.map(node => node.signIn),
      })),
    ).eql([{ ferret: 'f1', profile: 'work', host: 'vercel.example', target: SI(3), nodes: [SI(1), SI(3)] }]);
    should(open()).have.length(0);
  });

  it('should NEVER say signed in because the grant cleared: a machine that stopped is a stop at run, with its sentence', async () => {
    const { tool } = world({
      links: [out(1)],
      switches: { [WORK]: 'auto', [VERCEL]: 'auto', [HOME]: 'auto' },
      machine: async () => ({ status: 'stopped', why: 'The page asks for a passkey; it was handed to the owner.' }),
    });
    const answer = await tool.run('f1', { site: 'vercel.example' });
    should(answer).match({ status: 'stopped', step: 'run', login: 'vercel.example' });
    should((answer as { why: string }).why).containEql('passkey');
    should(SignInResultSchema.safeParse(answer).success).be.true();
  });

  it('should say WAITING with the owner request the machine run opened (never signed in, never a second ask)', async () => {
    const { tool, open } = world({
      links: [out(1)],
      switches: { [WORK]: 'auto', [VERCEL]: 'auto', [HOME]: 'auto' },
      machine: async () => ({ status: 'waiting', request: 'in_123' }),
    });
    should(await tool.run('f1', { site: 'vercel.example' })).eql({
      status: 'waiting',
      request: 'in_123',
      window: 'machine',
    });
    should(open()).have.length(0);
  });

  it('should stop at run with a fixed sentence when the machine run throws, and leak none of what it said', async () => {
    const { tool } = world({
      links: [out(1)],
      switches: { [WORK]: 'auto', [VERCEL]: 'auto', [HOME]: 'auto' },
      machine: async () => {
        throw new Error(`the page said ${SENTINEL_PASSWORD}`);
      },
    });
    const answer = await tool.run('f1', { site: 'vercel.example' });
    should(answer).match({ status: 'stopped', step: 'run' });
    should(JSON.stringify(answer)).not.containEql(SENTINEL_PASSWORD);
  });

  it('should not open the machine window when the profile already holds the sign-in, nor when the owner said Never or must be asked', async () => {
    const live1 = world({ links: [live(1)] });
    await live1.tool.run('f1', { site: 'github.example', words: 'work' });
    const never = world({ switches: { [WORK]: 'never' }, links: [out(1)] });
    await never.tool.run('f1', { site: 'vercel.example' });
    const asked = world({ profile: 'work', links: [out(1, 'work')] });
    await asked.tool.run('f1', { site: 'vercel.example' });
    should([live1.seen.machine, never.seen.machine, asked.seen.machine]).eql([[], [], []]);
  });

  it("should STOP at run, open no window and raise nothing, when the graph's route at the host is ANOTHER account than the one chosen", async () => {
    // Work GitHub was seen in `agent` and is signed out; the ferret chose Personal. The machine would sign Work in.
    const { tool, seen, open } = world({
      switches: { [WORK]: 'auto', [HOME]: 'auto' },
      links: [out(1)],
    });
    const answer = await tool.run('f1', { site: 'github.example', words: 'personal' });
    should(answer).match({ status: 'stopped', step: 'run', login: 'github.example' });
    should(JSON.stringify(answer)).not.containEql('signed-in');
    should(seen.machine).eql([]);
    should(open()).have.length(0);
  });

  it('should stop at run before ASKING the owner when the route is not the cleared one (Ask first)', async () => {
    const { tool, seen, open } = world({ links: [out(1)] });
    should(await tool.run('f1', { site: 'github.example', words: 'personal' })).match({
      status: 'stopped',
      step: 'run',
    });
    should(seen.machine).eql([]);
    should(open()).have.length(0);
  });

  it('should stop at run when the route lives in ANOTHER profile than the chain', async () => {
    const { tool, seen } = world({ switches: { [WORK]: 'auto' }, links: [out(1, 'other')] });
    should(await tool.run('f1', { site: 'github.example', words: 'work' })).match({ status: 'stopped', step: 'run' });
    should(seen.machine).eql([]);
  });

  it("should run the machine when the graph's route IS the cleared one (the chosen account, in the chain's profile)", async () => {
    const { tool, seen } = world({ switches: { [HOME]: 'auto' }, links: [out(2)] });
    should(await tool.run('f1', { site: 'github.example', words: 'personal' })).match({
      status: 'signed-in',
      account: { id: HOME },
    });
    should(seen.machine).have.length(1);
    should(seen.machine[0]?.chain.target).equal(SI(2));
  });

  it('should run the machine when the owner turned asks off (strength off)', async () => {
    const { tool, open, seen } = world({ strength: 'off', links: [out(1)] });
    should(await tool.run('f1', { site: 'vercel.example' })).match({ status: 'signed-in' });
    should(seen.machine).have.length(1);
    should(open()).have.length(0);
  });

  it("should stop at the chain with the graph's words when the profile is signed in as another account at that site", async () => {
    const { tool } = world({ links: [live(2)] });
    const answer = await tool.run('f1', { site: 'github.example', words: 'work' });
    should(answer).match({ status: 'stopped', step: 'chain' });
    should((answer as { why: string }).why).containEql('One account per site per profile');
  });

  it('should stop at the account when no saved account signs in at the site', async () => {
    const { tool } = world();
    should(await tool.run('f1', { site: 'nowhere.example' })).match({ status: 'stopped', step: 'account' });
  });

  it('should answer a tool (sudo) at its own prompt: stopped at run, and never through the just-in-time grant', async () => {
    const { tool, open, seen } = world({ switches: { [SUDO]: 'auto' } });
    const answer = await tool.run('f1', { tool: 'sudo' });
    should(answer).match({ status: 'stopped', step: 'run', login: 'sudo' });
    should((answer as { why: string }).why).containEql('terminal_request_input');
    should((answer as { why: string }).why).containEql('Nothing was run');
    should(open()).have.length(0);
    should(seen.machine).eql([]);
  });

  it('should stop, opening no window, when the grant refuses a site (at the switch) or cannot answer (at the request)', async () => {
    const { tool, seen } = world({
      switches: { [HOME]: 'auto' },
      links: [out(2)],
      need: async () => ({ kind: 'refused', message: 'The owner said no.' }),
    });
    should(await tool.run('f1', { site: 'github.example', words: 'personal' })).match({
      status: 'stopped',
      step: 'switch',
    });
    should(seen.machine).eql([]);
    const broken = world({
      switches: { [HOME]: 'auto' },
      links: [out(2)],
      need: async () => {
        throw new Error('the asks store is gone');
      },
    });
    should(await broken.tool.run('f1', { site: 'github.example', words: 'personal' })).match({
      status: 'stopped',
      step: 'request',
    });
    should(broken.seen.machine).eql([]);
  });

  it('should stop a tool whose account is Never', async () => {
    const { tool } = world({ switches: { [SUDO]: 'never' } });
    should(await tool.run('f1', { tool: 'sudo' })).match({ status: 'stopped', step: 'switch' });
  });

  it('should answer a fixed sentence, never an error message, when the world cannot be read', async () => {
    const { tool } = world();
    const broken = new SignInTool({
      accounts: {
        listing: async () => {
          throw new Error(`the vault said ${SENTINEL_PASSWORD}`);
        },
      },
      links: { links: async () => [] },
      choice: { of: async () => ({}) as never },
      switchOf: () => 'ask-first',
      profileOf: async () => 'agent',
      need: async () => ({ kind: 'unavailable', message: 'x' }),
      cap: new CallCap(10, 1000, () => 0),
      machine: async () => ({ status: 'stopped', why: 'x' }),
    });
    const answer = await broken.run('f1', { site: 'github.example' });
    should(answer).match({ status: 'stopped', step: 'account' });
    should(JSON.stringify(answer)).not.containEql(SENTINEL_PASSWORD);
    void tool;
  });
});

describe('sign_in: the call', () => {
  it('should refuse a username, a password or any field it does not list, and say what to send instead', async () => {
    const { tool } = world();
    for (const extra of [{ username: SENTINEL_USER }, { password: SENTINEL_PASSWORD }, { code: '123456' }]) {
      const answer = await tool.run('f1', { site: 'github.example', ...extra });
      should(answer).match({ status: 'stopped', step: 'call' });
      should(JSON.stringify(answer)).not.containEql(SENTINEL_PASSWORD);
      should(JSON.stringify(answer)).not.containEql(SENTINEL_USER);
    }
  });

  it('should refuse a call that names both a site and a tool, or neither, or words that are too long', async () => {
    const { tool } = world();
    should(await tool.run('f1', { site: 'github.example', tool: 'sudo' })).match({ step: 'call' });
    should(await tool.run('f1', {})).match({ step: 'call' });
    should(await tool.run('f1', undefined)).match({ step: 'call' });
    should(await tool.run('f1', { site: 'github.example', words: 'x'.repeat(81) })).match({ step: 'call' });
  });

  it('should refuse a site that is not a host or a URL', async () => {
    const { tool } = world();
    should(await tool.run('f1', { site: 'not a host!' })).match({ status: 'stopped', step: 'call' });
  });
});

describe('sign_in: words choose only among the accounts that are on', () => {
  it('should pick the account the words name, among two that sign in at the site', async () => {
    const { tool } = world({ links: [live(1)] });
    should(await tool.run('f1', { site: 'github.example', words: 'my work account' })).match({
      status: 'signed-in',
      account: { id: WORK },
    });
    const other = world({ links: [live(2)] });
    should(await other.tool.run('f1', { site: 'github.example', words: 'personal' })).match({
      status: 'signed-in',
      account: { id: HOME },
    });
  });

  it('should NOT reach an account set to Never: the words name it, and nothing is signed in as it', async () => {
    const { tool } = world({ switches: { [WORK]: 'never' }, links: [live(1)] });
    const answer = await tool.run('f1', { site: 'github.example', words: 'work' });
    should(answer).match({ status: 'stopped', step: 'account' });
    should(JSON.stringify(answer)).not.containEql('Work GitHub');
  });

  it('should pick the only account that is on when words are left out and one of two is Never', async () => {
    const { tool } = world({ switches: { [WORK]: 'never' }, links: [live(2)] });
    should(await tool.run('f1', { site: 'github.example' })).match({ status: 'signed-in', account: { id: HOME } });
  });

  it('should stop and ask for words when two accounts are on and nothing is remembered', async () => {
    const { tool } = world();
    const answer = await tool.run('f1', { site: 'github.example' });
    should(answer).match({ status: 'stopped', step: 'account' });
    should((answer as { why: string }).why).containEql('2 accounts');
  });

  it("should NEVER let words override the owner's remembered pick for the site", async () => {
    const { tool } = world({ defaults: { sites: { 'github.example': HOME } }, links: [live(2)] });
    should(await tool.run('f1', { site: 'github.example', words: 'work' })).match({
      status: 'signed-in',
      account: { id: HOME },
    });
  });

  it('should stop (not slide to another account) when the remembered pick is set to Never', async () => {
    const { tool } = world({ defaults: { sites: { 'github.example': HOME } }, switches: { [HOME]: 'never' } });
    should(await tool.run('f1', { site: 'github.example', words: 'work' })).match({
      status: 'stopped',
      step: 'switch',
    });
  });

  it('should match a label and a handle but NEVER a username', () => {
    const matched = LISTING.signIns.filter(
      each => each.place.kind === 'site' && each.place.domains[0] === 'github.example',
    );
    const pick = (words: string) =>
      pickSignIn({
        key: 'github.example',
        matched,
        list: LISTING,
        context: {},
        switchOf: () => 'ask-first',
        words,
        place: 'github.example',
      });
    should(pick('gh_home')).match({ ok: true });
    // Words both accounts carry leave two: the ferret is told to add a word that tells them apart.
    const both = pick('github');
    should(both).match({ ok: false, step: 'account' });
    should((both as { why: string }).why).containEql('Add a word');
    should(pick('SENTINEL.USER')).match({ ok: false, step: 'account' });
    should(wordsOf('My Work account, please')).eql(['work']);
  });
});

describe('sign_in: the cap', () => {
  it('should allow 10 calls an hour per ferret, stop the 11th, count another ferret apart and open again after the hour', async () => {
    const { tool, state } = world({ links: [live(1)] });
    const call = { site: 'vercel.example' };
    for (let n = 0; n < SIGN_IN_CALLS_PER_HOUR; n += 1) should(await tool.run('f1', call)).not.match({ step: 'limit' });
    const eleventh = await tool.run('f1', call);
    should(eleventh).match({ status: 'stopped', step: 'limit' });
    should(await tool.run('f2', call)).not.match({ step: 'limit' });
    state.now += SIGN_IN_CAP_WINDOW_MS;
    should(await tool.run('f1', call)).not.match({ step: 'limit' });
  });

  it('should count a refused call too, so a stopped ferret cannot call for free', async () => {
    const cap = new CallCap(2, 1000, () => 0);
    should([cap.take('f'), cap.take('f'), cap.take('f'), cap.take('f')]).eql([true, true, false, false]);
    cap.drop('f');
    should(cap.take('f')).be.true();
  });
});

describe('sign_in: the profile', () => {
  const projects = (home: string | undefined, present = true) =>
    ({ current: () => (present ? { homeProfileOf: async () => home } : {}) }) as never;
  const board = (project: string | undefined) => ({ current: () => ({ projectOf: async () => project }) }) as never;

  it("should use the project's home profile when Projects names one", async () => {
    should(await homeProfileOfFerret(board('p1'), projects('work'), 'f1')).equal('work');
  });

  it('should use the default profile for an Unfiled ferret, a project with none, a port without the read and a bad name', async () => {
    should(await homeProfileOfFerret(board('unfiled'), projects('work'), 'f1')).equal(DEFAULT_SIGN_IN_PROFILE);
    should(await homeProfileOfFerret(board(undefined), projects('work'), 'f1')).equal(DEFAULT_SIGN_IN_PROFILE);
    should(await homeProfileOfFerret(board('p1'), projects(undefined), 'f1')).equal(DEFAULT_SIGN_IN_PROFILE);
    should(await homeProfileOfFerret(board('p1'), projects('work', false), 'f1')).equal(DEFAULT_SIGN_IN_PROFILE);
    should(await homeProfileOfFerret(board('p1'), projects('Not A Key!'), 'f1')).equal(DEFAULT_SIGN_IN_PROFILE);
  });

  it('should sign in under the profile it was handed', async () => {
    const { tool } = world({ profile: 'work', links: [live(1, 'work')] });
    should(await tool.run('f1', { site: 'github.example', words: 'work' })).match({ profile: 'work' });
  });
});

describe('sign_in: the tool door', () => {
  const FERRET = { credential: { tokenClass: 'ferret', ferret: 'f1' } } as never;
  const PERSON = { credential: { tokenClass: 'admin' } } as never;

  it('should answer a ferret in words and data, with no username or value anywhere', async () => {
    const { tool } = world({ links: [live(1)] });
    const handler = signInToolHandler(tool, async text => text);
    const answer = await handler(FERRET, { site: 'github.example', words: 'work' });
    should(answer.isError).be.false();
    should(answer.text).containEql('Work GitHub');
    should(JSON.stringify(answer)).not.containEql(SENTINEL_USER);
  });

  it('should refuse a person: only a ferret signs in', async () => {
    const { tool } = world();
    const answer = await signInToolHandler(tool, async text => text)(PERSON, { site: 'github.example' });
    should(answer.isError).be.true();
  });

  it('should send the words through the redactor', async () => {
    const { tool } = world({ links: [live(1)] });
    const answer = await signInToolHandler(tool, async text => text.replace('Work GitHub', '[masked]'))(FERRET, {
      site: 'github.example',
      words: 'work',
    });
    should(answer.text).containEql('[masked]');
  });

  it('should word each of the three answers and mark a stop as an error', () => {
    should(signInWords({ status: 'waiting', request: 'ask1' })).containEql('ask1');
    should(signInWords({ status: 'waiting', request: 'ask1' })).containEql('call sign_in again after they answer');
    should(signInWords({ status: 'waiting', request: 'ask1', window: 'machine' })).equal(
      'Waiting on the owner: request ask1 is open for them to answer. Wait with input_wait, then open the site with browser_open; its page is signed in.',
    );
    should(signInWords({ status: 'stopped', login: 'x.example', step: 'run', why: 'because' })).containEql('because');
  });
});

describe('sign_in after a sign-in the Vault ran and saved (the signed-in report, through the real graph)', () => {
  const EMPTY: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
  const graph = (nowMs: () => number) => {
    let document = EMPTY;
    const links = new IdentityLinks({
      store: {
        read: async () => document,
        write: async next => {
          document = next;
        },
      },
      accounts: { listing: async () => LISTING },
      clock: { now: () => AT },
      redact: async text => text,
    });
    const observer = new IdentityObserver({ links, accounts: { list: async () => LISTING }, nowMs });
    const edit = (change: (current: IdentityLinksDocument) => IdentityLinksDocument): void => {
      document = change(document);
    };
    return { links, observer, edit };
  };
  const SAVED = (over: Record<string, unknown> = {}) => ({
    kind: 'signed-in',
    account: WORK,
    page: 'agent-pg-1',
    lifetime: 'life-1',
    host: 'github.example',
    at: AT,
    ...over,
  });
  const ASK = { site: 'github.example', words: 'work' };
  const now = Date.parse(AT);

  it('should refuse the next sign_in with the route words before the report, and say SIGNED IN after it', async () => {
    const g = graph(() => now);
    const before = await world({ links: [...(await g.links.links())] }).tool.run('f1', ASK);
    should(before).match({ status: 'stopped', step: 'run' });
    should(signInWords(before)).containEql('belongs to a different account or route');

    await g.observer.noticed(SAVED());
    const after = await world({ links: [...(await g.links.links())] }).tool.run('f1', ASK);

    should(after).eql({ status: 'signed-in', account: { id: WORK, label: 'Work GitHub' }, profile: 'agent' });
    should(signInWords(after)).not.containEql('belongs to a different account or route');
  });

  it('should give a page of another profile no edge in this one, so this profile is still refused', async () => {
    const g = graph(() => now);
    await g.observer.noticed(SAVED({ page: 'other-pg-1' }));
    const answer = await world({ links: [...(await g.links.links())] }).tool.run('f1', ASK);

    should(answer).match({ status: 'stopped', step: 'run' });
  });

  it('should clear the route after a later sign-out, and ask the owner again', async () => {
    const g = graph(() => now);
    await g.observer.noticed(SAVED());
    g.edit(document => ({
      ...document,
      links: document.links.map(link => ({ ...link, lastSeenSignedOut: '2026-12-27T11:00:00.000Z' as never })),
    }));
    const { tool, open } = world({ links: [...(await g.links.links())], switches: { [WORK]: 'ask-first' } });
    const answer = await tool.run('f1', ASK);

    should(answer.status).equal('waiting');
    should(open()).have.length(1);
  });
});
