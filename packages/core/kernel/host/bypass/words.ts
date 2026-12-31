/**
 * THE WORDS OF THE WAY PAST A NO (docs/bypass.md): what the refusal adds, what the card shows, and what an answer may tell a ferret.
 */
import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import type { DoorKind } from './doors.ts';

/** The call as it was sent, whole. */
export interface CallText {
  readonly method: string;
  readonly path: string;
  readonly query: ReadonlyMap<string, readonly string[]>;
  readonly body: string;
}

/** What the refusal of a door that a card can not open says to do instead. */
export function insteadOf(kind: Exclude<DoorKind, 'work' | 'asked'>, binary: string): string {
  switch (kind) {
    case 'answer':
      return 'This is an answer only the owner gives: what it is about already waits in their Requests. Go on with your other work.';
    case 'value':
      return `The value of a secret is never given as text. Use it by its name: ${binary} secret use --help`;
    case 'form':
      return 'This is a step of a form or a sign-in the owner has open. Ask them in the chat to do it in the app.';
    case 'shown':
      return "What this gives is shown on the owner's own screen. Ask them in the chat to do it in the app.";
    case 'screen':
      return `This is the owner's own screen, call or device. To write to a ferret there is ${binary} send; for terminals and browser pages there are your own tools.`;
  }
}

/** The ready line of a refusal. */
export const askLine = (binary: string, code: string): string =>
  `To ask the owner for exactly this call: ${binary} bypass ${code} --why "<one sentence>". Go on with other work meanwhile: you are told what came of it.`;

const HIDDEN = '•••• (hidden)';

/** A JSON value with everything that looks like a credential hidden. */
function shown(name: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map(each => shown(name, each));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shown(key, child)]));
  if (typeof value === 'string' && (hiddenValue(name, value, 'words') || rawTextHoldsSecret(value))) return HIDDEN;
  return value;
}

/** The most of a call's own words a card draws; what is left out is said on it. */
export const CARD_BODY_MAX = 40_000;

/** What the call sends, as a person reads it: nothing hidden without saying so, nothing cut without saying so. */
function bodyText(body: string): string {
  if (body.trim() === '') return '';
  let text: string;
  try {
    text = JSON.stringify(shown('', JSON.parse(body)), null, 2) ?? '';
  } catch {
    text = rawTextHoldsSecret(body) ? HIDDEN : body;
  }
  return text.length <= CARD_BODY_MAX
    ? text
    : `${text.slice(0, CARD_BODY_MAX)}\n… and ${String(text.length - CARD_BODY_MAX)} more characters that are not shown`;
}

/** A fenced block that no line of its own text can close. */
function block(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/gu)].map(([run]) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

/** The longest reason a card draws. */
export const WHY_MAX = 1000;

/** The ferret's own words, as plain text: no link and no mark of theirs is drawn on a card. */
export function whyBlock(why: string): string {
  const line = why.replaceAll(/[\p{C}\s]+/gu, ' ').trim();
  if (line === '') return block('(it gave none)');
  if (rawTextHoldsSecret(line)) return block('(not shown: it holds something that looks like a key or a password)');
  return block(line.length <= WHY_MAX ? line : `${line.slice(0, WHY_MAX)}…`);
}

/** The call, whole, as it stands on the card. */
export function callBlock(call: CallText): string {
  const query = [...call.query].flatMap(([key, values]) =>
    values.map(value => `${key}=${hiddenValue(key, value, 'words') || rawTextHoldsSecret(value) ? HIDDEN : value}`),
  );
  const body = bodyText(call.body);
  const path = query.length === 0 ? call.path : `${call.path}?${query.join('&')}`;
  return block(body === '' ? `${call.method} ${path}` : `${call.method} ${path}\n\n${body}`);
}

const VERBS: Readonly<Record<string, string>> = { GET: 'read', DELETE: 'delete', PUT: 'set', PATCH: 'change' };

/** The act in a few plain words, from the door's own address: `POST /v1/daemon/restart` is "daemon restart". */
export function actWords(key: string): string {
  const cut = key.indexOf(' ');
  const method = key.slice(0, cut);
  const parts = key
    .slice(cut + 1)
    .split('/')
    .filter(part => part !== '' && part !== 'v1' && !/^[:*]/u.test(part))
    .map(part => part.replaceAll('-', ' '));
  const verb = VERBS[method];
  return [...(verb === undefined ? [] : [verb]), ...parts].join(' ') || 'this call';
}

/** The longest answer a ferret is told; what is left out is said. */
export const TOLD_MAX = 6000;

/** What of a door's answer a ferret may be told, or `undefined`: an answer that holds something like a credential is not repeated. */
export function answerTold(body: string): string | undefined {
  const text = body.trim();
  if (text === '' || rawTextHoldsSecret(text)) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (JSON.stringify(shown('', parsed)) !== JSON.stringify(parsed)) return undefined;
  } catch {
    return undefined;
  }
  return text.length <= TOLD_MAX
    ? text
    : `${text.slice(0, TOLD_MAX)} … (${String(text.length - TOLD_MAX)} more characters)`;
}
