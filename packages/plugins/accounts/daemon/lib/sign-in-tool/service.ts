import {
  type AccountId,
  type AccountList,
  type IdentityLink,
  loginHintSite,
  placeHosts,
  placeKeys,
  type SignInChain,
  type SignInSummary,
} from '../../../contract/routes/index.ts';
import { SignInCallSchema, type SignInResult } from '../../../contract/sign-in-tool.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import type { SignInTreeNode } from '../../../contract/routes/index.ts';
import type { SignInApprovalStrength } from '../../../contract/sign-in-strength.ts';
import { isSignInLive, routeIsCleared, signInChain } from '../identity-graph.ts';
import type { JustInTimeVerdict } from '../just-in-time/service.ts';
import type { SignInChoicePort } from '../sign-in-context.ts';
import type { CallCap } from './cap.ts';
import { freshSignInUrl } from './fresh-url.ts';
import { pickSignIn } from './pick.ts';

/**
 * THE `sign_in` TOOL'S SERVICE (W1-13, design "The sign_in tool"): one ferret call in, one of three answers out.
 *
 * The ferret names a site or a tool and maybe a few words. It never names a username or a password and never gets one
 * back: the answer holds an account's label, a profile name, a request id, or a login, a step and a reason.
 *
 * The order is fixed: the per-ferret cap; the call; which account ({@link pickSignIn}: the owner's remembered pick, then the
 * switch, then the words among the accounts that are on); the profile (the project's home profile, else the default);
 * the chain that profile needs; and last the account switch's verdict from the just-in-time grant (Use automatically goes,
 * Ask first asks once for the chain, Never stops). A CLEARED SIGN-IN IS RUN BY THE MACHINE (W1-14): {@link SignInToolDeps.machine}
 * opens the machine's OWN window in the profile and runs the existing sign-in there; the call answers `signed-in` only on what that
 * run proved (never on the clearance alone), `waiting` while the owner has a request open, and `stopped` otherwise. A TERMINAL
 * sign-in is not built: it stays `stopped` at `run` before anything runs, and so never reaches `JustInTimeGrants.need`.
 */

/** The reads and calls the service needs; every one is a port the composition root fills. */
export interface SignInToolDeps {
  readonly accounts: { listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> };
  readonly links: { links(): Promise<readonly IdentityLink[]> };
  /** Who is asking, for the owner's project, folder and site lines (never a field the ferret sends). */
  readonly choice: SignInChoicePort;
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  /** The browser profile the ferret signs in from: its project's home profile, else the default. Total. */
  readonly profileOf: (ferret: string) => Promise<string>;
  /** The just-in-time grant's verdict for a chain (`JustInTimeGrants.need`). */
  readonly need: (ferret: string, chain: SignInChain) => Promise<JustInTimeVerdict>;
  readonly cap: Pick<CallCap, 'take'>;
  /** Reads a ferret's terminal for the device code a program prints and raises the owner's request (W3-2). Absent: not offered. */
  readonly deviceCodes?: {
    watch(
      ferret: string,
      call: { readonly tool: string; readonly terminal: string; readonly account: { id: AccountId; label: string } },
    ): Promise<SignInResult>;
  };
  /**
   * The machine's own window (W1-14): Browsers opens ITS page in `profile` (never one the ferret holds), takes the profile's login
   * turn, runs the sign-in, confirms it with fresh proof and closes the window. Names only, both ways.
   */
  readonly machine: (ask: {
    readonly ferret: string;
    readonly profile: string;
    readonly host: string;
    /** The chain the owner cleared: the run may act only on this sign-in and the providers in these nodes. */
    readonly chain: SignInChain;
  }) => Promise<MachineSignInAnswer>;
  /**
   * `sign_in` with NO saved account for the site (docs/input-requests.md, "A sign-in is one request"): the machine opens its own
   * window at `url` and takes the sign-in to its end as one request the owner answers. Names only, both ways. Absent: the call
   * stays `stopped` at `account`, as it was.
   */
  readonly fresh?: (ask: {
    readonly ferret: string;
    readonly profile: string;
    readonly url: string;
    /** The one saved, Ask first sign-in this call chose (an id): the request offers it and the owner's one press signs in with it. */
    readonly signIn?: string;
  }) => Promise<MachineSignInAnswer>;
  /**
   * The two facts the one-request road for a SAVED account needs. Absent either: a saved account takes today's road, whatever else
   * holds. `strength` is read each time, so a change applies at once; `covered` says a live grant already covers this chain for
   * this ferret and profile (a read: it raises nothing and spends nothing).
   */
  readonly strength?: () => SignInApprovalStrength;
  readonly covered?: (ferret: string, chain: SignInChain) => boolean;
}

/** What the machine's own window came to (the Browsers port's answer, restated here so Accounts' lib holds no Browsers type). */
export type MachineSignInAnswer =
  | { readonly status: 'signed-in' }
  | { readonly status: 'waiting'; readonly request: string }
  | {
      readonly status: 'stopped';
      readonly why: string;
      /** The page showed no sign-in step, so nothing was asked and nothing was typed (a fixed fact, not a reading of the words). */
      readonly noStep?: true;
      /** The page the address led to belongs to a saved account: the host of its sign-in step. Nothing was asked or typed. */
      readonly savedAt?: string;
    };

const CALL_WORDS =
  'Name a site (a host like github.com, or a URL) or a tool (like sudo), and optionally a word or two like "work" to choose an account. Never a username or a password.';
const LIMIT_WORDS = 'You have called sign_in 10 times in the last hour. Wait, or ask the owner to sign in for you.';
const READ_WORDS = 'The accounts cannot be read right now; ask the owner to check Settings.';
const RUN_WORDS =
  'The owner has allowed this sign-in, but the machine could not run it in its own window. Read the site with browser_open and ask the owner if it is still signed out.';
const TERMINAL_WORDS =
  "A terminal signs in at the program's own password prompt: call terminal_request_input with sensitivity secret when it asks. The machine does not run this one for you yet. Nothing was run. A program that signs in with a device code (aws sso login, az login --use-device-code, gcloud): run it in a terminal, then call sign_in again with terminal set to that terminal's name; its code goes to the owner, never to you.";
const ROUTE_WORDS =
  "The owner allowed this account, but the site's sign-in in this profile belongs to a different account or route, so the machine did not open a window or type anything. Ask the owner to sign in.";
const FRESH_URL_WORDS =
  "No saved account signs in there, and the machine opens only an https address. Call sign_in again with the address of the site's login page, like https://example.com/login.";
const NEED_WORDS = 'The owner could not be asked right now; try again later.';

const stopped = (
  login: string,
  step: Extract<SignInResult, { status: 'stopped' }>['step'],
  why: string,
): SignInResult => ({
  status: 'stopped',
  login: login.slice(0, 200) || 'sign_in',
  step,
  why,
});

/** The one terminal key every matched sign-in shares (sudo@studio-box), or none when they name several machines. */
const soleKey = (matched: readonly SignInSummary[]): string | undefined => {
  const keys = new Set(matched.flatMap(signIn => placeKeys(signIn.place)));
  return keys.size === 1 ? [...keys][0] : undefined;
};

type Listed = Pick<AccountList, 'accounts' | 'signIns'>;
type Links = Awaited<ReturnType<SignInToolDeps['links']['links']>>;

/** Only the chosen account stands at this host for the chain: the owner's pick, never the graph's own. */
const onlyChosen = (list: Listed, chosen: SignInSummary, host: string): Listed => ({
  accounts: list.accounts,
  signIns: list.signIns.filter(signIn => signIn.id === chosen.id || !placeHosts(signIn.place).includes(host)),
});

/** One account per site per profile: the sign-in of ANOTHER account than the chosen one the profile is signed in with at this host. */
const rivalOf = (
  list: Listed,
  links: Links,
  chosen: SignInSummary,
  host: string,
  profile: string,
): SignInSummary | undefined =>
  list.signIns.find(
    signIn =>
      signIn.account !== chosen.account &&
      placeHosts(signIn.place).includes(host) &&
      isSignInLive(links, signIn.id, profile),
  );

/** The links without the chosen sign-in's own edge in this profile: its login page was just seen there. */
const withoutEdge = (links: Links, chosen: SignInSummary, profile: string): Links =>
  links.filter(link => !(link.signIn === chosen.id && link.identity === profile));

/** What one `sign_in` call carries. */
interface Call {
  readonly site?: string | undefined;
  readonly tool?: string | undefined;
  readonly words?: string | undefined;
  readonly terminal?: string | undefined;
}

/** The ferret's OWN address, kept when the call goes on at the host a page led to. */
interface Own {
  readonly site: string;
  readonly host: string;
}

export class SignInTool {
  constructor(private readonly deps: SignInToolDeps) {}

  /** The answer to one call by `ferret`. Total: every failure is a stopped answer in a fixed sentence, never a thrown error's text. */
  async run(ferret: string, input: unknown): Promise<SignInResult> {
    if (!this.deps.cap.take(ferret)) return stopped('sign_in', 'limit', LIMIT_WORDS);
    const parsed = SignInCallSchema.safeParse(input ?? {});
    if (!parsed.success) return stopped('sign_in', 'call', CALL_WORDS);
    try {
      return await this.#run(ferret, parsed.data);
    } catch {
      return stopped(parsed.data.site ?? parsed.data.tool ?? 'sign_in', 'account', READ_WORDS);
    }
  }

  async #run(ferret: string, call: Call, own?: Own): Promise<SignInResult> {
    const host = call.site === undefined ? undefined : loginHintSite(call.site);
    if (call.site !== undefined && host === undefined) return stopped(call.site, 'call', CALL_WORDS);
    const place = host ?? (call.tool as string);
    const [list, context] = await Promise.all([this.deps.accounts.listing(), this.deps.choice.of(ferret)]);
    const matched = list.signIns.filter(signIn =>
      host === undefined
        ? signIn.place.kind === 'terminal' && signIn.place.tool === call.tool
        : placeHosts(signIn.place).includes(host),
    );
    const switchOf = await this.#switches(matched);
    // No saved account signs in at this site: the machine reads the page and takes a sign-in to its end by itself, or says why not.
    if (host !== undefined && matched.length === 0 && this.deps.fresh !== undefined)
      return await this.#fresh(ferret, call, host, own);
    const picked = pickSignIn({
      key: host ?? soleKey(matched),
      matched,
      list,
      context,
      switchOf,
      words: call.words,
      place,
    });
    if (!picked.ok) return stopped(place, picked.step, picked.why);
    if (host === undefined)
      return await this.#terminal(ferret, call.tool as string, call.terminal, picked.signIn, list);
    return await this.#site(ferret, call, host, picked.signIn, list, own);
  }

  /** The switch, read once per account up front (an archived account reads Never): the pick itself stays pure. */
  async #switches(matched: readonly SignInSummary[]): Promise<(account: AccountId) => AccountSwitch> {
    const switches = new Map(
      await Promise.all(
        [...new Set(matched.map(each => each.account))].map(
          async account => [account, await this.deps.switchOf(account)] as const,
        ),
      ),
    );
    return account => switches.get(account) ?? 'ask-first';
  }

  /**
   * The one saved sign-in for a login page a ferret opened ITSELF, by the choice `run` makes for a site it names: one clear account, its
   * switch, no other account signed in there in this profile, and the one-request road open to it. Nothing: the page is asked as ever.
   * The page shows a login, so this sign-in's own edge in this profile is passed over. Total: a failure is nothing, never a throw.
   */
  async savedFor(ask: {
    readonly ferret: string;
    readonly profile: string;
    readonly origin: string;
  }): Promise<string | undefined> {
    const { ferret, profile } = ask;
    const host = loginHintSite(ask.origin);
    if (host === undefined) return undefined;
    try {
      const [list, context, links] = await Promise.all([
        this.deps.accounts.listing(),
        this.deps.choice.of(ferret),
        this.deps.links.links(),
      ]);
      const matched = list.signIns.filter(signIn => placeHosts(signIn.place).includes(host));
      const switchOf = await this.#switches(matched);
      const picked = pickSignIn({ key: host, matched, list, context, switchOf, place: host });
      if (!picked.ok) return undefined;
      const chosen = picked.signIn;
      if (rivalOf(list, links, chosen, host, profile) !== undefined) return undefined;
      const drawn = signInChain(withoutEdge(links, chosen, profile), onlyChosen(list, chosen, host), profile, host);
      if (!drawn.ok) return undefined;
      const cleared = routeIsCleared(links, list, host, drawn.chain);
      return (await this.#oneRequest(ferret, chosen, drawn.chain, cleared)) ? chosen.id : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether this call takes the one-request road for a SAVED account: the chain has exactly one node and it must sign in, the strength is
   * `app`, no live grant covers it, and it is a password sign-in on a page through no other account. The account is Ask first (the graph's
   * route does not matter: the Vault types only at an address this sign-in signs in at, and the owner presses with the name before them),
   * or Use automatically while the route is NOT cleared (an account that never signed in in this profile has no edge, so today it would
   * stop for ever; after the one press the graph knows it and it goes in by itself). Anything else is today's road, not one line different.
   */
  async #oneRequest(
    ferret: string,
    chosen: SignInSummary,
    chain: SignInChain,
    routeCleared: boolean,
  ): Promise<boolean> {
    const { fresh, strength, covered } = this.deps;
    if (fresh === undefined || strength === undefined || covered === undefined) return false;
    if (chain.nodes.length !== 1 || chain.needs.length !== 1 || chain.needs[0] !== chosen.id) return false;
    if (chosen.method.kind !== 'password' || chosen.via !== undefined || chosen.place.kind !== 'site') return false;
    if (strength() !== 'app' || covered(ferret, chain)) return false;
    const setting = await this.deps.switchOf(chosen.account);
    return setting === 'ask-first' || (setting === 'auto' && !routeCleared);
  }

  /** A site no saved account signs in at: the machine's own window at the address the ferret gave, never an address it did not. */
  async #fresh(ferret: string, call: Call, host: string, own?: Own): Promise<SignInResult> {
    const url = freshSignInUrl(call.site as string, host);
    if (url === undefined) return stopped(host, 'call', FRESH_URL_WORDS);
    const profile = await this.deps.profileOf(ferret);
    const ran = await this.deps
      .fresh?.({ ferret, profile, url })
      .catch((): MachineSignInAnswer => ({ status: 'stopped', why: RUN_WORDS }));
    if (ran?.status === 'waiting') return { status: 'waiting', request: ran.request, window: 'machine' };
    // The page this address led to belongs to a saved account: the call goes on as if the ferret had named THAT host, once.
    if (ran?.status === 'stopped' && ran.savedAt !== undefined) return await this.#goOn(ferret, call, host, ran, own);
    return stopped(host, 'run', ran?.status === 'stopped' ? ran.why.slice(0, 600) || RUN_WORDS : RUN_WORDS);
  }

  /**
   * Whether a site the graph holds as signed in still is: the machine's own window at the ferret's address, asked with NO account, so
   * the Vault types nothing and only says whose login page it is. `no-step`: the page was read and shows no sign-in step, and the answer
   * says just that. `undefined`: the address cannot be looked at (not https, no such window in this build), so the graph's word stands.
   * A login page of a saved account goes on as a sign-in that must run; any other end is told in its own words, never as "signed in".
   */
  async #look(
    ferret: string,
    call: Call,
    host: string,
    profile: string,
  ): Promise<SignInResult | 'no-step' | undefined> {
    const url = freshSignInUrl(call.site as string, host);
    if (this.deps.fresh === undefined || url === undefined) return undefined;
    const ran = await this.deps
      .fresh({ ferret, profile, url })
      .catch((): MachineSignInAnswer => ({ status: 'stopped', why: RUN_WORDS }));
    if (ran.status === 'signed-in') return undefined;
    if (ran.status === 'waiting') return { status: 'waiting', request: ran.request, window: 'machine' };
    if (ran.noStep === true) return 'no-step';
    return await this.#goOn(ferret, call, host, ran, undefined);
  }

  /**
   * The address led to a page where a saved account signs in (`savedAt`): everything that holds for that host holds here (the pick with
   * the ferret's words, the switch, the rival, the chain, the route check), so the call runs again as if the ferret had named it, with
   * the ferret's OWN address kept for the one request. A second lead in the same call is a stop, never a circle.
   */
  async #goOn(
    ferret: string,
    call: Call,
    host: string,
    ran: { readonly why: string; readonly savedAt?: string | undefined },
    own: Own | undefined,
  ): Promise<SignInResult> {
    if (own !== undefined || ran.savedAt === undefined) return stopped(host, 'run', ran.why.slice(0, 600) || RUN_WORDS);
    return await this.#run(
      ferret,
      { ...call, site: ran.savedAt, tool: undefined, terminal: undefined },
      {
        site: call.site as string,
        host,
      },
    );
  }

  /**
   * A tool in a terminal (W3-2). With a `terminal` and the device-code reader bound, the account switch's verdict comes first (a
   * one-node chain: a device code is approved afresh every time, so the sign-in is never "already signed in"), and only a clear
   * verdict lets the daemon read the terminal. Otherwise the program's own prompt is the way, as before.
   */
  async #terminal(
    ferret: string,
    tool: string,
    terminal: string | undefined,
    chosen: SignInSummary,
    list: Pick<AccountList, 'accounts' | 'signIns'>,
  ): Promise<SignInResult> {
    const watcher = this.deps.deviceCodes;
    if (watcher === undefined) return stopped(tool, 'run', TERMINAL_WORDS);
    if (terminal === undefined) return stopped(tool, 'run', TERMINAL_WORDS);
    const label = list.accounts.find(each => each.id === chosen.account)?.label ?? chosen.account;
    const node: SignInTreeNode = {
      signIn: chosen.id,
      account: { id: chosen.account, label },
      place: chosen.place,
      signedIn: false,
    };
    const profile = await this.deps.profileOf(ferret);
    const verdict = await this.deps
      .need(ferret, { profile, root: chosen.id, target: chosen.id, nodes: [node], needs: [chosen.id] })
      .catch((): JustInTimeVerdict => ({ kind: 'unavailable', message: NEED_WORDS }));
    switch (verdict.kind) {
      case 'refused':
        return stopped(tool, 'switch', verdict.message);
      case 'asked':
        return { status: 'waiting', request: verdict.ask };
      case 'unavailable':
        return stopped(tool, 'request', verdict.message);
      case 'clear':
        return await watcher.watch(ferret, { tool, terminal, account: node.account });
    }
  }

  async #site(
    ferret: string,
    call: Call,
    host: string,
    chosen: SignInSummary,
    list: Pick<AccountList, 'accounts' | 'signIns'>,
    own?: Own,
  ): Promise<SignInResult> {
    const profile = await this.deps.profileOf(ferret);
    const only = onlyChosen(list, chosen, host);
    const links = await this.deps.links.links();
    const rival = rivalOf(list, links, chosen, host, profile);
    if (rival !== undefined) {
      const label = (id: string): string => list.accounts.find(each => each.id === id)?.label ?? id;
      return stopped(
        host,
        'chain',
        `Browser profile ${profile} is already signed in at ${host} as ${label(rival.account)}. One account per site per profile: ${label(chosen.account)} needs another profile.`,
      );
    }
    // A page just read at ANOTHER address showed this very sign-in's login page: that is newer than the graph's edge, which may still
    // say live. The chain is drawn without this sign-in's edge in THIS profile, so it must run; the rival check and the route read all links.
    const drawn = signInChain(own === undefined ? links : withoutEdge(links, chosen, profile), only, profile, host);
    if (!drawn.ok) return stopped(host, 'chain', drawn.refusal.message);
    const { chain } = drawn;
    // THE GRAPH SAYS SIGNED IN, BUT A SITE SIGNS OUT WITHOUT TELLING ANYBODY: the page is looked at before the ferret is told so.
    let noStep = false;
    if (own === undefined && chain.needs.length === 0) {
      const looked = await this.#look(ferret, call, host, profile);
      if (looked !== undefined && looked !== 'no-step') return looked;
      noStep = looked === 'no-step';
    }
    const routeCleared = chain.needs.length === 0 || routeIsCleared(links, list, host, chain);
    // ONE REQUEST FOR A SAVED ACCOUNT: the page is read first; when it is a password sign-in, the machine opens the one request that offers
    // this account, and the owner's one press answers it. A page with no sign-in step, or no window, goes on with today's road below.
    if (await this.#oneRequest(ferret, chosen, chain, routeCleared)) {
      const url = freshSignInUrl(own?.site ?? (call.site as string), own?.host ?? host);
      if (url !== undefined) {
        const ran = await this.deps
          .fresh?.({ ferret, profile, url, signIn: chosen.id })
          .catch((): MachineSignInAnswer => ({ status: 'stopped', why: RUN_WORDS }));
        if (ran?.status === 'waiting') return { status: 'waiting', request: ran.request, window: 'machine' };
        if (ran?.status === 'stopped' && ran.savedAt !== undefined)
          return await this.#goOn(ferret, call, host, ran, own);
        // The run could not be opened for another reason (the profile's turn is busy, no window): its own words, not those of the route. A page with no
        // sign-in step (`noStep`) goes on with today's road.
        if (ran?.status === 'stopped' && ran.noStep !== true && !routeCleared)
          return stopped(host, 'run', ran.why.slice(0, 600) || RUN_WORDS);
      }
    }
    // A chain that must run is run by the machine along the graph's route: when that is not the cleared one, nothing is asked or opened.
    if (!routeCleared) return stopped(host, 'run', ROUTE_WORDS);
    const verdict = await this.deps
      .need(ferret, chain)
      .catch((): JustInTimeVerdict => ({ kind: 'unavailable', message: NEED_WORDS }));
    switch (verdict.kind) {
      case 'refused':
        return stopped(host, 'switch', verdict.message);
      case 'asked':
        return { status: 'waiting', request: verdict.ask };
      case 'unavailable':
        return stopped(host, 'request', verdict.message);
      case 'clear': {
        // Cleared by a grant (not already signed in): the machine runs it in its own window and the answer is what it proved.
        if (verdict.because !== 'signed-in') {
          // The route was checked above: the machine runs only the one the owner cleared.
          const ran = await this.deps
            .machine({ ferret, profile: chain.profile, host, chain })
            .catch((): MachineSignInAnswer => ({ status: 'stopped', why: RUN_WORDS }));
          if (ran.status === 'waiting') return { status: 'waiting', request: ran.request };
          if (ran.status === 'stopped') return stopped(host, 'run', ran.why.slice(0, 600) || RUN_WORDS);
        }
        const node = chain.nodes.find(each => each.signIn === chain.target) ?? chain.nodes[chain.nodes.length - 1];
        const account = node?.account ?? { id: chosen.account, label: chosen.account };
        return { status: 'signed-in', account, profile: chain.profile, ...(noStep ? { noStep: true } : {}) };
      }
    }
  }
}
