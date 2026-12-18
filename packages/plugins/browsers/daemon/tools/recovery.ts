import type { InputRaise } from '@ferretry/core-vault/contract';
import type { ActRunner } from '@ferretry/kernel/contract';
import { loginAddress } from '../challenges/recognise.ts';
import type {
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserSignInLease,
} from '../../contract/port.ts';
import {
  RecoveryPage,
  type RecoveryBrowser,
  type RecoveryControl,
  type RecoverySnapshot,
  type Settled,
} from './recovery-page.ts';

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
 * ONE RECOVERY, ONE OWNER REQUEST. Recoveries are coalesced by (profile, sign-in root) BEFORE anything queues: an overlapping
 * call is told one is under way and starts nothing. The recovery outlives the ferret's act while the owner acts: past a card
 * or a hand-over it waits for that to settle (answered, refused, expired, cancelled, handed back), then reads the live page
 * and carries on with the SAME state (steps seen, chain destination, turn on the profile), so a refused request meets the
 * same wall and stops rather than asking again, and a later code challenge is a step of this recovery, not a second one.
 * The turn is released when the recovery ends (still capped by Accounts' hold limit); a crash releases it at once.
 *
 * ONLY A VERIFIED SIGN-IN IS LOGGED: `signed-back-in` is emitted once the live page shows the wall gone (same site, no
 * field, no login, chooser or verification) - after the owner's step too - never on a wall with no recognised next action.
 */

const MAX_STEPS = 8;
const SETTLE_MS = 250;
const SETTLE_TRIES = 12;

/**
 * What the Vault came to for one raise: typed by a standing rule, waiting for the owner, or refused. `settled` settles when
 * the request does (delivered, refused, expired or cancelled): the profile's sign-in turn is kept until then.
 */
export interface RecoveryRaised {
  readonly outcome: 'filled' | 'asked' | 'refused';
  readonly settled: Settled;
}

export interface LoginRecoveryPorts {
  /** Accounts' guide, told to Browsers after start; absent until then, and `browser_open` is what it was. */
  readonly guide: () => BrowserIdentityGuide | undefined;
  readonly browser: RecoveryBrowser;
  readonly act: ActRunner;
  readonly raise: (ferret: string, raise: InputRaise) => Promise<RecoveryRaised>;
  readonly sleep: (ms: number) => Promise<void>;
  /** The live shared profile of the ferret's page (`BrowserProfileScopePort.profileOf`); `undefined`: incognito, throwaway, closed or foreign. */
  readonly profileOf: (ferret: string, page: string) => Promise<string | undefined>;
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
}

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

/** What the page shows now, so a step that changed nothing can be told from one the page has not answered yet. */
const shape = (facts: BrowserLoginFacts): string =>
  JSON.stringify([facts.host, facts.fields, facts.buttons.map(each => [each.selector, each.label])]);

/** One recovery's state, carried from its first step through every step the owner takes. */
interface Run {
  readonly page: RecoveryPage;
  readonly names: readonly string[];
  readonly seen: Set<string>;
  last?: RecoverySnapshot;
  destination?: Extract<BrowserRecoveryAct, { do: 'click' }>;
  did: number;
  step: number;
}

/** What one stretch of a recovery came to: the line for the ferret, and what the owner must settle before it goes on. */
interface Segment {
  readonly say: string | undefined;
  readonly until?: Settled;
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
  async identityFor(call: {
    readonly url?: string | undefined;
    readonly identity?: string | undefined;
  }): Promise<HeldSite | undefined> {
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
    const guide = this.ports.guide();
    if (guide === undefined) return undefined;
    // Only the page's live SHARED profile, and only the one that holds this site: incognito and throwaway pages never heal.
    const profile = await this.ports.profileOf(ask.sessionId, ask.page).catch(() => undefined);
    if (profile === undefined || profile !== ask.identity) return undefined;
    const key = JSON.stringify([profile, ask.from]);
    const under = this.active.get(key);
    if (under !== undefined)
      return under.owner
        ? `Sign-in recovery for ${ask.from} is already under way on this browser profile, with one request to the owner. Nothing more was started or asked; wait for it.`
        : undefined;
    const mine: Active = { owner: false };
    // Registered before any await below, so two overlapping acts cannot both pass.
    this.active.set(key, mine);
    const end = (): void => void this.active.delete(key);
    let held: { release: () => void } | undefined;
    try {
      // A page that needs nothing neither waits for the profile's turn nor takes it: only a login wall queues.
      if (!(await this.needsSignIn(guide, ask, control))) {
        end();
        return undefined;
      }
      // One login at a time per profile: this one starts when its turn comes, or says why it did not. It reads the page
      // and asks again once it has the turn, so a ferret that waited finds a profile the other one signed in.
      const turn: BrowserSignInLease = (await guide
        .beginSignIn?.({ ferret: ask.sessionId, page: ask.page })
        .catch(() => undefined)) ?? { release: () => undefined };
      if ('refused' in turn) {
        end();
        return turn.refused;
      }
      held = turn;
      const run: Run = {
        page: new RecoveryPage(this.ports.browser, this.ports.act, ask, control),
        names: await guide.names({ identity: ask.identity, from: ask.from }).catch(() => []),
        seen: new Set(),
        did: 0,
        step: 0,
      };
      const first = await this.drive(guide, ask, run);
      if (first.until === undefined) {
        turn.release();
        end();
        return first.say;
      }
      // The owner is acting (a card is open, a page is handed over): the recovery, its turn and its state go on until
      // that settles, then the live page is read again.
      mine.owner = true;
      void this.resume(guide, ask, run, first.until, () => {
        turn.release();
        end();
      });
      return first.say;
    } catch (error) {
      held?.release();
      end();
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
        await waiting.catch(() => undefined);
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

  private async drive(guide: BrowserIdentityGuide, ask: LoginRecoveryAsk, run: Run): Promise<Segment> {
    const { page, names, seen } = run;
    while (run.step < MAX_STEPS) {
      run.step += 1;
      const snapshot = await this.settled(page, names, run.last);
      if (snapshot === undefined)
        return { say: 'Sign-in recovery stopped: the page could not be verified. Read the page.' };
      const { facts } = snapshot;
      run.last = snapshot;
      const origin = new URL(facts.url).origin;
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
      const act = await guide.next({ ferret: ask.sessionId, identity: ask.identity, from: ask.from, facts });
      if (act.do === 'none') return { say: run.did === 0 ? undefined : await this.ended(guide, ask, facts) };
      const key = JSON.stringify([act, shape(facts)]);
      if (seen.has(key))
        return { say: `Sign-in recovery stopped at ${facts.host}: the page did not change. Read the page.` };
      seen.add(key);
      run.did += 1;
      if (act.do === 'hand-over') {
        const handed = await page.handOver(snapshot);
        const say =
          act.because === 'authority'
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
      const raised = await this.ports.raise(ask.sessionId, this.card(ask, facts, act));
      delete run.destination;
      if (raised.outcome === 'asked')
        return {
          say: `Sign-in recovery reached the login at ${facts.host}. No standing rule covers it, so the owner has an input request to answer; wait with input_wait. Nothing was typed.`,
          until: raised.settled,
        };
      if (raised.outcome === 'refused')
        return { say: `Sign-in recovery stopped at ${facts.host}: the input request was refused.` };
    }
    return { say: `Sign-in recovery stopped after ${String(MAX_STEPS)} steps. Read the page.` };
  }

  private async ended(guide: BrowserIdentityGuide, ask: LoginRecoveryAsk, facts: BrowserLoginFacts): Promise<string> {
    // VERIFIED only: the live page is the site again with nothing left to do. A same-site wall with no field and no
    // recognised next action is still a wall, and is never logged as a success.
    const back =
      facts.host === ask.from &&
      facts.fields.length === 0 &&
      !facts.login &&
      !facts.chooser &&
      !facts.passwordForm &&
      !facts.verify;
    // Never silent: Accounts puts the sign-back-in on the security log (names only). A log that cannot take it is said so.
    const logged =
      back && guide.signedBack !== undefined
        ? await guide.signedBack({ ferret: ask.sessionId, identity: ask.identity, host: ask.from }).then(
            () => true,
            () => false,
          )
        : true;
    return back
      ? `${ask.from} had logged out; it is signed back in (identity ${ask.identity}).${logged ? '' : ' The security log could not take a note of it.'}`
      : `Sign-in recovery stopped at ${facts.host}. Read the page.`;
  }

  private card(
    ask: LoginRecoveryAsk,
    facts: BrowserLoginFacts,
    act: Extract<BrowserRecoveryAct, { readonly do: 'raise' }>,
  ): InputRaise {
    return {
      target: { kind: 'page', key: ask.page },
      prompt: `Sign back in to ${facts.host}`,
      fields: facts.fields.map(field => ({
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
