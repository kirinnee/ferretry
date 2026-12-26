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
import { oneOffHash, oneOffKey, oneOffTopicKey } from './topics.ts';

/** `own`: the Request itself. `twin`: a small agenda or topic made beside one, which only says it again. */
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
  kernel: ['config-held:*', 'config-held-set:*'],
  // A login that ended: always a Request, one for each login.
  logins: ['logins.login-ended:*'],
  // A ferret that waits for the yes to a merge or a push is NOT here, on purpose: the owner decides about content there, so it is an item with
  // no clock and stays until it is settled; a Request is what a ferret stands still without NOW, and it ends.
  'git-accounts': ['git-accounts.signed-out:*'],
  mcp: ['mcp.sign-in:*', 'mcp.evening:*'],
  // A command to allow, a dialog of the harness, or helpers that wait for either. A ferret's own question is an item.
  conversation: ['conversation.prompt:p:permission:*', 'conversation.prompt:p:dialog:*', 'conversation.prompt:g:*'],
  warden: ['f.*.warden-dialog:*'],
  // A paid call that waits for the owner's word.
  create: ['create-spend:*'],
};

/** Raised with no raise key: the sign-in ahead of time (Logins), and the topics made for it and for a held setting. */
const KEYLESS: Readonly<Record<string, readonly AskRow['type'][]>> = {
  logins: ['agenda', 'topic'],
  kernel: ['topic'],
};

export interface RequestRowFacts {
  readonly type: AskRow['type'];
  readonly raisedBy: AskRow['raisedBy'];
  readonly raiser: string;
  readonly raiseKey: string | null;
}

const regexOf = (glob: string): RegExp =>
  new RegExp(`^${glob.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`).replaceAll('*', '.*')}$`, 'su');

const own = (globs: readonly string[]): readonly RegExp[] => globs.map(regexOf);
const twins = (globs: readonly string[]): readonly RegExp[] =>
  globs.flatMap(glob => [regexOf(oneOffKey(glob)), regexOf(oneOffTopicKey(glob))]);

const MATCHERS: ReadonlyMap<string, { readonly own: readonly RegExp[]; readonly twins: readonly RegExp[] }> = new Map(
  Object.entries(REQUEST_KEYS).map(([raiser, globs]) => [raiser, { own: own(globs), twins: twins(globs) }]),
);

/** What a row is to the owner's Requests, or `undefined` for an item or a notice. */
export function requestMark({ type, raisedBy, raiser, raiseKey }: RequestRowFacts): RequestMark | undefined {
  if (raisedBy !== 'daemon') return undefined;
  if (REQUEST_TYPES.includes(type)) return 'own';
  if (raiseKey === null)
    return KEYLESS[raiser]?.includes(type) === true ? (type === 'topic' ? 'twin' : 'own') : undefined;
  const keys = MATCHERS.get(raiser);
  if (keys?.own.some(key => key.test(raiseKey)) === true) return 'own';
  return keys?.twins.some(key => key.test(raiseKey)) === true ? 'twin' : undefined;
}

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const oneOf = (texts: readonly string[]): string => `(${texts.map(quoted).join(', ')})`;

/**
 * The same table over the columns of `asks`: true for a Request and for its twins, false (never NULL) for everything else, so `NOT` is safe.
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
        .flatMap(glob => [glob, oneOffKey(glob), oneOffTopicKey(glob)])
        .map(glob => `coalesce(raise_key, '') GLOB ${quoted(glob)}`)
        .join(' OR ')}))`,
  ),
].join(' OR ')}))`;

/** How a Request and its twins name each other in a list: a short name of the key they share (it says nothing of the key). */
const sharedName = (raiseKey: string): string => oneOffHash(raiseKey.replace(/^oneof[ft]:/u, '')).slice(0, 16);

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
 * A list row's fields for a Request: its mark, the name it shares with its twins when it has a raise key, and `putAway` when the owner may
 * take it off the page himself. Nothing for any other row.
 */
export function requestFlag(row: RequestRowFacts): Pick<AskRow, 'request' | 'requestKey' | 'putAway'> {
  const request = requestMark(row);
  if (request === undefined) return {};
  return {
    request,
    ...(row.raiseKey === null ? {} : { requestKey: sharedName(row.raiseKey) }),
    ...(request === 'own' && canPutAway(row) ? { putAway: true as const } : {}),
  };
}

/** Requests as the owner reads them: a twin is left out while the Request it repeats is in `rows`, and stays when it is the only one that says it. */
export function withoutTwins<Row extends Pick<AskRow, 'request' | 'requestKey'>>(rows: readonly Row[]): readonly Row[] {
  const said = new Set(rows.flatMap(row => (row.request === 'own' ? [row.requestKey] : [])));
  return rows.filter(row => row.request !== 'twin' || row.requestKey === undefined || !said.has(row.requestKey));
}
