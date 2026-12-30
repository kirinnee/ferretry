import type {
  BrowserIdentityAnswer,
  BrowserSeenStep,
  BrowserIdentityGuide,
  BrowserStopAsk,
  BrowserStopRaised,
  BrowserLoginFacts,
  BrowserRecoveryAct,
  BrowserSignInLease,
} from '@ferretry/plugin-browsers/contract';
import {
  type AccountId,
  type AccountList,
  type IdentityLink,
  placeHosts,
  proposedOrder,
  type RecipeStep,
  recipeBinding,
  type SignInId,
  type SignInSummary,
  stepsRecipe,
} from '../../contract/routes/index.ts';
import { resolveIdentity, recoveryPlan } from './identity-graph.ts';
import { decideStep, type StepHolds } from './recipe-step.ts';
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
    readonly step: 'provider-button' | 'account-chooser' | 'consent' | 'signed-back-in';
    readonly signIn?: string;
  }) => Promise<void>;
  /** The login hosts each provider kind's button leads to. The product's table, or a test's. */
  readonly providerHosts: ProviderHosts;
  /**
   * Whether the owner's yes for this password sign-in is ONE press on the saved account: the account is Ask first, the strength is the
   * app's and no grant of this ferret covers it (the just-in-time grants answer, so no second rule lives here). Absent, or a no: no.
   */
  readonly whole?: (ask: WholeSignInAsk) => Promise<boolean>;
  /** The one saved sign-in the one-request road may offer on a page a ferret opened itself (`SignInTool.savedFor`). Absent: none. */
  readonly savedFor?: SavedForPort;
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
  /**
   * Files a PROPOSAL for the owner: the steps a recovery read (W1-16) as the order of this sign-in's recipe. Names and kinds
   * only; nothing it files is applied until the owner approves it. Absent: the order seen is not kept.
   */
  /** Raises the ONE request for a stopped sign-in, with the machine's picture (W1-17). Absent, or nothing back: the stop is only told to the ferret. */
  readonly stopped?: (ask: BrowserStopAsk) => Promise<BrowserStopRaised | undefined>;
  readonly proposeSteps?: (ask: {
    readonly ferret: string;
    readonly signIn: SignInId;
    readonly recipe: string;
    readonly steps: readonly RecipeStep[];
  }) => Promise<void>;
}

/** What the whole-sign-in reading is asked: names and ids only. */
interface WholeSignInAsk {
  readonly ferret: string;
  /** The browser profile (the identity that holds the site). */
  readonly profile: string;
  readonly signIn: SignInId;
  readonly account: AccountId;
}

export type SavedForPort = (ask: {
  readonly ferret: string;
  readonly profile: string;
  readonly origin: string;
}) => Promise<string | undefined>;

export type WholeSignInPort = (ask: WholeSignInAsk) => Promise<boolean>;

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

  async savedFor(ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly origin: string;
  }): Promise<string | undefined> {
    return await this.deps.savedFor?.({ ferret: ask.ferret, profile: ask.identity, origin: ask.origin });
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
      const act = fillOrStop(list, facts, step.signIn);
      // The site's OWN password sign-in of an account the owner is asked for first: the whole sign-in may be one request.
      return act.do === 'raise' && (await this.whole(list, ferret, identity, step.signIn))
        ? { ...act, whole: true }
        : act;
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
    const reading = facts.step;
    if (reading?.kind === 'consent') {
      // A consent screen: go on only when it asks nothing the recipe did not record for this exact origin (W1-16).
      const decision = decideStep(reading, EVERYTHING, recordedAsks([viaSite, provider], originOf(facts.url)));
      if (decision.do === 'stop') return stopped(decision);
      const button = facts.buttons.find(each => each.selector === reading.allow);
      if (reading.allow === undefined || button === undefined)
        return stopped({ step: 'consent', why: 'the page has no single allow button the machine can tell' });
      await this.pressed({ ferret, identity, from, facts }, 'consent', provider.id);
      const here = originOf(facts.url) as string;
      // The press may land on this page's origin, or on one a recipe on this path is bound to: never on an origin only the
      // page's own form says (a page-controlled `formAction`).
      const there = originOf(button.url);
      const allowed = there !== undefined && [viaSite.id, provider.id].some(id => bound(list, id, there));
      return {
        do: 'click',
        selector: button.selector,
        origins: allowed ? [...new Set([here, there])] : [here],
        provider: false,
      };
    }
    if (formShown(facts)) return fillOrStop(list, facts, provider.id);
    // The page says which button mentions the account (its label may read masked once the Vault typed the name there).
    if (!facts.chooser) return NONE;
    const entries = facts.buttons.filter(
      each => each.mentions?.includes(0) === true && each.auth === true && originOf(each.url) === originOf(facts.url),
    );
    // The step reader names the entry only when exactly one is the cleared account; the press is still checked here (W1-16
    // review): the entry leads to an authentication address on THIS page's own origin before it is ever pressed.
    if (reading?.kind === 'picker') {
      const decision = decideStep(reading, EVERYTHING);
      if (decision.do === 'stop') return stopped(decision);
      if (decision.do === 'choose' && !entries.some(each => each.selector === decision.selector))
        return stopped({
          step: 'picker',
          why: 'the entry for the cleared account is not one that stays on this sign-in page',
        });
    }
    const entry = entries.length === 1 ? entries[0] : undefined;
    if (entry === undefined) return NONE;
    await this.pressed({ ferret, identity, from, facts }, 'account-chooser', provider.id);
    return { do: 'click', selector: entry.selector, origins: [originOf(facts.url) as string], provider: false };
  }

  /** The machine's own window stopped (W1-17): ONE request for the owner, with the picture. Nothing back: it could not be raised. */
  async stopped(ask: BrowserStopAsk): Promise<BrowserStopRaised | undefined> {
    return await this.deps.stopped?.({ ...ask, host: lower(ask.host) }).catch(() => undefined);
  }

  /**
   * The steps a recovery read, in order (W1-16): each is filed under the sign-in whose recipe is bound to its exact origin, and
   * a new order becomes a PROPOSAL for the owner. It never writes the recipe and never applies one. An order that brings nothing
   * but boxes to type in is not proposed: a sign-in needs no yes for it, and its request would stand before the owner's next one.
   */
  async seen(ask: Parameters<NonNullable<BrowserIdentityGuide['seen']>>[0]): Promise<void> {
    const propose = this.deps.proposeSteps;
    if (propose === undefined) return;
    const from = lower(ask.from);
    const [links, list] = [await this.deps.links.links(), await this.deps.accounts.list()];
    const holds = resolveIdentity(links, list, from);
    if (!('identity' in holds) || holds.identity !== ask.identity) return;
    const [plan] = recoveryPlan(links, list, from, { providerSignedIn: true, standingRule: false });
    const through = plan?.do === 'click-provider' ? throughProvider(list, from, plan.provider) : undefined;
    const ids =
      plan?.do === 'fill' || plan?.do === 'ask-owner'
        ? [plan.signIn]
        : through === undefined
          ? []
          : [through.viaSite.id, through.provider.id];
    // A step belongs to the first sign-in on the path whose recipe is bound to its exact origin; one no recipe is bound to is kept nowhere.
    const ownerOf = (step: BrowserSeenStep): string | undefined => ids.find(id => bound(list, id, step.origin));
    for (const signIn of list.signIns.filter(each => ids.includes(each.id))) {
      const mine = ask.steps.filter(step => ownerOf(step) === signIn.id);
      const order = proposedOrder(signIn.recipeSteps, mine);
      if (order === undefined || proposedOrder(signIn.recipeSteps, mine.filter(needsYes)) === undefined) continue;
      if (signIn.proposals?.some(waiting => JSON.stringify(waiting.steps) === JSON.stringify(order)) === true) continue;
      await propose({
        ferret: ask.ferret,
        signIn: signIn.id,
        recipe: signIn.recipe ?? stepsRecipe(order),
        steps: [...order],
      }).catch(() => undefined);
    }
  }

  private async whole(list: Listing, ferret: string, profile: string, signIn: SignInId): Promise<boolean> {
    const found = list.signIns.find(each => each.id === signIn);
    if (
      found === undefined ||
      found.method.kind !== 'password' ||
      found.method.via !== undefined ||
      found.via !== undefined
    )
      return false;
    const account = list.accounts.find(each => each.id === found.account);
    if (account?.fields.password !== true) return false;
    return (await this.deps.whole?.({ ferret, profile, signIn, account: account.id }).catch(() => false)) === true;
  }

  private async covered(ask: ChainAsk): Promise<boolean> {
    return (await this.deps.chainCovered?.(ask).catch(() => false)) === true;
  }

  private async pressed(
    ask: Parameters<BrowserIdentityGuide['next']>[0],
    step: 'provider-button' | 'account-chooser' | 'consent',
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

const EVERYTHING: StepHolds = { username: true, password: true, code: true };
const FORM_STEPS: ReadonlySet<string> = new Set(['username', 'password', 'login', 'code']);

/**
 * A login form is on the page: a password box, a box that takes a one-time code, or (a split sign-in's first page) a username
 * box the step reader proved on a page that is a sign-in page.
 */
const formShown = (facts: BrowserLoginFacts): boolean =>
  facts.passwordForm ||
  facts.fields.some(field => field.role === 'code') ||
  (facts.step !== undefined && FORM_STEPS.has(facts.step.kind) && (facts.login || facts.chooser));

/** What the account of a sign-in holds, for the step reader's decision: a username, a password, a way to make a code. */
function holdsOf(list: Listing, signIn: string): StepHolds {
  const account = list.accounts.find(each => each.id === list.signIns.find(one => one.id === signIn)?.account);
  return {
    username: account?.username !== undefined,
    password: account?.fields.password === true,
    code: (account?.factors.length ?? 0) > 0,
  };
}

/** A stop, as a hand-over that names the step and why (a fixed sentence, never page text). */
const stopped = (stop: { readonly step: string; readonly why: string }): BrowserRecoveryAct => ({
  do: 'hand-over',
  stop: { step: stop.step, why: stop.why },
});

/**
 * Raise the Vault's card for exactly the boxes the step reader proved, only when it is confident AND the account holds every
 * field the step asks for; anything else stops and hands the page to the owner (W1-16). No reading at all: the login facts' fields.
 */
function fillOrStop(list: Listing, facts: BrowserLoginFacts, signIn: string): BrowserRecoveryAct {
  if (facts.step === undefined) return { do: 'raise', signIn };
  const decision = decideStep(facts.step, holdsOf(list, signIn));
  if (decision.do === 'fill') return { do: 'raise', signIn, fields: decision.fields };
  return stopped(
    decision.do === 'stop' ? decision : { step: facts.step.kind, why: 'this is not a step that asks for a sign-in' },
  );
}

/** Whether a step holds what only the owner's yes puts to use: what a consent screen asks. A box's own limits ride along. */
const needsYes = (step: BrowserSeenStep): boolean => step.kind === 'consent';

/** The consent lines the owner approved for this exact origin on any of these sign-ins (none: nothing recorded). */
const recordedAsks = (signIns: readonly SignInSummary[], origin: string | undefined): readonly string[] | undefined => {
  const lines = signIns
    .flatMap(signIn => signIn.recipeSteps ?? [])
    .filter(step => step.kind === 'consent' && step.origin === origin);
  return lines.length === 0 ? undefined : lines.flatMap(step => step.asks ?? []);
};

/** Whether a sign-in's recipe is bound to this exact origin. */
const bound = (list: Listing, signIn: string, origin: string): boolean => {
  const found = list.signIns.find(each => each.id === signIn);
  const binding = found === undefined ? undefined : recipeBinding(found);
  return binding?.kind === 'bound' && binding.hosts.includes(origin);
};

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
