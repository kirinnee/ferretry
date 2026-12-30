/**
 * THE SIGN-IN CARD, AS DECISIONS (docs/input-requests.md, "A sign-in is one request"; the one list is the card rules, part 1).
 *
 * Everything the card says that is not drawing lives here as a pure function: how an address reads, which sentence a step that went
 * wrong becomes, what Stop says was already typed, the words of the Save question. The card draws what these return and decides
 * nothing else. Nothing here ever holds a value: the contract has no place for one, and these functions read names only.
 */
import type { SignInCard, SignInStepKind } from '../../contract/sign-in-run.ts';

type Step = SignInCard['steps'][number];

// ─── addresses ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How one address is drawn: whole, with a lock only where it is encrypted, and in its `xn--` form too when the name has foreign letters. */
interface AddressView {
  /** The name as a person reads it (foreign letters decoded), with a port that is not the usual one: it belongs to the address. */
  readonly text: string;
  /** The same, split after each dot: a part is never broken inside, a hyphen is no place to break. */
  readonly parts: readonly { readonly text: string; readonly upTo: string }[];
  /** The `xn--` form of the name, on a line of its own; only when it differs from {@link text}. */
  readonly ascii: string | undefined;
  /** A part of the name is longer than a phone's line allows at the big size: the head then takes the field's size. */
  readonly longPart: boolean;
  /** `https`: the lock. Anything else (this very computer over `http`) shows no lock and says "not encrypted". */
  readonly secure: boolean;
}

/** A part longer than this (characters) may not fit a phone's line at the big size. */
const LONG_PART = 24;

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
/** The last code point Unicode has. */
const LAST_LETTER = 0x10ffff;

function adapt(delta: number, points: number, first: boolean): number {
  let value = first ? Math.floor(delta / 700) : delta >> 1;
  value += Math.floor(value / points);
  let step = 0;
  while (value > ((BASE - T_MIN) * T_MAX) >> 1) {
    value = Math.floor(value / (BASE - T_MIN));
    step += BASE;
  }
  return step + Math.floor(((BASE - T_MIN + 1) * value) / (value + 38));
}

/** One `xn--` part back to its letters (RFC 3492), or `undefined` when it is not valid punycode. */
function unpunycode(input: string): string | undefined {
  const marker = input.lastIndexOf('-');
  const out: number[] = [];
  for (let index = 0; index < Math.max(marker, 0); index += 1) out.push(input.charCodeAt(index));
  let n = 128;
  let bias = 72;
  let i = 0;
  let at = marker > 0 ? marker + 1 : 0;
  while (at < input.length) {
    const before = i;
    let weight = 1;
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return undefined;
      const code = input.charCodeAt(at);
      at += 1;
      const digit = code - 48 < 10 ? code - 22 : code - 65 < 26 ? code - 65 : code - 97 < 26 ? code - 97 : BASE;
      if (digit >= BASE) return undefined;
      i += digit * weight;
      const threshold = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < threshold) break;
      weight *= BASE - threshold;
    }
    const length = out.length + 1;
    bias = adapt(i - before, length, before === 0);
    n += Math.floor(i / length);
    i %= length;
    // Past the last letter there is: `String.fromCodePoint` would throw while the card is drawn.
    if (n > LAST_LETTER) return undefined;
    out.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...out);
}

/** A host name with each `xn--` part decoded (a part that does not decode stays as it is). */
const readable = (host: string): string =>
  host
    .split('.')
    .map(part => (part.startsWith('xn--') ? (unpunycode(part.slice(4)) ?? part) : part))
    .join('.');

/** An address from the contract (an exact origin) as the card draws it. */
export function addressView(origin: string): AddressView {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    // The contract only carries exact origins; anything else is drawn as the whole text, never cut.
    return {
      text: origin,
      parts: [{ text: origin, upTo: origin }],
      ascii: undefined,
      longPart: origin.length > LONG_PART,
      secure: false,
    };
  }
  const port = url.port === '' ? '' : `:${url.port}`;
  const host = readable(url.hostname);
  const text = `${host}${port}`;
  const ascii = url.hostname === host ? undefined : `${url.hostname}${port}`;
  const labels = url.hostname.startsWith('[') ? [host] : host.split('.');
  const written = labels.map((label, at) => `${label}${at === labels.length - 1 ? port : '.'}`);
  const parts = written.map((text, at) => ({ text, upTo: written.slice(0, at + 1).join('') }));
  return {
    text,
    parts,
    ascii,
    longPart: labels.some(label => label.length > LONG_PART),
    secure: url.protocol === 'https:',
  };
}

export const NOT_ENCRYPTED = 'not encrypted';

// ─── what is typed, and what goes wrong ────────────────────────────────────────────────────────────────────────────────

/** The boxes a step asks for, as the names the card says. */
type Role = 'username' | 'password' | 'code';
const ROLES_OF: Readonly<Record<SignInStepKind, readonly Role[]>> = {
  username: ['username'],
  password: ['password'],
  login: ['username', 'password'],
  code: ['code'],
  phone: [],
  person: [],
};
const ORDER: readonly Role[] = ['username', 'password', 'code'];

const list = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** Whether the owner's value for this row went to the site: it was sent (done), or sent and refused (asked again). */
const typedRow = (row: Step): boolean =>
  row.state === 'done' || (row.problem !== undefined && row.problem !== 'saved_unusable');

/** "Stopped. Your username was typed there; the password was not." What Stop says, from the rows the card shows. Never a value. */
export function stoppedWords(card: Pick<SignInCard, 'steps'>): string {
  const typed = new Set<Role>();
  const left = new Set<Role>();
  for (const row of card.steps) for (const role of ROLES_OF[row.kind]) (typedRow(row) ? typed : left).add(role);
  const was = ORDER.filter(role => typed.has(role));
  const not = ORDER.filter(role => !typed.has(role) && left.has(role));
  if (was.length === 0) return 'Stopped. Nothing was typed.';
  const first = `Your ${list(was)} ${was.length > 1 ? 'were' : 'was'} typed there`;
  return not.length === 0
    ? `Stopped. ${first}.`
    : `Stopped. ${first}; the ${list(not)} ${not.length > 1 ? 'were' : 'was'} not.`;
}

const NAME_OF: Readonly<Record<SignInStepKind, string>> = {
  username: 'username',
  password: 'password',
  login: 'sign-in',
  code: 'code',
  phone: 'approval',
  person: 'step',
};

/** The amber box over the field: what happened, what to do, in two sentences. `undefined` when nothing went wrong on this step. */
export function wrongWords(card: Pick<SignInCard, 'steps' | 'changed'>): string | undefined {
  if (card.changed === true) return 'The site has changed. Ferretry asks step by step now. Nothing more was typed.';
  const row = card.steps.find(each => each.state === 'now' && each.problem !== undefined);
  if (row === undefined) return undefined;
  if (row.problem === 'saved_unusable') return 'The saved account could not be used here. Type it yourself.';
  return row.problem === 'too_old'
    ? 'This code was too old. Type a new one.'
    : `The site did not take the ${NAME_OF[row.kind]}. Type it again.`;
}

/** The step the owner is asked about now, if any. */
export const nowRow = (card: Pick<SignInCard, 'steps'>): Step | undefined =>
  card.steps.find(each => each.state === 'now');

const LABEL_OF: Readonly<Record<SignInStepKind, string>> = {
  username: 'username',
  password: 'password',
  login: 'username and password',
  code: 'code',
  phone: 'your phone',
  person: 'your turn',
};

/** The steps still to do that take a value, in order: what a press on a saved account covers, each at its own address. */
export const openSteps = (card: Pick<SignInCard, 'steps'>): readonly Step[] =>
  card.steps.filter(row => row.state !== 'done' && ROLES_OF[row.kind].length > 0);

/** What a press on the saved account says yes to, as one text: the account and every step it covers. */
export const coversKey = (card: Pick<SignInCard, 'steps' | 'saved'>): string =>
  JSON.stringify([card.saved?.entry, openSteps(card).map(row => [row.origin, row.kind])]);

/** The address the value for `role` goes to: the first step still to do that takes it. */
export const originFor = (card: Pick<SignInCard, 'steps' | 'start'>, role: Role | undefined): string =>
  openSteps(card).find(row => role !== undefined && ROLES_OF[row.kind].includes(role))?.origin ??
  nowRow(card)?.origin ??
  card.start;

/** Whether every value of this step stands in a box already (every field at once): then it needs no "comes next" line. */
export const askedAlready = (row: Step, asked: readonly string[]): boolean =>
  ROLES_OF[row.kind].length > 0 && ROLES_OF[row.kind].every(role => asked.includes(role));

/** The line under the head, in the link colour: which step this is. */
export function stepWords(card: Pick<SignInCard, 'steps' | 'phase' | 'mode' | 'saved'>): string {
  if (card.phase === 'save') return 'Signed in';
  const at = card.steps.findIndex(each => each.state === 'now');
  if (at < 0 || card.phase === 'typing') return 'Signing in';
  if (card.phase === 'ask' && card.saved !== undefined) return 'Saved account';
  // Only the first question asks for everything; a later one (a code that waited too long) is one step again.
  if (card.phase === 'ask' && card.mode === 'all' && at === 0) return 'All steps at once';
  const row = card.steps[at];
  return row === undefined ? 'Signing in' : `Step ${at + 1}: ${LABEL_OF[row.kind]}`;
}

export const DONE_WORDS = 'sent, the site went on';
export const TYPED_WAITING_WORDS = 'typed, waiting for the site';

const SLEEP_NAME: Readonly<Record<SignInStepKind, string>> = {
  username: 'Username',
  password: 'Password',
  login: 'Username and password',
  code: 'Code',
  phone: 'Your phone',
  person: 'Your turn',
};

/** One quiet line for a step that is not asked yet. It names no address: that comes when the step wakes up. */
export const sleepWords = (kind: SignInStepKind): string =>
  kind === 'code' ? 'Code: the site sends it after your password.' : `${SLEEP_NAME[kind]}: comes next.`;

/** A sentence pair as two parts, the first one to be drawn stronger: "What happened. What to do." */
export function twoSentences(words: string): readonly [string, string] {
  const at = words.indexOf('. ');
  return at < 0 ? [words, ''] : [words.slice(0, at + 1), words.slice(at + 2)];
}

/** The one line under a password or a code box: what the ferret does not see. `undefined` under a username: it may stand on the page. */
export function neverSeesWords(role: Role, who: string): string | undefined {
  if (role === 'password') return `${who} never sees your password.`;
  if (role === 'code') return `${who} never sees your code.`;
  return undefined;
}

export const PHONE_TITLE = 'Approve on your phone';
export const PHONE_PICK = 'Pick this number there.';
export const PHONE_NO_NUMBER = 'Open the notice on your phone and approve it.';
export const PERSON_WORDS =
  'This step is yours. Do it on the page in the browser tab; Ferretry goes on when it is done.';
export const STOP_WORDS = 'Stop';
export const SEND_WORDS = 'Enter it';

// ─── every field at once, and a saved account ──────────────────────────────────────────────────────────────────────────

export const KEEP_WORDS = 'Save for next time, if the sign-in works';
/** Under the box of a code asked with everything else: it comes from an app and lives half a minute. */
export const CODE_LAST_WORDS = 'From your app. Type it last.';
export const SIGN_IN_WORDS = 'Sign in';
export const TYPE_INSTEAD_WORDS = 'Type it myself';
export const SAVED_ONLY_WORDS = 'One press, only at these addresses, only this time.';
export const SAVED_CODE_MADE = 'made by Ferretry';
export const SAVED_CODE_ASKED = 'asked when the site wants it';

// ─── the Save question ─────────────────────────────────────────────────────────────────────────────────────────────────

export const SAVE_TITLE = 'Save this account to sign in faster next time?';
export const SAVE_USES_WORDS = 'Only used at these addresses, and only after your press.';
export const SAVE_QUIET_WORDS = 'Ferretry remembers the steps of this site, never what you typed.';
export const CODE_ASKED_EACH_TIME = 'asked each time';
export const CODE_FROM_QUESTION = 'Where did the code come from?';
export const CODE_FROM_CHOICES = [
  ['app', 'App'],
  ['email', 'Email'],
  ['sms', 'SMS'],
] as const;
/** The owner ticked "Save for next time", the sign-in worked and the save did not. */
export const SAVE_FAILED_WORDS = 'You are signed in, but Ferretry could not save the account. Nothing was saved.';
export const TOO_LATE_WORDS = 'Too late: nothing was saved.';

/** "A ferret pressed "Not now" after your password." The button's own words as plain text, or "a button" when it had none. */
export const pressedWords = (pressed: true | string): string =>
  pressed === true
    ? 'A ferret pressed a button after your password.'
    : `A ferret pressed "${pressed}" after your password.`;

/** "You landed on app.example.com." */
export const landedWords = (origin: string): string => `You landed on ${addressView(origin).text}.`;

/** Whether the Save question's time (`save.until`) has gone by. */
export const savingTimeOver = (until: string, now: number): boolean => Date.parse(until) <= now;
