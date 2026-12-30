import type { InputRaise } from '@ferretry/core-vault/contract';
import type { ActRunner } from '@ferretry/kernel/contract';
import { loginAddress } from '../challenges/recognise.ts';
import type {
  BrowserSeenStep,
  BrowserClearedSignIn,
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserSignInLease,
  BrowserStopChoice,
} from '../../contract/port.ts';
import {
  RecoveryPage,
  type RecoveryBrowser,
  type RecoveryControl,
  type Outcome,
  type RecoverySnapshot,
  type Settled,
} from './recovery-page.ts';

export type { Outcome } from './recovery-page.ts';

/**
 * A PAGE THAT OPENS ON A LOGIN IS SIGNED BACK IN, STEP BY STEP, BY WHAT ACCOUNTS SAYS (W-124 U7). Browsers' half of the
 * recovery: it reads the page's login facts (`recognise.ts`), asks Accounts' guide for the one next step and does exactly
 * that, then reads the page again. Accounts decides and logs; this presses and raises, and holds no account, no
 * provider and no value:
 *
 * - `click`: presses the selector the guide named, on the page the ferret just opened and nowhere else.
 * - `raise`: raises the Vault's ordinary input card on the page. A standing rule the owner made types it (the value goes
 *   from the Vault to the page and never through here), and with no rule the card waits for the owner and nothing is typed.
 * - `hand-over`: a passkey or "verify it's you" is a person's; nothing is pressed, and the ferret is told so.
 * It never reads a field's value, never runs for a page the ferret did not open, and stops at the first step it cannot
 * take, at a card that waits for the owner, or after {@link MAX_STEPS}.
 *
 * THE PROFILE'S TURN IS TAKEN LAZILY: a page whose next step is none returns at once, with no lock and no wait. Only a login
 * wall takes the turn, and it reads the page and asks again once it has it.
 *
 * ONLY THE SHARED PROFILE HEALS: the page's live profile (`profileOf`) must be the identity that holds the site. An incognito
 * or throwaway page has none and is never recovered, whatever its page id says.
 *
 * ONE RECOVERY, ONE OWNER REQUEST. Recoveries are coalesced by (profile, sign-in ROOT), the root Accounts resolves for the site
 * (the provider's sign-in for a site that goes through one), BEFORE the turn is taken: two sites under one provider share one
 * recovery, and an overlapping call is told one is under way and starts nothing. The recovery outlives the ferret's act while
 * the owner acts: past a card or a hand-over it waits for the OUTCOME. Only `answered` goes on; a refusal, an expiry, a
 * cancel and a polling timeout all STOP it (a timeout is never an answer), and nothing is logged. The same state carries on
 * (steps seen, chain destination, turn) after an answer. The Vault's chain continuation needs the first card's agenda id,
 * which its port does not give Browsers, so a SECOND step that needs the owner is never a second unlinked request: the page
 * is handed to the owner instead (once), and a third stops.
 *
 * THE TURN MUST BE VALID FOR EVERY ACTION. The lease Accounts gives is capped, and the owner's wait starts after it was
 * issued, so before each step (and on every resume) the lease is asked whether it is still the profile's. If it ended the
 * recovery STOPS: nothing is pressed, typed or raised under a turn another recovery may now hold.
 *
 * EACH STEP IS READ AND ACTED ON ONLY WHEN IT IS READ (W1-16): Accounts decides from the step reader's reading (a fill only for a
 * confident step the account holds every field of; a pick only of the cleared account's own entry; a consent press only when
 * the screen asks nothing the recipe did not record) and anything else comes back as a hand-over that says the step and why.
 * After EVERY step the page is read again and, once it shows the site with nothing left to do, the run ends there on the
 * identity observer's fresh proof, whatever steps the recipe still lists. The steps read (kind, exact origin, a consent
 * screen's lines; never a value) are told to Accounts once per stretch, which may propose the order to the owner.
 *
 * ONLY A VERIFIED SIGN-IN IS LOGGED: `signed-back-in` is emitted when the live page shows the wall gone (same site, no field,
 * no login, chooser or verification) AND the identity observer says the page is signed in there (a saved login was delivered
 * and the page moved on). A page that merely shows no login control is not proof. After an owner's step the page may come
 * back to the original site from a provider; that return is accepted, while the first landing on a provider is still checked.
 */

const MAX_STEPS = 8;
const SETTLE_MS = 250;
const SETTLE_TRIES = 12;
const VERIFY_TRIES = 4;

/**
 * What the Vault came to for one raise: typed by a standing rule, waiting for the owner, or refused. `settled` settles when
 * the request does (delivered, refused, expired or cancelled): the profile's sign-in turn is kept until then.
 */
export interface RecoveryRaised {
  readonly outcome: 'filled' | 'asked' | 'refused';
  readonly settled: Settled;
  /** The owner's request, once one is open: its id, for the machine's own sign-in to tell the ferret (names the request, never a value). */
  readonly request?: string;
}

/**
 * How one recovery came out, for a caller that needs more than a sentence (the machine's own window, W1-14): `signed-in`
 * only on the identity observer's fresh proof; `waiting` while the owner has a request or the page; `stopped` for anything
 * else it could not do; `nothing` when no login was showing, which proves nothing about being signed in.
 */
export interface RecoveryResult {
  readonly kind: 'signed-in' | 'waiting' | 'stopped' | 'nothing';
  readonly say: string | undefined;
  /** The open request's id, for `waiting` on a card. */
  readonly request?: string;
}

export interface LoginRecoveryPorts {
  /** Accounts' guide, told to Browsers after start; absent until then, and `browser_open` is what it was. */
  readonly guide: () => BrowserIdentityGuide | undefined;
  readonly browser: RecoveryBrowser;
  readonly act: ActRunner;
  readonly raise: (ferret: string, raise: InputRaise) => Promise<RecoveryRaised>;
  /**
   * THE WHOLE SIGN-IN AS ONE REQUEST (the third door into the Vault's run): for a saved account that is Ask first, on the ferret's own
   * page, the Vault's one request in place of a card for this step alone. The recovery lends its turn (`live`) and releases it once.
   * Nothing back: no run opened, and the card is raised as it always was.
   */
  readonly whole?: (ask: {
    readonly ferret: string;
    readonly page: string;
    readonly signIn: string;
    readonly identity: string;
    readonly origin: string;
    readonly live?: () => boolean;
  }) => Promise<
    | { readonly request: string; readonly sentence: string; readonly settled: Promise<'answered' | 'refused'> }
    | undefined
  >;
  readonly sleep: (ms: number) => Promise<void>;
  /**
   * Whether this ferret was STARTED in secure browser mode, as the daemon holds it (Ferrets' record, never the call's arguments).
   * A secure ferret's pages have no profile to hold a sign-in: the graph is not asked and no login is recovered. Absent: none is.
   */
  readonly secure?: (sessionId: string) => Promise<boolean>;
  /** The daemon clock, in ms: when a recovery began, so only proof it produced counts. */
  readonly nowMs: () => number;
  /** The live shared profile of the ferret's page (`BrowserProfileScopePort.profileOf`); `undefined`: incognito, throwaway, closed or foreign. */
  readonly profileOf: (ferret: string, page: string) => Promise<string | undefined>;
  /**
   * Where the page is after each read of the recovery's own steps (the host trail, `HostTrail.landed`): a recovery drives the
   * page past the agent tools' notice of it, so without this the identity observer would see only the page's last stop, never
   * that it moved from the provider back to the site, and a sign-in it did could never be confirmed. Hosts only; absent, nothing is told.
   */
  readonly landed?: (page: string, url: string, lifetime: string) => void;
}

/** What the graph says of a site a ferret is opening. */
export interface HeldSite {
  readonly identity?: string;
  readonly refused?: string;
  readonly recover?: (sessionId: string, page: string, control: RecoveryControl) => Promise<string | undefined>;
}

/** The page a recovery signs back in: the ferret's own, by its key, in the identity that holds the site it opened. */
export interface LoginRecoveryAsk {
  readonly sessionId: string;
  /** Immutable id of the page the ferret just opened. */
  readonly page: string;
  readonly identity: string;
  readonly from: string;
  readonly origin: string;
  /** Only the machine's own window sets it: the sign-ins the owner cleared. A step that raises any other sign-in stops. */
  readonly cleared?: BrowserClearedSignIn;
}

/** What a finished stretch means to a caller: only a verified wall-gone is `signed-in`; an open owner part is `waiting`. */
const resultOf = (segment: Segment): RecoveryResult => {
  if (segment.signedIn === true) return { kind: 'signed-in', say: segment.say };
  if (segment.say === undefined) return { kind: 'nothing', say: undefined };
  return segment.until !== undefined && segment.request !== undefined
    ? { kind: 'waiting', say: segment.say, request: segment.request }
    : { kind: 'stopped', say: segment.say };
};

/** The turn ended (released, or dropped at its hold limit) while the recovery was waiting on the owner. */
const lost = (run: Run): boolean => run.turn.live?.() === false;

const hostOf = (url: string | undefined): string | undefined => {
  try {
    const parsed = url === undefined ? undefined : new URL(url);
    return parsed?.protocol === 'http:' || parsed?.protocol === 'https:' ? parsed.host.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

const FIELD_ID: Readonly<Record<BrowserLoginFacts['fields'][number]['role'], string>> = {
  username: 'username',
  password: 'password',
  code: 'code',
};
const SENSITIVITY = { username: 'plain', password: 'secret', code: 'code' } as const;

/** The exact origins a cleared node's recipe is bound to; none for a node the owner has not bound (or one that is not there). */
const boundTo = (cleared: BrowserClearedSignIn, node: string): readonly string[] =>
  Object.hasOwn(cleared.hosts, node) ? (cleared.hosts[node] as readonly string[]) : [];

/**
 * The host a step must not run on, or nothing when it may (W1-15). A step that raises a sign-in runs on that sign-in's hosts;
 * any other step (a press, a hand-over) on the hosts of the nodes the owner cleared. Both the page's top-level origin and the
 * origin of the document the step acts in must be one of them, compared as the same string: a subdomain, a look-alike, another
 * port or scheme, and a redirect all land elsewhere. An origin the browser could not tell is never one of them.
 */
function unexpectedHost(
  cleared: BrowserClearedSignIn,
  act: BrowserRecoveryAct,
  facts: BrowserLoginFacts,
  top: string | undefined,
): string | undefined {
  const bound =
    act.do === 'raise' ? boundTo(cleared, act.signIn) : cleared.nodes.flatMap(node => boundTo(cleared, node));
  for (const origin of [top, new URL(facts.url).origin])
    if (origin === undefined || !bound.includes(origin))
      return origin === undefined ? facts.host : new URL(origin).host;
  return undefined;
}

/** The page is the site itself with no field, login, chooser or verification showing: the wall is gone. */
const siteClear = (facts: BrowserLoginFacts, ask: LoginRecoveryAsk): boolean =>
  facts.host === ask.from &&
  facts.fields.length === 0 &&
  !facts.login &&
  !facts.chooser &&
  !facts.passwordForm &&
  !facts.verify;

/** Adds the step the page is at to the order read (each kind once per origin); an unknown step is not one. */
function noteStep(order: BrowserSeenStep[], reading: BrowserLoginFacts['step'], origin: string): void {
  if (reading === undefined || reading.kind === 'unknown') return;
  const asks = reading.kind === 'consent' ? reading.asks : undefined;
  const limits = reading.kind === 'password' || reading.kind === 'login' ? reading.limits : undefined;
  const step = {
    origin,
    kind: reading.kind,
    ...(asks === undefined ? {} : { asks }),
    ...(limits === undefined ? {} : { limits }),
  };
  const at = order.findIndex(each => each.origin === origin && each.kind === reading.kind);
  if (at === -1) order.push(step);
  else if (asks !== undefined)
    order[at] = { origin, kind: reading.kind, asks: [...new Set([...(order[at]?.asks ?? []), ...asks])] };
  else if (limits !== undefined) order[at] = step;
}

/** What the page shows now, so a step that changed nothing can be told from one the page has not answered yet. */
const shape = (facts: BrowserLoginFacts): string =>
  JSON.stringify([facts.host, facts.fields, facts.buttons.map(each => [each.selector, each.label])]);

/** The profile's turn as a recovery holds it: released once, and valid only while Accounts says it is still ours. */
interface Turn {
  readonly release: () => void;
  readonly live?: () => boolean;
}

const UNCLEARED =
  'Sign-in recovery stopped: the next sign-in is not one the owner allowed for this request. Nothing more was pressed, typed or raised. Read the page.';

const TURN_ENDED =
  'Sign-in recovery stopped: its turn on this browser profile ended before it could go on. Nothing more was pressed, typed or raised. Read the page.';

/** One recovery's state, carried from its first step through every step the owner takes. */
interface Run {
  readonly page: RecoveryPage;
  readonly turn: Turn;
  /** The owner has a Vault card open or answered in this recovery. */
  carded: boolean;
  /** The page was handed to the owner in this recovery. */
  handed: boolean;
  /** The owner has this recovery's one stop request (W1-17): a second stop is never a second request. */
  stopped: boolean;
  /** The owner answered a step: the page may now come back to the original site. */
  answered: boolean;
  readonly names: readonly string[];
  readonly seen: Set<string>;
  last?: RecoverySnapshot;
  /** The steps read so far, in order, once each (kind + exact origin); a consent screen keeps the lines it asked for. */
  readonly order: BrowserSeenStep[];
  /** The order as last told to Accounts, so the same order is told once. */
  told: string;
  destination?: Extract<BrowserRecoveryAct, { do: 'click' }>;
  did: number;
  step: number;
  /** When this recovery began (ms): a "signed in" mark older than this proves nothing about it. */
  readonly startedAt: number;
}

/** What one stretch of a recovery came to: the line for the ferret, and what the owner must settle before it goes on. */
interface Segment {
  readonly say: string | undefined;
  readonly until?: Settled;
  /** The wall was gone AND the identity observer vouched for it since this recovery began. */
  readonly signedIn?: true;
  readonly request?: string;
  /** The whole sign-in went to one request that the Vault's run carries: that run keeps its own way, so the order read here is not told to Accounts. */
  readonly whole?: true;
}

/** A recovery under way for one (profile, sign-in root): `owner` once it waits on the owner's request. */
interface Active {
  owner: boolean;
}

export class LoginRecovery {
  /** Recoveries under way, by profile and sign-in root: an overlapping call joins this one instead of queuing another. */
  private readonly active = new Map<string, Active>();

  constructor(private readonly ports: LoginRecoveryPorts) {}

  /**
   * Which identity holds the site the ferret asked to open, as the graph says, and how to sign its page back in. `refused`
   * is the answer when several identities hold it and none was named: nothing is opened or pressed. `undefined`: nothing
   * can say (no guide yet, no address, no site held), and `browser_open` is what it was.
   */
  async identityFor(
    call: {
      readonly url?: string | undefined;
      readonly identity?: string | undefined;
      readonly incognito?: boolean | undefined;
    },
    sessionId?: string,
  ): Promise<HeldSite | undefined> {
    // A page that keeps nothing (an explicit incognito one, or any page of a secure ferret) never consults the sign-in tree, so
    // no identity choice is disclosed and no login is recovered. A secure setting that cannot be read counts as secure.
    if (call.incognito === true) return undefined;
    if (sessionId !== undefined && (await this.ports.secure?.(sessionId).catch(() => true)) === true) return undefined;
    const { identity: named } = call;
    const host = hostOf(call.url);
    const guide = this.ports.guide();
    if (host === undefined || guide === undefined) return undefined;
    const answer = await guide.identityFor(host).catch(() => undefined);
    if (answer === undefined || 'none' in answer) return undefined;
    if ('ambiguous' in answer)
      return named === undefined
        ? {
            refused: `Not opened: the sign-in for ${host} lives in more than one browser identity (${answer.ambiguous.join(', ')}). Open it again and name the one to use with identity.`,
          }
        : undefined;
    if (named !== undefined && named !== answer.identity) return undefined;
    const { identity } = answer;
    return {
      identity,
      recover: async (sessionId, page, control) =>
        await this.recover(
          { sessionId, page, identity, from: host, origin: new URL(call.url as string).origin },
          control,
        ),
    };
  }

  /** Signs the page back in when it shows a login the graph holds; the line to tell the ferret, or nothing to say. */
  async recover(ask: LoginRecoveryAsk, control: RecoveryControl): Promise<string | undefined> {
    return (await this.signIn(ask, control)).say;
  }

  /**
   * {@link recover}, with how it came out. `over` is called exactly once when the whole recovery is over, whichever way it
   * ends (at once, or after the owner's part settles): the machine's own window closes there. It never throws.
   */
  async signIn(ask: LoginRecoveryAsk, control: RecoveryControl, over?: () => Promise<void>): Promise<RecoveryResult> {
    const finish = async (result: RecoveryResult): Promise<RecoveryResult> => {
      await over?.().catch(() => undefined);
      return result;
    };
    const nothing = (say?: string): RecoveryResult => ({ kind: 'nothing', say });
    const guide = this.ports.guide();
    if (guide === undefined) return await finish(nothing());
    // Only the page's live SHARED profile, and only the one that holds this site: incognito and throwaway pages never heal.
    const profile = await this.ports.profileOf(ask.sessionId, ask.page).catch(() => undefined);
    if (profile === undefined || profile !== ask.identity) return await finish(nothing());
    // The canonical sign-in ROOT, resolved before anything queues: two sites under one provider are one recovery.
    const root =
      (await guide.root?.({ identity: ask.identity, from: ask.from }).catch(() => undefined)) ?? `site:${ask.from}`;
    const key = JSON.stringify([profile, root]);
    const under = this.active.get(key);
    if (under !== undefined)
      return await finish(
        under.owner
          ? {
              kind: 'stopped',
              say: `Sign-in recovery for ${ask.from} is already under way on this browser profile (one sign-in, one request to the owner). Nothing more was started or asked; wait for it.`,
            }
          : nothing(),
      );
    const mine: Active = { owner: false };
    // Registered before any await below, so two overlapping acts cannot both pass.
    this.active.set(key, mine);
    const end = (): void => void this.active.delete(key);
    let held: Turn | undefined;
    try {
      // A page that needs nothing neither waits for the profile's turn nor takes it: only a login wall queues.
      if (!(await this.needsSignIn(guide, ask, control))) {
        end();
        return await finish(nothing());
      }
      // One login at a time per profile: this one starts when its turn comes, or says why it did not. It reads the page
      // and asks again once it has the turn, so a ferret that waited finds a profile the other one signed in.
      const lease: BrowserSignInLease = (await guide
        .beginSignIn?.({ ferret: ask.sessionId, page: ask.page })
        .catch(() => undefined)) ?? { release: () => undefined };
      if ('refused' in lease) {
        end();
        return await finish({ kind: 'stopped', say: lease.refused });
      }
      const turn: Turn = lease;
      held = turn;
      const run: Run = {
        page: new RecoveryPage(this.ports.browser, this.ports.act, ask, control),
        turn,
        carded: false,
        handed: false,
        stopped: false,
        answered: false,
        names: await guide.names({ identity: ask.identity, from: ask.from }).catch(() => []),
        seen: new Set(),
        order: [],
        told: '',
        did: 0,
        step: 0,
        startedAt: this.ports.nowMs(),
      };
      const first = await this.drive(guide, ask, run);
      if (first.until === undefined) {
        turn.release();
        end();
        return await finish(resultOf(first));
      }
      // The owner is acting (a card is open, a page is handed over): the recovery, its turn and its state go on until
      // that settles, then the live page is read again.
      mine.owner = true;
      void this.resume(guide, ask, run, first.until, () => {
        turn.release();
        end();
        void over?.().catch(() => undefined);
      });
      return resultOf(first);
    } catch (error) {
      held?.release();
      end();
      await over?.().catch(() => undefined);
      throw error;
    }
  }

  /** After the owner's step settles: read the live page and carry the same recovery on, until nothing waits on them. */
  private async resume(
    guide: BrowserIdentityGuide,
    ask: LoginRecoveryAsk,
    run: Run,
    first: Settled,
    done: () => void,
  ): Promise<void> {
    try {
      let waiting: Settled | undefined = first;
      while (waiting !== undefined) {
        // Only an answer goes on. A refusal, an expiry, a cancel, a closed page and a polling timeout all stop here.
        if ((await waiting.catch(() => 'timeout' as const)) !== 'answered') return;
        run.answered = true;
        waiting = (await this.drive(guide, ask, run)).until;
      }
    } catch {
      // The page went away or can no longer be verified: nothing was signed back in, so nothing is logged.
    } finally {
      done();
    }
  }

  /**
   * Whether the page shows something to sign in to, asked WITHOUT the profile's turn. A page that cannot be read or
   * verified here goes on to the turn and the full recovery, which says why. Nothing is pressed or raised.
   */
  private async needsSignIn(
    guide: BrowserIdentityGuide,
    ask: LoginRecoveryAsk,
    control: RecoveryControl,
  ): Promise<boolean> {
    const names = await guide.names({ identity: ask.identity, from: ask.from }).catch(() => []);
    const snapshot = await this.settled(
      new RecoveryPage(this.ports.browser, this.ports.act, ask, control),
      names,
      undefined,
    );
    if (snapshot === undefined) return true;
    const act = await guide.next({
      ferret: ask.sessionId,
      identity: ask.identity,
      from: ask.from,
      facts: snapshot.facts,
      probe: true,
    });
    return act.do !== 'none';
  }

  /** One stretch of steps, and then the order read is told to Accounts (once; never a value, never an error). */
  private async drive(guide: BrowserIdentityGuide, ask: LoginRecoveryAsk, run: Run): Promise<Segment> {
    let whole = false;
    try {
      const segment = await this.driveSteps(guide, ask, run);
      whole = segment.whole === true;
      return segment;
    } finally {
      const told = JSON.stringify(run.order);
      if (!whole && run.order.length > 0 && told !== run.told && guide.seen !== undefined) {
        run.told = told;
        await guide
          .seen({ ferret: ask.sessionId, identity: ask.identity, from: ask.from, steps: run.order })
          .catch(() => undefined);
      }
    }
  }

  private async driveSteps(guide: BrowserIdentityGuide, ask: LoginRecoveryAsk, run: Run): Promise<Segment> {
    const { page, names, seen } = run;
    while (run.step < MAX_STEPS) {
      if (lost(run)) return { say: TURN_ENDED };
      run.step += 1;
      const snapshot = await this.settled(page, names, run.last);
      if (snapshot === undefined)
        return { say: 'Sign-in recovery stopped: the page could not be verified. Read the page.' };
      const { facts } = snapshot;
      run.last = snapshot;
      const lifetime = page.lifetimeId;
      if (lifetime !== undefined) this.ports.landed?.(ask.page, facts.url, lifetime);
      const origin = new URL(facts.url).origin;
      // After the owner's step the page may be back on the original site: that return ends the provider leg. Before it, and
      // anywhere but the original origin, the destination check below is exactly what it was.
      if (run.answered && facts.host === ask.from && origin === ask.origin) delete run.destination;
      const { destination } = run;
      if (facts.host === ask.from && origin !== ask.origin)
        return { say: 'Sign-in recovery stopped: the site origin changed. Read the page.' };
      if (
        destination !== undefined &&
        ((!destination.origins.includes(origin) && (destination.provider || origin !== ask.origin)) ||
          (destination.provider && !loginAddress(facts.url)))
      )
        return {
          say: 'Sign-in recovery stopped: the provider click landed outside the authorized sign-in destination. Read the page.',
        };
      noteStep(run.order, facts.step, origin);
      // After every step: a page that is the site again with nothing to do ends the run here, on the observer's fresh proof,
      // whatever steps the recipe still lists (W1-16).
      if (run.did > 0 && siteClear(facts, ask)) return await this.ended(guide, ask, facts, run);
      const act = await guide.next({ ferret: ask.sessionId, identity: ask.identity, from: ask.from, facts });
      if (act.do === 'none') return run.did === 0 ? { say: undefined } : await this.ended(guide, ask, facts, run);
      if (act.do === 'raise' && ask.cleared !== undefined && !ask.cleared.nodes.includes(act.signIn))
        return { say: UNCLEARED };
      // A step runs only on a host its recipe is bound to (W1-15): the page's origin AND the document it acts in, exactly.
      const stray = ask.cleared === undefined ? undefined : unexpectedHost(ask.cleared, act, facts, snapshot.top);
      if (stray !== undefined) {
        const say = `unexpected host ${stray}`;
        return (await this.stopForOwner(guide, ask, run, snapshot, 'host', say)) ?? { say };
      }
      if (lost(run)) return { say: TURN_ENDED };
      // A login wall is showing: the page is signed out, so any earlier "signed in" proof for it is void.
      await guide.walled?.({ page: ask.page, identity: ask.identity, host: ask.from }).catch(() => undefined);
      const key = JSON.stringify([act, shape(facts)]);
      if (seen.has(key))
        return { say: `Sign-in recovery stopped at ${facts.host}: the page did not change. Read the page.` };
      seen.add(key);
      run.did += 1;
      if (act.do === 'hand-over') {
        // The machine's own window stopped: the owner gets ONE request with a picture, in place of a hand-over nobody was told of.
        if (act.stop !== undefined) {
          const owner = await this.stopForOwner(guide, ask, run, snapshot, act.stop.step, act.stop.why);
          if (owner !== undefined) return owner;
        }
        if (run.handed)
          return {
            say: `Sign-in recovery stopped at ${facts.host}: the page was already handed to the owner once. Read the page.`,
          };
        run.handed = true;
        const handed = await page.handOver(snapshot);
        const say =
          act.stop !== undefined
            ? `Sign-in recovery stopped at ${facts.host}: at the ${act.stop.step} step, ${act.stop.why}. The page was handed to the owner; wait for them.`
            : act.because === 'authority'
              ? `Sign-in recovery stopped at ${facts.host}: no approval the owner already gave covers signing in through this provider, so nothing was pressed. The page was handed to the owner; wait for them.`
              : `Sign-in recovery stopped at ${facts.host}: it asks for a passkey or to verify it is you. The page was handed to the owner; wait for them.`;
        return handed === undefined ? { say } : { say, until: handed.handedBack };
      }
      if (act.do === 'click') {
        await page.click(act, snapshot);
        run.destination = act;
        continue;
      }
      await page.check(snapshot);
      if (lost(run)) return { say: TURN_ENDED };
      if (run.carded) {
        // The owner already has this recovery's request. A second card would be an unlinked one (the Vault's chain needs the
        // first card's agenda id, which Browsers is not given), so the page goes to the owner instead, once.
        if (run.handed)
          return {
            say: `Sign-in recovery stopped at ${facts.host}: it needs the owner again and the page was already handed over. Read the page.`,
          };
        run.handed = true;
        const handed = await page.handOver(snapshot);
        const say = `Sign-in recovery reached another step at ${facts.host} that needs the owner. The request already open is this recovery's one request, so no second one was raised. The page was handed to the owner; wait for them.`;
        return handed === undefined ? { say } : { say, until: handed.handedBack };
      }
      // THE WHOLE SIGN-IN AS ONE REQUEST: only on the ferret's own page (never the machine's window), nothing carded or handed in this run,
      // and the page at the address the ferret opened. Any refusal opens nothing, and the card below is raised as it always was.
      if (
        act.whole === true &&
        ask.cleared === undefined &&
        !run.carded &&
        !run.handed &&
        origin === ask.origin &&
        this.ports.whole !== undefined
      ) {
        const whole = await this.ports
          .whole({
            ferret: ask.sessionId,
            page: ask.page,
            signIn: act.signIn,
            identity: ask.identity,
            origin: ask.origin,
            ...(run.turn.live === undefined ? {} : { live: run.turn.live }),
          })
          .catch(() => undefined);
        if (whole !== undefined) {
          run.carded = true;
          return { say: whole.sentence, until: whole.settled, request: whole.request, whole: true };
        }
      }
      const raised = await this.ports.raise(ask.sessionId, this.card(ask, facts, act));
      delete run.destination;
      if (raised.outcome === 'asked') {
        run.carded = true;
        return {
          say: `Sign-in recovery reached the login at ${facts.host}. No standing rule covers it, so the owner has an input request to answer; wait with input_wait. Nothing was typed.`,
          until: raised.settled,
          ...(raised.request === undefined ? {} : { request: raised.request }),
        };
      }
      if (raised.outcome === 'refused')
        return { say: `Sign-in recovery stopped at ${facts.host}: the input request was refused.` };
    }
    return { say: `Sign-in recovery stopped after ${String(MAX_STEPS)} steps. Read the page.` };
  }

  /**
   * THE MACHINE STOPPED (W1-17): in its own window, a stop is ONE request for the owner with the machine's picture of the window
   * (Accounts raises it; the picture is held there until it settles). Settled by the owner's choice: "I'll finish it" hands the
   * window over and, when it is handed back, the recovery reads the page again and verifies signed-in; "Stop" ends the recovery
   * (the window closes and Accounts tells the ferret). Nothing: not the machine's window, no guide to raise it, one already
   * raised, or it could not be raised: the stop is then what it always was (hand over, tell the ferret).
   */
  private async stopForOwner(
    guide: BrowserIdentityGuide,
    ask: LoginRecoveryAsk,
    run: Run,
    snapshot: RecoverySnapshot,
    step: string,
    why: string,
  ): Promise<Segment | undefined> {
    if (ask.cleared === undefined || guide.stopped === undefined || run.stopped || run.handed) return undefined;
    const picture = await run.page.picture(snapshot);
    const raised = await guide
      .stopped({
        ferret: ask.sessionId,
        identity: ask.identity,
        host: snapshot.facts.host,
        step,
        why,
        signIn: ask.cleared.signIn,
        ...(picture === undefined ? {} : { picture }),
      })
      .catch(() => undefined);
    if (raised === undefined) return undefined;
    run.stopped = true;
    run.did += 1;
    return {
      say: `Sign-in recovery stopped at ${snapshot.facts.host}: at the ${step} step, ${why}. The owner has one request with a picture of the window; wait with input_wait. Nothing more was typed or pressed.`,
      request: raised.request,
      until: this.afterStop(run, snapshot, raised.choice),
    };
  }

  /** The owner's choice for a stop, as the recovery's own wait: only a finished hand-over goes on (and is then verified). */
  private async afterStop(run: Run, snapshot: RecoverySnapshot, choice: Promise<BrowserStopChoice>): Promise<Outcome> {
    if ((await choice.catch(() => 'gone' as const)) !== 'finish') return 'refused';
    try {
      run.handed = true;
      const handed = await run.page.handOver(snapshot);
      return handed === undefined ? 'refused' : await handed.handedBack.catch(() => 'timeout' as const);
    } catch {
      return 'refused';
    }
  }

  private async ended(
    guide: BrowserIdentityGuide,
    ask: LoginRecoveryAsk,
    facts: BrowserLoginFacts,
    run: Run,
  ): Promise<Segment> {
    // VERIFIED only: the live page is the site again with nothing left to do, AND the identity observer saw this page signed
    // in there. A same-site wall with no field and no recognised next action is still a wall; a page with no login control
    // is not proof either. Neither is ever logged as a success.
    const clear = siteClear(facts, ask);
    if (clear && !(await this.verified(guide, ask, run)))
      return {
        say: `Sign-in recovery stopped at ${facts.host}: no login is showing, but Ferretry could not confirm you are signed in, so nothing was logged. Read the page.`,
      };
    const back = clear;
    // Never silent: Accounts puts the sign-back-in on the security log (names only). A log that cannot take it is said so.
    const logged =
      back && guide.signedBack !== undefined
        ? await guide.signedBack({ ferret: ask.sessionId, identity: ask.identity, host: ask.from }).then(
            () => true,
            () => false,
          )
        : true;
    return back
      ? {
          say: `${ask.from} had logged out; it is signed back in (identity ${ask.identity}).${logged ? '' : ' The security log could not take a note of it.'}`,
          signedIn: true,
        }
      : { say: `Sign-in recovery stopped at ${facts.host}. Read the page.` };
  }

  /** The identity observer's word that this page is signed in at the site, asked a few times: its notice may land just after the page. */
  private async verified(guide: BrowserIdentityGuide, ask: LoginRecoveryAsk, run: Run): Promise<boolean> {
    if (guide.signedIn === undefined) return false;
    for (let attempt = 0; attempt < VERIFY_TRIES; attempt += 1) {
      if (
        await guide
          .signedIn({ page: ask.page, identity: ask.identity, host: ask.from, since: run.startedAt })
          .catch(() => false)
      )
        return true;
      await this.ports.sleep(SETTLE_MS);
    }
    return false;
  }

  private card(
    ask: LoginRecoveryAsk,
    facts: BrowserLoginFacts,
    act: Extract<BrowserRecoveryAct, { readonly do: 'raise' }>,
  ): InputRaise {
    return {
      target: { kind: 'page', key: ask.page },
      prompt: `Sign back in to ${facts.host}`,
      fields: (act.fields ?? facts.fields).map(field => ({
        id: FIELD_ID[field.role],
        sensitivity: SENSITIVITY[field.role],
        element: { kind: 'selector' as const, selector: field.selector },
      })),
      submit: 'offer-owner',
      secretHint: act.signIn,
    };
  }

  /** The page's facts, read again until they differ from `before` (a step has landed) or the wait is over. */
  private async settled(
    page: RecoveryPage,
    names: readonly string[],
    before: RecoverySnapshot | undefined,
  ): Promise<RecoverySnapshot | undefined> {
    let snapshot: RecoverySnapshot | undefined;
    for (let attempt = 0; attempt < SETTLE_TRIES; attempt += 1) {
      // Navigation can temporarily make the guard unreadable. Every retry runs the full guard afresh;
      // a refusal never supplies facts, and the previous document's facts are never reused.
      snapshot = await page.read(names).catch(() => undefined);
      if (
        snapshot !== undefined &&
        (before === undefined || snapshot.document !== before.document || shape(snapshot.facts) !== shape(before.facts))
      )
        return snapshot;
      await this.ports.sleep(SETTLE_MS);
    }
    return snapshot;
  }
}
