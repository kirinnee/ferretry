import type {
  BrowserIdentityAnswer,
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserSignInLease,
} from '@ferretry/plugin-browsers/contract';
import { type AccountList, type IdentityLink, placeHosts, type SignInSummary } from '../../contract/routes/index.ts';
import { resolveIdentity, recoveryPlan } from './identity-graph.ts';
import { decideStep } from './recipe-step.ts';
import type { ProviderHosts } from './provider-hosts.ts';

/**
 * LOGGED OUT → BACK IN, AUTOMATICALLY, WITH THE AGENT NEVER SEEING A VALUE (W-124 U7). Browsers reads what a page shows
 * ({@link BrowserLoginFacts}) and presses what it is told; this decides, over the identity graph (`identity-graph.ts`).
 *
 * - {@link IdentityRecovery.identityFor}: which identity holds a site's sign-in, for a `browser_open` that names none.
 * - {@link IdentityRecovery.next}: the ONE next step for a page that began at the site the ferret opened: press the
 *   site's provider button, press the provider account's own entry on the chooser, or ask the Vault to fill a login form.
 *
 * What it never does: type a value (the fill is the Vault's, under the owner's own consent: a standing rule fills, no rule
 * leaves the owner's card), press anything on a host the graph has not proved, or act for an identity other than the one
 * that holds the site. A page that asks for a passkey or "to verify it's you" is a person's: hand it over, press nothing.
 * Every press is on the security log before it is answered, like a fill.
 */

type Listing = Pick<AccountList, 'accounts' | 'signIns'>;

export interface RecoveryDeps {
  readonly links: { links(): Promise<readonly IdentityLink[]> };
  readonly accounts: { list(): Promise<Listing> };
  /** The host fact of each press: where Accounts keeps the log (ids, hosts and a step name, never a label or a value). */
  readonly audit: (press: {
    readonly ferret: string;
    readonly identity: string;
    readonly host: string;
    readonly step: 'provider-button' | 'account-chooser' | 'signed-back-in';
    readonly signIn?: string;
  }) => Promise<void>;
  /** The login hosts each provider kind's button leads to. The product's table, or a test's. */
  readonly providerHosts: ProviderHosts;
  /** One login at a time per browser profile (`profile-login-lock.ts`); absent, a sign-in never waits. */
  readonly loginLock?: { begin(ask: { readonly ferret: string; readonly page: string }): Promise<BrowserSignInLease> };
  /**
   * Whether an approval bound to this ferret, THIS profile and exactly this relying-site -> provider chain covers pressing
   * the provider button or chooser (`ChainAuthority`). Absent, or false: nothing covers it and the owner decides.
   */
  readonly chainCovered?: (ask: ChainAsk) => Promise<boolean>;
  /** Whether the identity observer saw this page signed in at the site (`IdentityObserver.signedIn`). Absent: never verified. */
  readonly signedIn?: (ask: {
    readonly page: string;
    readonly identity: string;
    readonly host: string;
    readonly since: number;
  }) => Promise<boolean>;
  /** The page showed a login wall: the identity observer forgets its earlier "signed in" proof for it (`IdentityObserver.walled`). */
  readonly walled?: (ask: { readonly page: string; readonly identity: string; readonly host: string }) => Promise<void>;
}

/** The chain a provider press would start: the relying site's sign-in and the provider's, in one profile. */
export interface ChainAsk {
  readonly ferret: string;
  readonly identity: string;
  readonly site: string;
  readonly provider: string;
}

const lower = (text: string): string => text.toLowerCase();
const NONE: BrowserRecoveryAct = { do: 'none' };

export class IdentityRecovery implements BrowserIdentityGuide {
  constructor(private readonly deps: RecoveryDeps) {}

  async identityFor(host: string): Promise<BrowserIdentityAnswer> {
    const found = resolveIdentity(await this.deps.links.links(), await this.deps.accounts.list(), lower(host));
    if ('none' in found) return { none: true };
    if ('ambiguous' in found) return { ambiguous: found.ambiguous };
    return { identity: found.identity };
  }

  /** This sign-in's turn on its browser profile: waits (bounded) behind one already running there. */
  async beginSignIn(ask: { readonly ferret: string; readonly page: string }): Promise<BrowserSignInLease> {
    return (await this.deps.loginLock?.begin(ask)) ?? { release: () => undefined };
  }

  /** Browsers signed this page back in after a sign-out: on the security log, the site and the identity only. */
  async signedBack(ask: Parameters<NonNullable<BrowserIdentityGuide['signedBack']>>[0]): Promise<void> {
    await this.deps.audit({
      ferret: ask.ferret,
      identity: ask.identity,
      host: lower(ask.host),
      step: 'signed-back-in',
    });
  }

  /** Whether the identity observer saw this page signed in at the site: the one proof a sign-back-in is logged on. */
  async signedIn(ask: Parameters<NonNullable<BrowserIdentityGuide['signedIn']>>[0]): Promise<boolean> {
    return (await this.deps.signedIn?.({ ...ask, host: lower(ask.host) }).catch(() => false)) === true;
  }

  /** A login wall was seen on this page: whatever "signed in" proof it had from before is void. */
  async walled(ask: Parameters<NonNullable<BrowserIdentityGuide['walled']>>[0]): Promise<void> {
    await this.deps.walled?.({ ...ask, host: lower(ask.host) });
  }

  /** The canonical sign-in root of a site in an identity (see {@link BrowserIdentityGuide.root}). */
  async root(ask: Parameters<NonNullable<BrowserIdentityGuide['root']>>[0]): Promise<string | undefined> {
    const from = lower(ask.from);
    const [links, list] = [await this.deps.links.links(), await this.deps.accounts.list()];
    const holds = resolveIdentity(links, list, from);
    if (!('identity' in holds) || holds.identity !== ask.identity) return undefined;
    const [step] = recoveryPlan(links, list, from, { providerSignedIn: true, standingRule: false });
    if (step === undefined) return undefined;
    if (step.do === 'fill' || step.do === 'ask-owner') return step.signIn;
    if (step.do !== 'click-provider') return undefined;
    return throughProvider(list, from, step.provider)?.provider.id;
  }

  /** The provider account's name a chooser shows (asked about in the page, never answered back): none when there is no provider. */
  async names(ask: Parameters<BrowserIdentityGuide['names']>[0]): Promise<readonly string[]> {
    const [links, list] = [await this.deps.links.links(), await this.deps.accounts.list()];
    const holds = resolveIdentity(links, list, lower(ask.from));
    if (!('identity' in holds) || holds.identity !== ask.identity) return [];
    const [step] = recoveryPlan(links, list, lower(ask.from), { providerSignedIn: true, standingRule: false });
    const username = step?.do === 'click-provider' ? usernameOf(list, step.provider) : undefined;
    return username === undefined ? [] : [lower(username)];
  }

  async next(ask: Parameters<BrowserIdentityGuide['next']>[0]): Promise<BrowserRecoveryAct> {
    const { ferret, identity, facts } = ask;
    const from = lower(ask.from);
    const [links, list] = [await this.deps.links.links(), await this.deps.accounts.list()];
    // Only an identity and a host the graph already proved: the graph names ONE identity for the site, and it is this one.
    const holds = resolveIdentity(links, list, from);
    if (!('identity' in holds) || holds.identity !== identity) return NONE;
    const [step] = recoveryPlan(links, list, from, { providerSignedIn: true, standingRule: false });
    if (step === undefined) return NONE;
    const host = lower(facts.host);
    const here = (signIn: SignInSummary): boolean => placeHosts(signIn.place).includes(host);

    // A password sign-in the site holds itself: a login form on the site's own page.
    if (step.do === 'fill' || step.do === 'ask-owner') {
      if (host !== from) return NONE;
      if (!facts.login && !formShown(facts)) return NONE;
      if (facts.verify) return { do: 'hand-over' };
      if (!formShown(facts)) return NONE;
      return unreadStep(facts) ? { do: 'hand-over' } : { do: 'raise', signIn: step.signIn };
    }
    if (step.do !== 'click-provider') return NONE;

    // Through a provider: the button on the site, then the provider account's entry on the provider's own pages.
    const through = throughProvider(list, from, step.provider);
    if (through === undefined) return NONE;
    const { viaSite, provider } = through;
    if (host !== from && !here(provider)) return NONE;
    if (host === from && !facts.login) return NONE;
    if (facts.verify) return { do: 'hand-over' };
    // A press that starts a fresh session at the relying site needs authority that covers THIS chain, not just a live
    // provider session: with none, the owner decides (nothing is pressed).
    if (!(await this.covered({ ferret, identity, site: viaSite.id, provider: provider.id })))
      return { do: 'hand-over', because: 'authority' };
    if (host === from) {
      const hosts = this.deps.providerHosts[viaSite.method.kind] ?? [];
      const button = facts.buttons.find(
        each =>
          each.signIn === true &&
          each.auth === true &&
          each.host !== undefined &&
          hosts.includes(lower(each.host)) &&
          hostOf(each.url) === lower(each.host) &&
          originOf(each.url) !== undefined,
      );
      if (button === undefined) return NONE;
      await this.pressed(ask, 'provider-button', viaSite.id);
      return { do: 'click', selector: button.selector, origins: [originOf(button.url) as string], provider: true };
    }
    if (formShown(facts)) return unreadStep(facts) ? { do: 'hand-over' } : { do: 'raise', signIn: provider.id };
    // The page says which button mentions the account (its label may read masked once the Vault typed the name there).
    if (!facts.chooser) return NONE;
    const entries = facts.buttons.filter(
      each => each.mentions?.includes(0) === true && each.auth === true && originOf(each.url) === originOf(facts.url),
    );
    const entry = entries.length === 1 ? entries[0] : undefined;
    if (entry === undefined) return NONE;
    await this.pressed({ ferret, identity, from, facts }, 'account-chooser', provider.id);
    return { do: 'click', selector: entry.selector, origins: [originOf(facts.url) as string], provider: false };
  }

  private async covered(ask: ChainAsk): Promise<boolean> {
    return (await this.deps.chainCovered?.(ask).catch(() => false)) === true;
  }

  private async pressed(
    ask: Parameters<BrowserIdentityGuide['next']>[0],
    step: 'provider-button' | 'account-chooser',
    signIn: string,
  ): Promise<void> {
    if (ask.probe === true) return;
    await this.deps.audit({ ferret: ask.ferret, identity: ask.identity, host: ask.facts.host, step, signIn });
  }
}

/** The site's sign-in that goes through the provider account, and the provider's own sign-in it goes via. */
const throughProvider = (
  list: Listing,
  from: string,
  account: string,
): { readonly viaSite: SignInSummary; readonly provider: SignInSummary } | undefined => {
  const viaSite = list.signIns.find(
    signIn =>
      placeHosts(signIn.place).includes(from) && signIn.method.via === account && signIn.via?.signIn !== undefined,
  );
  const provider = list.signIns.find(signIn => signIn.id === viaSite?.via?.signIn);
  return viaSite === undefined || provider === undefined ? undefined : { viaSite, provider };
};

const usernameOf = (list: Listing, account: string): string | undefined =>
  list.accounts.find(each => each.id === account)?.username;

/** A login form is on the page: a password box, or a box that takes a one-time code. */
const formShown = (facts: BrowserLoginFacts): boolean =>
  facts.passwordForm || facts.fields.some(field => field.role === 'code');

/**
 * The page's form is one the step reader could not read as a sign-in step (a box it cannot tell, a sign-up page, a code box
 * beside a password box: W1-16): nothing is raised for it, the owner has the page. The Vault's card, not this, decides which
 * fields the account holds, so here every field counts as held; only a stop that is about the page itself stops.
 */
const unreadStep = (facts: BrowserLoginFacts): boolean =>
  facts.step !== undefined && decideStep(facts.step, { username: true, password: true, code: true }).do === 'stop';

const originOf = (url: string | undefined): string | undefined => {
  try {
    const parsed = new URL(url ?? '');
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
};

const hostOf = (url: string | undefined): string | undefined => {
  try {
    return new URL(url ?? '').host.toLowerCase();
  } catch {
    return undefined;
  }
};
