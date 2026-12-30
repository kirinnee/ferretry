import type { AccountList } from '../../../contract/routes/index.ts';
import type { FerretId } from '@ferretry/kernel/contract';
import type { InputDeliverBody, PageFacts, SignInWay } from '@ferretry/core-vault/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { SavedLoginsThroughHook } from '../../../../../core/vault/daemon/adapters/inputs/saved-logins.ts';
import { EphemeralValues } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-values.ts';
import type { InputCaller } from '../../../../../core/vault/daemon/lib/inputs/ports.ts';
import { InputRequestService } from '../../../../../core/vault/daemon/lib/inputs/service.ts';
// The other named exemption of `scripts/validate/identity-journey-exemption.ts`: Browsers' REAL doors and recovery.
import { PageLifetime } from '../../../../browsers/daemon/pages/lifetime.ts';
import { RecoveryPage, type RecoveryBrowser } from '../../../../browsers/daemon/tools/recovery-page.ts';
import { LoginRecovery } from '../../../../browsers/daemon/tools/recovery.ts';
import { SignInDoors, TabActs } from '../../../../browsers/daemon/tools/sign-in-doors.ts';
import { snapshot } from '../../../../browsers/tests/support/sign-in-run.ts';
import type { IdentityLinksDocument } from '../../../contract/routes/index.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import { IdentityRecovery } from '../../../daemon/lib/recovery.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { CallCap } from '../../../daemon/lib/sign-in-tool/cap.ts';
import { SignInTool } from '../../../daemon/lib/sign-in-tool/service.ts';
import type { SignInWaysDocument } from '../../../daemon/lib/ways/document.ts';
import { SignInWays } from '../../../daemon/lib/ways/service.ts';
import { AccountVault, LoginDirectory } from '../../unit/daemon/lib.ts';
import { CLOCK, CountingSealed, FakeSecretCipher, MemoryLoginIndex } from '../../unit/daemon/support.ts';

/**
 * ONE SIGN-IN, THE WHOLE WAY: Accounts' real `sign_in` tool, grants, graph and saved accounts, the Vault's real run and input service, and
 * Browsers' real doors, drive, recovery and guarded reader, joined as the three daemon halves join them. ONLY THE PAGE IS MADE UP: what it
 * shows, its address, and what is typed into it. No Chrome: that a real page reads like this is the journey's to show, not this world's.
 * Made-up names and `example.com` only.
 */

export const FERRET = 'mvv6b4qw-49d0158d' as FerretId;
const HOST: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };
export const PROFILE = 'agent';
export const ACCOUNT = 'WORK_SAM';
export const NAME = 'sam-example-user';
export const WORD = 'made-up-word-for-the-box-9';
export const SITE = 'https://login.example.com';
export const SECOND = 'https://id.example.com';

type Kind = 'username' | 'password' | 'login' | 'home';
export interface Stop {
  readonly kind: Kind;
  readonly origin: string;
}

/** A made-up site: the stops of its sign-in in order, and what was typed at each. A value typed moves it on. */
export class MadeUpPage {
  at = 0;
  readonly typed: { readonly origin: string; readonly text: string }[] = [];
  readonly lifetime = new PageLifetime();
  /** Called once, at the moment a value is about to be typed. */
  beforeType: (() => void) | undefined;

  constructor(
    readonly id: string,
    public stops: readonly Stop[],
  ) {}

  get stop(): Stop {
    return this.stops[Math.min(this.at, this.stops.length - 1)] as Stop;
  }

  get document(): string {
    return `${this.id}-${String(this.at)}-${this.stop.origin}-${this.stop.kind}`;
  }

  look() {
    return snapshot(this.stop.kind, { origin: this.stop.origin, doc: this.document });
  }

  facts(ids: readonly string[]): PageFacts {
    const { origin } = this.stop;
    return {
      kind: 'page',
      pageId: this.id,
      pageLifetime: this.lifetime.id,
      origin,
      secure: true,
      navigationId: this.document,
      fields: ids.map((id, index) => ({
        fieldId: id,
        frameOrigin: origin,
        frameId: 'main',
        backendNodeId: index + 1,
        field:
          id === 'username'
            ? { tag: 'input', type: 'text', name: 'email', autocomplete: 'username' }
            : { tag: 'input', type: 'password', name: 'pw', autocomplete: 'current-password' },
        box: { x: 0, y: index * 40, w: 200, h: 30 },
        visible: true,
      })),
    };
  }
}

export interface WorldOptions {
  /** The machine's own window opens on this site; the ferret's own page is on `own`. */
  readonly site: readonly Stop[];
  readonly own?: readonly Stop[];
  readonly way?: SignInWay;
  readonly setting?: AccountSwitch;
}

/** Lets everything that waits have its turn. No row waits for real time: the clock moves only when somebody sleeps. */
const turns = async (): Promise<void> => await new Promise(resolve => setImmediate(resolve));

export async function wholeWayWorld(options: WorldOptions) {
  // It starts at the wall clock and moves by the waits: Accounts' own log stamps "now" and the reports are judged by their age.
  const clock = { ms: Date.now() };
  const nowMs = (): number => clock.ms;
  const sleep = async (ms: number): Promise<void> => {
    clock.ms += ms;
    await turns();
  };

  // ── Accounts ─────────────────────────────────────────────────────────────────────────────────────────────
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  const cipher = new FakeSecretCipher();
  const logins = new LoginDirectory(index, sealed, cipher, CLOCK);
  await logins.accounts.putAccount(ACCOUNT, { label: 'Work', username: NAME, password: WORD });
  await logins.accounts.addSignIn(ACCOUNT, {
    place: {
      kind: 'site',
      domains: ['login.example.com', 'id.example.com'],
      match: ['login.example.com', 'id.example.com'],
    },
  });
  const listing = async () => await logins.accounts.list();
  const signIn = (await listing()).signIns[0];
  if (signIn === undefined) throw new Error('the made-up account has no sign-in');
  let graph: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
  const links = new IdentityLinks({
    store: {
      read: async () => graph,
      write: async next => {
        graph = next;
      },
    },
    accounts: { listing },
    clock: { now: () => new Date(clock.ms).toISOString() as never },
    redact: async text => text,
  });
  const observer = new IdentityObserver({ links, accounts: { list: listing }, nowMs });
  let ways: SignInWaysDocument = { ways: [] };
  const signInWays = new SignInWays({
    store: {
      read: async () => ways,
      write: async next => {
        ways = next;
      },
    },
    clock: { now: () => new Date(clock.ms).toISOString() },
  });
  if (options.way !== undefined) await signInWays.keep(options.way);
  const saved = new AccountsSavedLogins({
    logins,
    vault: new AccountVault(index, sealed, cipher),
    choice: { of: async () => ({ defaults: {} }) as never },
    identities: observer,
    ways: signInWays,
  });
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const switchOf = (): AccountSwitch => options.setting ?? 'ask-first';
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(view), view),
    strength: () => 'app',
    switchOf,
    nowMs,
  });
  /** What Accounts' own log was told of a recovery, by step name. */
  const presses: string[] = [];
  const guide = new IdentityRecovery({
    links,
    accounts: { list: listing },
    audit: async press => void presses.push(press.step),
    providerHosts: {},
    whole: async ask => await grants.askedFirst(ask.ferret, ask.profile, ask.signIn, ask.account),
    signedIn: async ask => observer.signedIn(ask),
    savedFor: async ask => await signInTool.savedFor(ask),
    walled: async ask => observer.walled(ask),
  });

  // ── the made-up pages ────────────────────────────────────────────────────────────────────────────────────
  const own = new MadeUpPage('pg-1', options.own ?? [{ kind: 'home', origin: SITE }]);
  const windows: MadeUpPage[] = [];
  const pages = new Map<string, MadeUpPage>([[own.id, own]]);
  const opened: string[] = [];
  const browser: RecoveryBrowser = {
    pageLifetime: page => pages.get(page)?.lifetime,
    status: async () =>
      ({ state: 'running', pages: [...pages.keys()].map(id => ({ id, identity: PROFILE })) }) as never,
    actOnPage: async (_ferret, key, _action, guard) => {
      const page = pages.get(key);
      if (page === undefined) throw new Error('that page is closed');
      const now = {
        document: async () => page.document,
        host: async () => new URL(page.stop.origin).host,
        origin: async () => page.stop.origin,
        login: async () => page.look().facts,
      };
      const after = await guard?.(now as never);
      await after?.(now as never);
      return {} as never;
    },
  };
  const act = (async (_target: unknown, _op: unknown, work: (sink: never) => Promise<unknown>) => ({
    ok: true,
    value: await work({} as never),
  })) as never;
  const control = (page: string) => ({
    lifetime: pages.get(page)?.lifetime,
    guard: () => undefined,
    handOver: async () => undefined,
  });

  // ── the Vault ────────────────────────────────────────────────────────────────────────────────────────────
  const values = new EphemeralValues({ now: nowMs });
  const cards: unknown[] = [];
  const told: string[] = [];
  let made = 1;
  const inputs = new InputRequestService({
    target: {
      observe: async (_ferret, target, fields) => {
        const page = pages.get(target.key);
        if (page === undefined) return { ok: false, reason: 'target_gone' };
        return { ok: true, facts: page.facts(fields.map(field => field.id)) };
      },
      // The write as Browsers' page target makes it: the page it finds must still be the one it is told to expect.
      type: async (_ferret, target, list, _submit, expected, options_) => {
        const page = pages.get(target.key);
        if (page === undefined) return 'target_gone';
        const before = page.beforeType;
        page.beforeType = undefined;
        before?.();
        if (expected.kind !== 'page' || expected.navigationId !== page.document || expected.origin !== page.stop.origin)
          return 'target_changed';
        if (options_?.proceed?.() === false) return 'guard_refused';
        for (const each of list) page.typed.push({ origin: page.stop.origin, text: each.text });
        page.at += 1;
        return 'typed';
      },
      clear: async () => 'moved',
    },
    agenda: {
      raise: async (_ferret, raised) => {
        cards.push(raised);
        return { ok: true, id: `A${String(cards.length)}` as never };
      },
      close: async () => undefined,
      promptOf: async () => 'a prompt',
    },
    notifier: { tell: async (_ferret, _agenda, message) => void told.push(message) },
    journal: { publish: async () => undefined, history: async () => [] },
    audit: { record: async () => undefined, saved: async () => undefined, stored: async () => undefined },
    clock: { now: nowMs },
    ids: { requestId: () => (made++).toString(16).padStart(32, '0') },
    timers: { after: async () => await new Promise<void>(() => undefined) },
    sessions: { ended: async () => false, all: async () => [FERRET] },
    values,
    redact: async text => values.scrubAll(text),
    logins: new SavedLoginsThroughHook(() => saved),
    scripts: { scriptedOrigins: () => ({ hosts: new Map<string, number>() }) },
  });

  /** What the site shows a window that opens now: its login pages, or its home once it holds the sign-in. */
  let site = options.site;

  // ── Browsers ─────────────────────────────────────────────────────────────────────────────────────────────
  const why: string[] = [];
  const doors = new SignInDoors({
    vault: () => ({
      openSignIn: async (ferret, ask) => await inputs.signIns.open(ferret, ask),
    }),
    guide: () => guide,
    profileOf: async () => PROFILE,
    secure: async () => false,
    acts: new TabActs(),
    // Each name is one element of the page as it stands now.
    boxes: async (_ferret, id, named) => {
      const page = pages.get(id);
      if (page === undefined) return undefined;
      return {
        lifetime: page.lifetime.id,
        navigationId: page.document,
        boxes: named.map(box => ({
          frameId: 'main',
          backendNodeId: (box.kind === 'ref' ? box.ref : box.selector).includes('password') ? 2 : 1,
        })),
      };
    },
    why: word => void why.push(word),
    tabOf: ({ ferret, page, identity }) =>
      new RecoveryPage(browser, act, { sessionId: ferret, page, identity, from: '', origin: '' }, control(page)),
    sleep,
    nowMs,
    window: {
      allowed: async () => true,
      open: async ask => {
        opened.push(ask.url);
        const page = new MadeUpPage(`pg-${String(windows.length + 2)}`, site);
        windows.push(page);
        pages.set(page.id, page);
        return { id: page.id, lifetime: page.lifetime } as never;
      },
      close: async (_ferret, page) => {
        pages.get(page)?.lifetime.end();
        pages.delete(page);
      },
    },
  });
  const carded: unknown[] = [];
  const recovery = new LoginRecovery({
    guide: () => guide,
    browser,
    act,
    sleep,
    nowMs,
    profileOf: async () => PROFILE,
    whole: async ask => await doors.whole(ask),
    raise: async (_ferret, raise) => {
      carded.push(raise);
      return { outcome: 'refused', settled: Promise.resolve('refused') };
    },
  });
  const signInTool = new SignInTool({
    accounts: { listing },
    links,
    choice: { of: async () => ({ defaults: {} }) as never },
    switchOf,
    profileOf: async () => PROFILE,
    need: async (ferret, chain) => await grants.need(ferret, chain),
    cap: new CallCap(10, 3_600_000, nowMs),
    machine: async () => ({ status: 'stopped', why: 'the old road was taken' }),
    fresh: async ask => await doors.fresh({ ...ask }),
    strength: () => 'app',
    covered: (ferret, chain) => grants.covers(ferret, chain),
  });

  const until = async (what: string, done: () => boolean | Promise<boolean>): Promise<void> => {
    for (let turn = 0; turn < 2_000; turn += 1) {
      if (await done()) return;
      await turns();
    }
    throw new Error(`never came: ${what}; what was said: ${why.join(', ') || 'nothing'}`);
  };
  const pending = async () => (await inputs.list(HOST, FERRET)).filter(each => each.state === 'pending');
  /** The one request that asks now. */
  const request = async () => {
    await until('a request that asks', async () => (await pending()).some(each => each.signIn?.phase === 'ask'));
    const all = await pending();
    if (all.length !== 1 || all[0] === undefined) throw new Error(`${String(all.length)} requests are open`);
    return all[0];
  };
  /** The owner's one press on the saved account, on the card as it stands. */
  const press = async (): Promise<void> => {
    const card = await request();
    await inputs.deliver(
      FERRET,
      card.id,
      {
        deliveryId: crypto.randomUUID() as never,
        observedDigest: card.observedDigest as string,
        entry: ACCOUNT,
        submit: true,
      } as InputDeliverBody,
      HOST,
    );
  };

  return {
    signIn,
    own,
    windows,
    opened,
    cards,
    carded,
    told,
    why,
    pending,
    request,
    press,
    until,
    recovery,
    /** `browser_request_input` on the ferret's own page, with the boxes the ferret names. */
    offer: async (...selectors: string[]) =>
      await doors.offer({
        ferret: FERRET,
        page: { id: own.id },
        boxes: selectors.map(selector => ({ kind: 'selector' as const, selector })),
      }),
    control,
    live: async () => await links.links(),
    presses,
    /** The site signed this profile in, or signed it out again: from now on a new window sees these pages. */
    siteShows: (stops: readonly Stop[]) => {
      site = stops;
    },
    /** The graph knows this profile signed in there before: what a session that ran out looks like. */
    knownHere: async () => void (await links.record([{ signIn: signIn.id, identity: PROFILE, how: 'filled' }])),
    sign: async (site: string) => {
      const answer = await signInTool.run(FERRET, { site });
      why.push(JSON.stringify(answer));
      return answer;
    },
    stop: async () => await inputs.signIns.abort((await request()).id, 'owner'),
  };
}

/** What the REAL Vault reads of an owner's list, through the real hook of Accounts: it throws when the Vault refuses the list. */
export async function readByTheVault(list: Pick<AccountList, 'accounts' | 'signIns'>) {
  const hook = new AccountsSavedLogins({
    logins: { accounts: { list: async () => list } } as never,
    choice: { of: async () => ({ defaults: {} }) as never },
  });
  return await new SavedLoginsThroughHook(() => hook).listing();
}
