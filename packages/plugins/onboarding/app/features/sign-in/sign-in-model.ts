/**
 * "SIGN IN TO YOUR AI TOOLS" AS DATA (pure: no React, no storage, no clock, no network).
 *
 * One row per TICKED tool that has an own sign-in flow, read from the machine's logins (`GET /v1/logins`):
 *   - ready          a login of that tool is switched on and works (`ready`, or about to refresh itself). Needs nothing.
 *   - checking       the machine has not yet said whether it works. Neither signed in nor signed out: said so, nothing offered.
 *   - needs-sign-in  a login that needs signing in and can be, or no login at all: **Sign in** opens that tool's own flow inline,
 *                    **Use an API key** opens its keys.
 *   - machine        a tool whose OWN CLI holds the machine's sign-in (`signIn: 'machine'`, Antigravity): Ferretry holds no credential and
 *                    cannot read whether it is signed in, so the row only offers **Sign in**, which shows the command to run in a
 *                    terminal. It is on the page but never holds Next.
 *   - own            a tool whose own plugin signs in from the app and that takes a key too (`ownSignIn`, Kiro) is `ready` or `needs-sign-in` like
 *                    Claude Code and Codex: its program says yes or no, or a key login of it works.
 *   - missing        a ticked tool that is NOT on this machine (its install failed, is still running, was passed over, or its fact is still
 *                    unread): the row draws that tool's install card, so the setup never goes on without a word. It holds Next until the tool is
 *                    here. A tool with its own sign-in flow (Claude Code, Codex) shows the card inside its own sign-in instead.
 *   - fixed          a login that needs signing in but cannot be signed in from here (its credential arrives from a token file or
 *                    the environment, `docs/design/harness-login.md` §6): the daemon's own sentence says where it comes from, and
 *                    no Sign in is offered. An API key still is.
 *
 * Whether the page is needed and whether Next is held both follow from the rows: the page is passed over when nothing is left to
 * sign in, and Next is refused only while NO ticked tool has a login that works (Skip for now is the frame's and never asks).
 */
import {
  HARNESS_SIGN_IN_SLOTS,
  inToolOrder,
  type LoginList,
  type LoginView,
  loginWayOf,
} from '@ferretry/plugin-logins/contract';
import type { HarnessView } from '../../../contract/index.ts';
import { isBuiltin, isOffered } from '../agents/agents-model.ts';

/**
 * The id of the ONE sign-in row for Ferretry's own agent. The setup's tool list has two rows (Free and Strict), but both take the same
 * login (a key or an endpoint), so this page asks for it once, standing where Ferretry Free stands in the tool order.
 */
export const BUILTIN_ROW = 'ferretry';

/** The sign-in row's title names what was ticked: "Ferretry Free and Strict", or the one of them. */
const builtinTitle = (tools: readonly Pick<HarnessView, 'label'>[]): string => {
  const [first, second] = tools.map(tool => tool.label);
  return second === undefined ? (first ?? '') : `${first ?? ''} and ${second.replace(/^Ferretry\s+/u, '')}`;
};

/** The login kinds that are a subscription sign-in (a Claude / ChatGPT account), as opposed to a key, proxy or endpoint. */
const SUBSCRIPTION_KINDS: readonly string[] = ['anthropic', 'openai'];

/** Whether a tool can only be given a key / proxy / endpoint: its own `accepts` list (the wire carries it from the harness) names no subscription. */
const takesKeysOnly = (tool: Pick<HarnessView, 'accepts'>): boolean =>
  tool.accepts !== undefined &&
  tool.accepts.length > 0 &&
  !tool.accepts.some(kind => SUBSCRIPTION_KINDS.includes(kind));

/**
 * The tools Ferretry drives a sign-in for: the ones Logins fills a sign-in slot for (`<tool>.sign-in`). There is one flow PER HARNESS
 * and no shared abstraction over them (`docs/design/harness-login.md`), so a tool is on this list only because Logins has a flow
 * for it; every other tool takes a key through Settings › Logins and is not asked here.
 */
const SIGN_IN_TOOLS: readonly string[] = HARNESS_SIGN_IN_SLOTS.map(slot => slot.slice(0, slot.indexOf('.')));

/** A tool whose own CLI holds the machine's sign-in AND is on this machine: there is something to sign in to. */
const isMachineSignIn = (tool: HarnessView): boolean => tool.signIn === 'machine' && tool.install?.found === true;

/** A ticked tool that is not on this machine and has no sign-in flow of its own to carry the install card. */
const isMissingTool = (tool: HarnessView): boolean =>
  !isBuiltin(tool) && !SIGN_IN_TOOLS.includes(tool.key) && tool.install?.found !== true;

/** A tool on this machine that takes a login (a key, an endpoint) of its own and has no sign-in flow here: OpenCode, and any tool a plugin adds. */
const takesAKey = (tool: HarnessView): boolean => tool.install?.found === true && (tool.accepts?.length ?? 0) > 0;

const hasRow = (tool: HarnessView): boolean =>
  SIGN_IN_TOOLS.includes(tool.key) ||
  isMachineSignIn(tool) ||
  tool.ownSignIn === true ||
  isOffered(tool) ||
  isMissingTool(tool) ||
  takesAKey(tool);

/** Whether the page will have a sign-in row for the tool once it is on this machine: only then may the page before it say "signs in next". */
export const signsInHere = (tool: Pick<HarnessView, 'key' | 'signIn' | 'ownSignIn'>): boolean =>
  SIGN_IN_TOOLS.includes(tool.key) || tool.signIn === 'machine' || tool.ownSignIn === true;

/** The two ways a row offers when it is not ready. */
export type Way = 'sign-in' | 'key';

type RowState =
  | { readonly kind: 'ready'; readonly words: string; readonly seenOnly?: true }
  | { readonly kind: 'checking' }
  | { readonly kind: 'needs-sign-in'; readonly words: string }
  | { readonly kind: 'machine'; readonly words: string; readonly seen?: 'no' }
  | { readonly kind: 'missing'; readonly words: string }
  | { readonly kind: 'fixed'; readonly words: string };

export interface SignInRow {
  readonly key: string;
  readonly label: string;
  readonly state: RowState;
  /** The login the row stands for (the one that works, else the first one switched on): the one Next makes the built-in agent's runtimes for. Absent: no login yet. */
  readonly loginId?: string;
  /** The sentence the built-in agent refuses a subscription sign-in with, as its harness gave it (shown word for word). */
  readonly refusal?: string;
  /** The tool takes only a key, proxy or endpoint (the built-in Ferretry agent): the row never offers a subscription **Sign in**. */
  readonly keysOnly?: true;
  /** The tool's own plugin signs in: the row opens that plugin's `sign-in` panel. */
  readonly ownSignIn?: true;
  /** The tool is not on this computer yet (its card installs it): its sign-in cannot wait, so the page's line never names it. */
  readonly notHere?: true;
}

/** A login that is switched on: a switched-off one refuses every start, so it never counts. */
const enabled = (login: LoginView): boolean => login.disabled === undefined;

/** `refresh_due` still works: the harness renews it by itself. */
const works = (login: LoginView): boolean =>
  enabled(login) && (login.status.word === 'ready' || login.status.word === 'refresh_due');

const drives = (login: LoginView, keys: readonly string[]): boolean => keys.some(key => login.harnesses.includes(key));

/** What a working login says about itself, and where it comes from when that is not Ferretry's own sign-in. */
const readyWords = (login: LoginView, label: string): string => {
  if (login.store === 'environment') {
    // One taken over is named by its provider, and says so while nothing has answered on it.
    const name = login.label ?? 'Comes from environment variables';
    return login.status.reason === 'not_checked_yet' ? `${name}. ${login.status.label}` : name;
  }
  if (login.sharedWithTerminal) return `Using the ${label} sign-in from your terminal`;
  // Only the account the person knows (its address); the login's own id or label is Ferretry's, never shown here.
  return login.email === undefined ? 'Signed in' : `Signed in as ${login.email}`;
};

/** One tool's row: the first login that works wins, then one still being checked, then one that can be signed in. */
export function rowOf(
  tool: Pick<HarnessView, 'key' | 'label' | 'signIn' | 'accepts' | 'signedIn' | 'ownSignIn'>,
  list: LoginList,
  keys: readonly string[] = [tool.key],
): SignInRow {
  // Its program was asked and answered by its exit code, so a "yes" counts like a login that works; anything else opens its panel.
  if (tool.ownSignIn === true && tool.signIn === 'machine')
    return {
      key: tool.key,
      label: tool.label,
      ownSignIn: true,
      state:
        tool.signedIn === 'yes'
          ? { kind: 'ready', words: 'Signed in on this computer' }
          : { kind: 'needs-sign-in', words: loginWayOf(tool).words },
    };
  if (tool.signIn === 'machine' && tool.signedIn === 'yes')
    return {
      key: tool.key,
      label: tool.label,
      state: { kind: 'ready', words: 'Signed in on this computer', seenOnly: true },
    };
  if (tool.signIn === 'machine')
    return {
      key: tool.key,
      label: tool.label,
      state: {
        kind: 'machine',
        words: `${tool.label} signs in with its own CLI on this machine. Ferretry stores nothing.`,
        ...(tool.signedIn === 'no' ? { seen: 'no' as const } : {}),
      },
    };
  const way = loginWayOf({ accepts: tool.accepts, ownSignIn: tool.ownSignIn }).words;
  const mine = list.logins.filter(login => drives(login, keys));
  const live = mine.filter(enabled);
  const ready = live.find(works);
  const state = ((): RowState => {
    if (ready !== undefined) return { kind: 'ready', words: readyWords(ready, tool.label) };
    if (live.some(login => login.status.word === 'checking')) return { kind: 'checking' };
    const waiting = live.filter(login => login.status.word === 'needs_sign_in');
    if (waiting.some(login => login.signIn.available)) return { kind: 'needs-sign-in', words: way };
    const fixed = waiting.find(login => !login.signIn.available);
    if (fixed !== undefined && !fixed.signIn.available) return { kind: 'fixed', words: fixed.signIn.reason };
    return { kind: 'needs-sign-in', words: way };
  })();
  const login = ready ?? live[0];
  return {
    key: tool.key,
    label: tool.label,
    state,
    ...(login === undefined ? {} : { loginId: login.id }),
    ...(tool.ownSignIn === true ? { ownSignIn: true as const } : {}),
  };
}

/** The row of a ticked tool that is not on this machine: its card installs it. */
const missingRowOf = (tool: Pick<HarnessView, 'key' | 'label'>): SignInRow => ({
  key: tool.key,
  label: tool.label,
  state: { kind: 'missing', words: 'Not on this computer yet' },
});

/** What the built-in row says while it has no login: it takes a key or an endpoint, never a subscription. */
const BUILTIN_NEEDS_WORDS = 'Ferretry needs an API key or an endpoint';

/** The ONE row for the built-in Ferretry agent (both its keys): logins that drive either key count, and only keys are offered. */
function builtinRowOf(tools: readonly HarnessView[], list: LoginList): SignInRow {
  const row = rowOf(
    { key: BUILTIN_ROW, label: builtinTitle(tools) },
    list,
    tools.map(tool => tool.key),
  );
  const refusal = tools.find(tool => tool.subscriptionRefusal !== undefined)?.subscriptionRefusal;
  return {
    ...row,
    state: row.state.kind === 'needs-sign-in' ? { kind: 'needs-sign-in', words: BUILTIN_NEEDS_WORDS } : row.state,
    ...(tools.every(takesKeysOnly) ? { keysOnly: true as const } : {}),
    ...(refusal === undefined ? {} : { refusal }),
  };
}

/** The keys the picker left ticked (`agentsOn` in the run's memory), or, when the memory is gone (a reload), every installed tool. */
export function tickedKeys(
  memory: Readonly<Record<string, unknown>>,
  tools: readonly HarnessView[],
): readonly string[] {
  const said = memory.agentsOn;
  const keys =
    typeof said === 'string'
      ? said.split(',').filter(key => key !== '')
      : tools.filter(tool => tool.install?.found === true).map(tool => tool.key);
  return tools.filter(tool => keys.includes(tool.key) && hasRow(tool)).map(tool => tool.key);
}

/** The rows of the page, in the one tool order (the built-in agent's one row where Ferretry Free stands). */
export function rowsOf(
  tools: readonly HarnessView[],
  memory: Readonly<Record<string, unknown>>,
  list: LoginList,
): readonly SignInRow[] {
  const ticked = tickedKeys(memory, tools);
  const shown = inToolOrder(
    tools.filter(tool => ticked.includes(tool.key)),
    tool => tool.key,
  );
  const builtin = shown.filter(isBuiltin);
  return shown.flatMap((tool, place) => {
    if (isMissingTool(tool)) return [missingRowOf(tool)];
    if (!isBuiltin(tool)) {
      const plain = rowOf(tool, list);
      // A tool with no sign-in of its own here that takes a key only (OpenCode): the row offers the key, never a subscription Sign in.
      const row =
        !SIGN_IN_TOOLS.includes(tool.key) && tool.signIn !== 'machine' && tool.ownSignIn !== true && takesKeysOnly(tool)
          ? { ...plain, keysOnly: true as const }
          : plain;
      return [tool.install?.found === true ? row : { ...row, notHere: true as const }];
    }
    return shown.findIndex(isBuiltin) === place ? [builtinRowOf(builtin, list)] : [];
  });
}

/** A row that needs the person: anything but a login that works. */
export const needsLogin = (row: SignInRow): boolean => row.state.kind !== 'ready';

/** Whether the page has nothing to ask: no ticked tool, or every one of them already works. */
export const nothingToAsk = (rows: readonly SignInRow[]): boolean =>
  !rows.some(needsLogin) && !rows.some(row => row.state.kind === 'ready' && row.state.seenOnly === true);

/** A row that COUNTS toward Next: a login Ferretry can read. A machine sign-in cannot be read, so it never counts (it never holds Next). */
const counts = (row: SignInRow): boolean =>
  row.state.kind !== 'machine' && !(row.state.kind === 'ready' && row.state.seenOnly === true);

/** Next is DARK only while no ticked tool that counts has a login that works: one ready tool is enough, the others can be signed in later in Settings. */
export const nextIsDark = (rows: readonly SignInRow[]): boolean => {
  const counted = rows.filter(counts);
  return counted.length > 0 && !counted.some(row => row.state.kind === 'ready');
};

/** Whether a row offers **Sign in** (a flow to open, or for a machine sign-in the command to run): a login that cannot be signed in here, or one being checked, does not. */
export const offersSignIn = (row: SignInRow): boolean =>
  row.keysOnly !== true && (row.state.kind === 'needs-sign-in' || row.state.kind === 'machine');

/**
 * The command as it is shown and copied: a path with a space or a quote is single-quoted for a POSIX shell (a quote inside becomes
 * `'\''`), anything plain stays as it is.
 */
export const commandWords = (command: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/u.test(command) ? command : `'${command.replaceAll("'", "'\\''")}'`;

/** Whether a row offers **Use an API key**: every row that is not ready, except one still being checked. */
export const offersKey = (row: SignInRow): boolean => row.state.kind === 'needs-sign-in' || row.state.kind === 'fixed';

/** What is said under the list: while Next is dark, what to sign in to ("Sign in to Claude Code and Codex."); once one tool is ready, that the open ones can wait ("Codex can be signed in later in Settings."). */
export const missingLine = (rows: readonly SignInRow[]): string => {
  if (nextIsDark(rows)) return holdWords(rows).replace(/, or press Skip for now\.$/u, '.');
  // Only a tool that is here and waits for its sign-in can wait: one not installed, or still being checked, is not said (the foot already says "later in Settings").
  const open = rows.filter(
    row => needsLogin(row) && row.notHere !== true && row.state.kind !== 'missing' && row.state.kind !== 'checking',
  );
  // A tool whose sign-in cannot be seen is not "open": it may well be signed in. Only one seen to be signed out can wait.
  const unseen = open.filter(row => row.state.kind === 'machine' && row.state.seen !== 'no');
  const waiting = open.filter(row => !unseen.includes(row));
  return [
    waiting.length === 0 ? '' : `${namesOf(waiting)} can wait.`,
    ...unseen.map(row => `Ferretry cannot see whether ${row.label} is signed in.`),
  ]
    .filter(line => line !== '')
    .join(' ');
};

const namesOf = (held: readonly SignInRow[]): string => {
  const names = held.map(row => row.label);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
};

/** The sentence Next refuses with while no ticked tool has a login that works. */
export function holdWords(rows: readonly SignInRow[]): string {
  const named = namesOf;
  const held = rows.filter(row => needsLogin(row) && counts(row));
  const install = held.filter(row => row.state.kind === 'missing');
  const signIn = held.filter(row => row.state.kind !== 'missing');
  const said = [
    ...(signIn.length === 0 ? [] : [`Sign in to ${named(signIn)}`]),
    ...(install.length === 0 ? [] : [`Install ${named(install)}`]),
  ];
  return `${said.join(', and ')}, or press Skip for now.`;
}
