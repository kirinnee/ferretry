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
import { isSignInLive, signInChain } from '../identity-graph.ts';
import type { JustInTimeVerdict } from '../just-in-time/service.ts';
import type { SignInChoicePort } from '../sign-in-context.ts';
import type { CallCap } from './cap.ts';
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
 * Ask first asks once for the chain, Never stops). THE MACHINE'S OWN WINDOW IS NOT HERE (W1-14): a cleared sign-in is
 * stopped with the words that send the ferret down the existing path, never reported as signed in.
 */

/** The reads and calls the service needs; every one is a port the composition root fills. */
export interface SignInToolDeps {
  readonly accounts: { listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> };
  readonly links: { links(): Promise<readonly IdentityLink[]> };
  /** Who is asking, for the owner's project, folder and site lines (never a field the ferret sends). */
  readonly choice: SignInChoicePort;
  readonly switchOf: (account: AccountId) => AccountSwitch;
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
}

const CALL_WORDS =
  'Name a site (a host like github.com, or a URL) or a tool (like sudo), and optionally a word or two like "work" to choose an account. Never a username or a password.';
const LIMIT_WORDS = 'You have called sign_in 10 times in the last hour. Wait, or ask the owner to sign in for you.';
const READ_WORDS = 'The accounts cannot be read right now; ask the owner to check Settings.';
const RUN_WORDS =
  'The owner has allowed this sign-in, but the machine does not run it for you yet. Open the site with browser_open and sign in on the page: the saved sign-in is offered there, and you never see its value.';
const TERMINAL_WORDS =
  "A terminal signs in at the program's own password prompt: call terminal_request_input with sensitivity secret when it asks. The machine does not run this one for you yet. A program that signs in with a device code (aws sso login, az login --use-device-code, gcloud): run it in a terminal, then call sign_in again with terminal set to that terminal's name; its code goes to the owner, never to you.";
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

/** The one terminal key every matched sign-in shares (sudo@kirin-box), or none when they name several machines. */
const soleKey = (matched: readonly SignInSummary[]): string | undefined => {
  const keys = new Set(matched.flatMap(signIn => placeKeys(signIn.place)));
  return keys.size === 1 ? [...keys][0] : undefined;
};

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

  async #run(
    ferret: string,
    call: {
      site?: string | undefined;
      tool?: string | undefined;
      words?: string | undefined;
      terminal?: string | undefined;
    },
  ) {
    const host = call.site === undefined ? undefined : loginHintSite(call.site);
    if (call.site !== undefined && host === undefined) return stopped(call.site, 'call', CALL_WORDS);
    const place = host ?? (call.tool as string);
    const [list, context] = await Promise.all([this.deps.accounts.listing(), this.deps.choice.of(ferret)]);
    const matched = list.signIns.filter(signIn =>
      host === undefined
        ? signIn.place.kind === 'terminal' && signIn.place.tool === call.tool
        : placeHosts(signIn.place).includes(host),
    );
    const picked = pickSignIn({
      key: host ?? soleKey(matched),
      matched,
      list,
      context,
      switchOf: this.deps.switchOf,
      words: call.words,
      place,
    });
    if (!picked.ok) return stopped(place, picked.step, picked.why);
    if (host === undefined)
      return await this.#terminal(ferret, call.tool as string, call.terminal, picked.signIn, list);
    return await this.#site(ferret, host, picked.signIn, list);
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
    host: string,
    chosen: SignInSummary,
    list: Pick<AccountList, 'accounts' | 'signIns'>,
  ): Promise<SignInResult> {
    const profile = await this.deps.profileOf(ferret);
    // Only the chosen account stands at this host for the chain: the owner's pick, never the graph's own.
    const only = {
      accounts: list.accounts,
      signIns: list.signIns.filter(signIn => signIn.id === chosen.id || !placeHosts(signIn.place).includes(host)),
    };
    const links = await this.deps.links.links();
    // One account per site per profile: the profile is signed in at this host as ANOTHER account than the one chosen.
    const rival = list.signIns.find(
      signIn =>
        signIn.account !== chosen.account &&
        placeHosts(signIn.place).includes(host) &&
        isSignInLive(links, signIn.id, profile),
    );
    if (rival !== undefined) {
      const label = (id: string): string => list.accounts.find(each => each.id === id)?.label ?? id;
      return stopped(
        host,
        'chain',
        `Browser profile ${profile} is already signed in at ${host} as ${label(rival.account)}. One account per site per profile: ${label(chosen.account)} needs another profile.`,
      );
    }
    const drawn = signInChain(links, only, profile, host);
    if (!drawn.ok) return stopped(host, 'chain', drawn.refusal.message);
    const { chain } = drawn;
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
        if (verdict.because !== 'signed-in') return stopped(host, 'run', RUN_WORDS);
        const node = chain.nodes.find(each => each.signIn === chain.target) ?? chain.nodes[chain.nodes.length - 1];
        const account = node?.account ?? { id: chosen.account, label: chosen.account };
        return { status: 'signed-in', account, profile: chain.profile };
      }
    }
  }
}
