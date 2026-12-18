import type { InputRaise } from '@ferretry/core-vault/contract';
import type { ActRunner } from '@ferretry/kernel/contract';
import { loginAddress } from '../challenges/recognise.ts';
import type { BrowserIdentityGuide, BrowserLoginFacts, BrowserRecoveryAct } from '../../contract/port.ts';
import { RecoveryPage, type RecoveryBrowser, type RecoveryControl, type RecoverySnapshot } from './recovery-page.ts';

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
 */

const MAX_STEPS = 8;
const SETTLE_MS = 250;
const SETTLE_TRIES = 12;

/** What the Vault came to for one raise: typed by a standing rule, waiting for the owner, or refused. */
type RecoveryRaised = 'filled' | 'asked' | 'refused';

export interface LoginRecoveryPorts {
  /** Accounts' guide, told to Browsers after start; absent until then, and `browser_open` is what it was. */
  readonly guide: () => BrowserIdentityGuide | undefined;
  readonly browser: RecoveryBrowser;
  readonly act: ActRunner;
  readonly raise: (ferret: string, raise: InputRaise) => Promise<RecoveryRaised>;
  readonly sleep: (ms: number) => Promise<void>;
  /**
   * Whether this ferret was STARTED in secure browser mode, as the daemon holds it (Ferrets' record, never the call's arguments).
   * A secure ferret's pages have no profile to hold a sign-in: the graph is not asked and no login is recovered. Absent: none is.
   */
  readonly secure?: (sessionId: string) => Promise<boolean>;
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

export class LoginRecovery {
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
    const guide = this.ports.guide();
    if (guide === undefined) return undefined;
    const seen = new Set<string>();
    const names = await guide.names({ identity: ask.identity, from: ask.from }).catch(() => []);
    const page = new RecoveryPage(this.ports.browser, this.ports.act, ask, control);
    let last: RecoverySnapshot | undefined;
    let destination: Extract<BrowserRecoveryAct, { do: 'click' }> | undefined;
    let did = 0;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const snapshot = await this.settled(page, names, last);
      if (snapshot === undefined) return 'Sign-in recovery stopped: the page could not be verified. Read the page.';
      const { facts } = snapshot;
      last = snapshot;
      const origin = new URL(facts.url).origin;
      if (facts.host === ask.from && origin !== ask.origin)
        return 'Sign-in recovery stopped: the site origin changed. Read the page.';
      if (
        destination !== undefined &&
        ((!destination.origins.includes(origin) && (destination.provider || origin !== ask.origin)) ||
          (destination.provider && !loginAddress(facts.url)))
      )
        return 'Sign-in recovery stopped: the provider click landed outside the authorized sign-in destination. Read the page.';
      const act = await guide.next({ ferret: ask.sessionId, identity: ask.identity, from: ask.from, facts });
      if (act.do === 'none') return did === 0 ? undefined : this.ended(ask, facts);
      const key = JSON.stringify([act, shape(facts)]);
      if (seen.has(key)) return `Sign-in recovery stopped at ${facts.host}: the page did not change. Read the page.`;
      seen.add(key);
      if (act.do === 'hand-over') {
        await page.handOver(snapshot);
        return `Sign-in recovery stopped at ${facts.host}: it asks for a passkey or to verify it is you. The page was handed to the owner; wait for them.`;
      }
      did += 1;
      if (act.do === 'click') {
        await page.click(act, snapshot);
        destination = act;
        continue;
      }
      await page.check(snapshot);
      const raised = await this.ports.raise(ask.sessionId, this.card(ask, facts, act));
      destination = undefined;
      if (raised === 'asked')
        return `Sign-in recovery reached the login at ${facts.host}. No standing rule covers it, so the owner has an input request to answer; wait with input_wait. Nothing was typed.`;
      if (raised === 'refused') return `Sign-in recovery stopped at ${facts.host}: the input request was refused.`;
    }
    return `Sign-in recovery stopped after ${String(MAX_STEPS)} steps. Read the page.`;
  }

  private ended(ask: LoginRecoveryAsk, facts: BrowserLoginFacts): string {
    const back = facts.host === ask.from && facts.fields.length === 0;
    return back
      ? `${ask.from} had logged out; it is signed back in (identity ${ask.identity}).`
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
