/**
 * WHAT ONE CHAT'S FERRET NEEDS OF ITS LOGIN, decided from two facts of the daemon: the ferret's own record (which login it
 * stands on, whether it runs, what ended it) and that login's own status. Never from a word of the transcript.
 *
 * The answers, in the order a person meets them: the login needs a sign-in or a key (`needs`); it is good again and the
 * ferret can go on when the person says so (`go-on`); it went on and its tool still says the sign-in ended, so the running
 * tool holds the old one and only a restart helps (`stuck`). Anything else is nothing at all.
 */
import { z } from 'zod';
import { type LoginList, type LoginNeed, loginNeed, type LoginView } from '../../contract/index.ts';

const FerretRead = z.looseObject({
  id: z.string().min(1),
  state: z.enum(['starting', 'working', 'idle', 'stopped']),
  harness: z.string().optional(),
  login: z.string().optional(),
  runtime: z.string().optional(),
  machine: z.string().optional(),
  finishedAt: z.unknown().optional(),
  movedTo: z.unknown().optional(),
  cause: z.looseObject({ kind: z.string() }).optional(),
  stateAt: z.string().min(1),
  launchCount: z.number().optional(),
});

/** What the chat's ferret is, as far as its login matters. */
export interface FerretFacts {
  readonly id: string;
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  readonly harness?: string;
  readonly login?: string;
  readonly runtime?: string;
  /** Its agent died on a login that had ended. */
  readonly endedWithLogin: boolean;
  /** It said its work is done, was moved elsewhere, or runs on another computer: its login is not this chat's business. */
  readonly over: boolean;
  /** Since when it stands where it stands: the same on every device that looks at it. */
  readonly since: string;
  /** How often it was launched: one more once a restart is done. */
  readonly launches: number;
}

/** Ferrets' summary of one ferret, narrowed; `undefined` when this build cannot read it. */
export const ferretFactsOf = (raw: unknown): FerretFacts | undefined => {
  const read = FerretRead.safeParse(raw);
  if (!read.success) return undefined;
  const { id, state, harness, login, runtime, machine, finishedAt, movedTo, cause, stateAt, launchCount } = read.data;
  return {
    id,
    state,
    ...(harness === undefined ? {} : { harness }),
    ...(login === undefined ? {} : { login }),
    ...(runtime === undefined ? {} : { runtime }),
    endedWithLogin: state === 'stopped' && cause?.kind === 'login_ended',
    over: finishedAt !== undefined || movedTo !== undefined || machine !== undefined || cause?.kind === 'completed',
    since: stateAt,
    launches: launchCount ?? 0,
  };
};

/** The login a ferret stands on: the one its record names, else the one its runtime uses. */
export const loginOfFerret = (ferret: FerretFacts, list: LoginList): LoginView | undefined =>
  ferret.login === undefined
    ? list.logins.find(login => ferret.runtime !== undefined && login.usedBy.includes(ferret.runtime))
    : list.logins.find(login => login.id === ferret.login);

/** Whether a ferret still goes on with this login: it is not over, and the login is there and not switched off. */
export const goesOnWith = (ferret: FerretFacts, login: LoginView | undefined): login is LoginView =>
  !ferret.over && login !== undefined && login.disabled === undefined;

/**
 * How a ferret goes on. `message`: it runs, so it is told. `resume`: it stopped, so it is started with the message.
 * `restart`: it runs, but with what it was started with, so it is started again with its conversation and then told.
 *
 * Nobody has measured whether a RUNNING tool takes a new sign-in. Where the daemon can see that it did not (Claude Code's own
 * "sign-in ended" line), the message goes first and a restart is offered when the line comes back. Where it cannot, and for a
 * key, which is handed over at a start, the ferret is restarted at once: right in both cases.
 */
export type GoOnWay = 'message' | 'resume' | 'restart';

export type ChatSignIn =
  | { readonly kind: 'none' }
  | { readonly kind: 'needs'; readonly login: LoginView; readonly need: LoginNeed }
  | { readonly kind: 'go-on'; readonly login: LoginView; readonly way: GoOnWay }
  /** The person let it restart; it is told by itself once that restart is done. */
  | { readonly kind: 'restarting'; readonly login: LoginView }
  /** It went on and met the same end. Running, a restart takes the new sign-in up; stopped, it had it, so the sign-in is done anew. */
  | { readonly kind: 'stuck'; readonly login: LoginView; readonly way: 'restart' | 'sign-in' };

const NONE: ChatSignIn = { kind: 'none' };

/** The one tool whose "sign-in ended" line the daemon reads on its screen (`login-ended`). */
const SAYS_IT_ENDED = 'claude-code';

export interface ChatSignInFacts {
  readonly ferret: FerretFacts | undefined;
  readonly list: LoginList | undefined;
  /** The logins that are being checked and that nothing is known about yet: nothing is said about them. */
  readonly unsure?: ReadonlySet<string> | undefined;
  /** This page saw the ferret's login wait for the person, by the login's id. */
  readonly sawNeed: string | undefined;
  /** The ferret's tool shows its own "sign-in ended" line now, as the daemon reads its pane. */
  readonly toolSaysEnded: boolean;
  /** "Go on" was pressed here and the ferret has moved since, so what it shows now is its answer to that press. */
  readonly wentOn: boolean;
  /** A restart was asked for here: it is still to come, or it is done and the message that follows it is not sent. */
  readonly restart?: 'waits' | 'done' | undefined;
}

export const chatSignInOf = (facts: ChatSignInFacts): ChatSignIn => {
  const { ferret, list, sawNeed, toolSaysEnded, wentOn, restart } = facts;
  if (ferret === undefined || list === undefined || ferret.over) return NONE;
  const login = loginOfFerret(ferret, list);
  if (login === undefined) return NONE;
  const need = loginNeed(login);
  if (need !== undefined) return { kind: 'needs', login, need };
  if (login.disabled !== undefined || facts.unsure?.has(login.id) === true) return NONE;
  if (ferret.state === 'stopped') {
    if (wentOn && ferret.endedWithLogin) return { kind: 'stuck', login, way: 'sign-in' };
    return ferret.endedWithLogin || sawNeed === login.id ? { kind: 'go-on', login, way: 'resume' } : NONE;
  }
  if (restart === 'waits') return { kind: 'restarting', login };
  if (restart === 'done') return { kind: 'go-on', login, way: 'message' };
  if (ferret.state !== 'idle') return NONE;
  if (wentOn) return toolSaysEnded ? { kind: 'stuck', login, way: 'restart' } : NONE;
  if (!toolSaysEnded && sawNeed !== login.id) return NONE;
  const seen = login.store !== 'environment' && ferret.harness === SAYS_IT_ENDED;
  return { kind: 'go-on', login, way: seen ? 'message' : 'restart' };
};

/**
 * WHICH RECOVERY of the login this is, and another one after a later end. For a login Ferretry keeps it is the login's own
 * sign-in counter, the same on every device whatever it saw. The daemon counts no recovery of a key, misses the sign-in in a
 * terminal of a login shared with it, and an older one may send no counter: there it is the moment the ferret has stood still
 * since, so ONLY devices that saw it stand at the same moment name the same recovery.
 */
export const recoveryOf = (login: Pick<LoginView, 'store' | 'signInCounter'>, standsSince: string): string =>
  login.store === 'ferretry' && login.signInCounter !== undefined
    ? String(login.signInCounter)
    : `${String(login.signInCounter ?? 0)} since ${standsSince}`;

/**
 * WHICH message a press is: worked out from the whole of ferret, login and recovery, never made up, so two devices, two chats and
 * a reload press the same one and the ferret is told once. `again` tells a restart after a "Go on" that did not help from the
 * one before it.
 */
export const goOnId = async (
  ferret: string,
  login: Pick<LoginView, 'id'>,
  recovery: string,
  again?: number,
): Promise<string> => {
  const about = new TextEncoder().encode(JSON.stringify([ferret, login.id, recovery, again ?? null]));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', about));
  return `go-on-${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
};

/** The one ordinary message "Go on" sends: it names the login and nothing else. */
export const goOnMessage = (login: Pick<LoginView, 'id' | 'store'>): string =>
  login.store === 'environment'
    ? `The login ${login.id} has its key again. Go on from where you stopped.`
    : `The login ${login.id} is signed in again. Go on from where you stopped.`;
