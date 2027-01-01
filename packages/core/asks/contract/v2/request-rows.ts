/**
 * IS THIS ROW A REQUEST? (owner, 25 Dec 2026: "make sure requests and agendas are two different things".) A Request is what a ferret or the
 * machine stands still for until the owner acts: a command to allow, a code, a password, a sign-in, a held setting. Everything else in the
 * store is an item (something to talk about, decide or know) or a notice.
 *
 * THE PROGRAM SAYS IT, NEVER THE WORDS: only a row the daemon raised can be one, by its kind or by its raiser AND raise key. A `request`
 * block a ferret wrote makes no Request. Nothing is stored for it: the row holds all of it already.
 *
 * ONE TABLE, two readers: {@link requestMark} reads a row in memory, {@link REQUEST_ROW_SQL} is the same table as a WHERE. A test compares them.
 *
 * It is for showing, counting and searching. A raiser that finds its own row, and what decides about the phone (`isRequestAsk`), do not use it.
 */
import type { AskRow } from './find.ts';
import { oneOffHash } from './topics.ts';

/** `own`: the Request itself. (What an older build made beside one is no Request: it is an ordinary item the owner closes.) */
export type RequestMark = NonNullable<AskRow['request']>;

/** Whatever plugin raises them, the daemon's own approvals and inputs are Requests. */
const REQUEST_TYPES: readonly AskRow['type'][] = ['input', 'permission'];

/** Every other Request, by who raises it and how its raise key reads (`*` is any text; nothing else is special). */
const REQUEST_KEYS: Readonly<Record<string, readonly string[]>> = {
  // A code, a password, a secret to allow.
  vault: ['vault.input:*'],
  // Approve on your phone, a device code, a sign-in's plan, a password change, an SSH key.
  accounts: ['accounts.*'],
  // A setting the machine holds until the owner allows it, or one approval for all that one ferret changed.
  // And a plugin or a setting a ferret asks for.
  // And a call Ferretry refused a ferret, which an Allow runs.
  kernel: ['config-held:*', 'config-held-set:*', 'ferret-ask:*', 'bypass:*'],
  // A ferret's ask for a device to be added.
  access: ['pair-ask:*'],
  // A login that ended: always a Request, one for each login.
  logins: ['logins.login-ended:*'],
  // EVERY YES IS A REQUEST (owner, 28 Dec 2026, 1:18 PM: "its login AND perms -- all are requests ... they route to requests"): a ferret that
  // waits for the yes to a merge, a push or a GitHub command at Ask me stands still for it, so it is a Request with an end and a default of
  // no. (This reverses the earlier rule that kept a merge and a push as an item with no clock.) Each key names the exact act the yes lets
  // through, so one yes never covers another act or another ferret.
  'git-accounts': ['git-accounts.signed-out:*', 'merge-press:*', 'gh-ask:*'],
  // A tool a ferret asks for: its own question (the identity is a hash of exactly what the yes lets through) and the install round.
  tools: ['tool-ask:*', 'tools.need:*', 'tools.update:*'],
  mcp: ['mcp.sign-in:*', 'mcp.evening:*'],
  // A command to allow, a dialog of the harness, or helpers that wait for either. A ferret's own question is an item.
  conversation: ['conversation.prompt:p:permission:*', 'conversation.prompt:p:dialog:*', 'conversation.prompt:g:*'],
  warden: ['f.*.warden-dialog:*'],
  // A ferret asks whether it may run commands on a worker computer: answered on its card, with the passkey the worker checks.
  'worker-access': ['worker-access.ask:*'],
  // A paid call that waits for the owner's word.
  create: ['create-spend:*'],
};

/**
 * THE QUESTIONS WHOSE YES IS A RIGHT (a merge, a push, a GitHub command at Ask me, a tool a ferret asks for, a call a ferret was refused): who raises them and how their keys
 * start. They are Requests by the table above, but they are asked with the ordinary raise (no problem key, so one yes never covers another act),
 * so a lock screen, a tap and the window know them by THIS list, never by a name inside the raise.
 */
export const RIGHT_QUESTION_RAISERS: readonly string[] = ['git-accounts', 'tools', 'kernel'];
const RIGHT_QUESTION_KEYS: readonly string[] = [
  'merge-press:',
  'gh-ask:',
  'tool-ask:',
  'tools.need:',
  'tools.update:',
  'bypass:',
];

/** Whether a row (a list row, or an ask read whole) is such a question: by who raised it and its key, or by the mark the table gave it. A notice is none. */
export const isRightQuestionRow = (row: {
  readonly type?: string | undefined;
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
  readonly request?: 'own' | undefined;
}): boolean =>
  row.raiser !== undefined &&
  RIGHT_QUESTION_RAISERS.includes(row.raiser) &&
  row.type !== 'notice' &&
  // The kernel's other Requests are decided at their own place: of its rows only a question with buttons of its own is one.
  ((row.request === 'own' && (row.raiser !== 'kernel' || row.type === 'choice')) ||
    RIGHT_QUESTION_KEYS.some(prefix => row.raiseKey?.startsWith(prefix) === true));

/** Raised with no raise key: the sign-in ahead of time (Logins). */
const KEYLESS: Readonly<Record<string, readonly AskRow['type'][]>> = {
  logins: ['agenda'],
};

export interface RequestRowFacts {
  readonly type: AskRow['type'];
  readonly raisedBy: AskRow['raisedBy'];
  readonly raiser: string;
  readonly raiseKey: string | null;
}

const regexOf = (glob: string): RegExp =>
  new RegExp(`^${glob.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`).replaceAll('*', '.*')}$`, 'su');

const MATCHERS: ReadonlyMap<string, readonly RegExp[]> = new Map(
  Object.entries(REQUEST_KEYS).map(([raiser, globs]) => [raiser, globs.map(regexOf)]),
);

/** What a row is to the owner's Requests, or `undefined` for an item or a notice. */
export function requestMark({ type, raisedBy, raiser, raiseKey }: RequestRowFacts): RequestMark | undefined {
  if (raisedBy !== 'daemon') return undefined;
  if (REQUEST_TYPES.includes(type)) return 'own';
  if (raiseKey === null) return KEYLESS[raiser]?.includes(type) === true ? 'own' : undefined;
  return MATCHERS.get(raiser)?.some(key => key.test(raiseKey)) === true ? 'own' : undefined;
}

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const oneOf = (texts: readonly string[]): string => `(${texts.map(quoted).join(', ')})`;

/**
 * The same table over the columns of `asks`: true for a Request, false (never NULL) for everything else, so `NOT` is safe.
 * Constants only: nothing of a caller's is in it.
 */
export const REQUEST_ROW_SQL: string = `(raised_by = 'daemon' AND (${[
  `kind IN ${oneOf(REQUEST_TYPES)}`,
  ...Object.entries(KEYLESS).map(
    ([raiser, types]) => `(raise_key IS NULL AND raiser = ${quoted(raiser)} AND kind IN ${oneOf(types)})`,
  ),
  ...Object.entries(REQUEST_KEYS).map(
    ([raiser, globs]) =>
      `(raiser = ${quoted(raiser)} AND (${globs
        .map(glob => `coalesce(raise_key, '') GLOB ${quoted(glob)}`)
        .join(' OR ')}))`,
  ),
].join(' OR ')}))`;

/** A short name of a Request's key (it says nothing of the key). */
const sharedName = (raiseKey: string): string => oneOffHash(raiseKey).slice(0, 16);

/**
 * WHAT THE OWNER MAY PUT AWAY from the Requests page, by who raised it and how its key reads: an ended login and a signed-out GitHub account.
 * They are notices with no request fields, so `/end` refuses them, and nobody answers them: a login he deleted would stand for ever.
 * Everything else (first of all an approval on the phone and a device code, which the ferret still waits for) is not offered, and the route
 * refuses it too.
 */
const PUT_AWAY_KEYS: Readonly<Record<string, string>> = {
  logins: 'logins.login-ended:',
  'git-accounts': 'git-accounts.signed-out:',
};
export function canPutAway({ raiser, raiseKey }: Pick<RequestRowFacts, 'raiser' | 'raiseKey'>): boolean {
  const prefix = PUT_AWAY_KEYS[raiser];
  return prefix !== undefined && raiseKey !== null && raiseKey.startsWith(prefix);
}

/**
 * A list row's fields for a Request: its mark, a short name of its key when it has one, and `putAway` when the owner may
 * take it off the page himself. Nothing for any other row.
 */
export function requestFlag(row: RequestRowFacts): Pick<AskRow, 'request' | 'requestKey' | 'putAway'> {
  const request = requestMark(row);
  if (request === undefined) return {};
  return {
    request,
    ...(row.raiseKey === null ? {} : { requestKey: sharedName(row.raiseKey) }),
    ...(canPutAway(row) ? { putAway: true as const } : {}),
  };
}
