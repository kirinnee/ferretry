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

/** The longest reason a card draws. */
const WHY_MAX = 600;

/** The ferret's own words: they stand in a part of the card that is drawn as written, so no link and no mark of theirs is one. */
export function whyText(why: string): string {
  const line = why.replaceAll(/[\p{C}\s]+/gu, ' ').trim();
  if (line === '') return '(it gave none)';
  if (rawTextHoldsSecret(line)) return '(not shown: it holds something that looks like a key or a password)';
  return line.length <= WHY_MAX ? line : `${line.slice(0, WHY_MAX)}…`;
}

/** The call, whole, as it stands on the card. */
export function callText(call: CallText): string {
  const query = [...call.query].flatMap(([key, values]) =>
    values.map(value => `${key}=${hiddenValue(key, value, 'words') || rawTextHoldsSecret(value) ? HIDDEN : value}`),
  );
  const body = bodyText(call.body);
  const path = query.length === 0 ? call.path : `${call.path}?${query.join('&')}`;
  return body === '' ? `${call.method} ${path}` : `${call.method} ${path}\n\n${body}`;
}

const VERBS: Readonly<Record<string, string>> = { GET: 'read', DELETE: 'delete', PUT: 'set', PATCH: 'change' };
/** Last words of an address that say by themselves what is done: "archive the project garden". */
const DOES: ReadonlySet<string> = new Set(
  (
    'archive unarchive stop start restart resume pause move merge rename install uninstall update close open approve apply revoke ' +
    'scan rescan delete purge clone copy import discard dismiss forget release retry rerun review comment enqueue resolve refresh ' +
    'search test check read keep narrow share clear fork handover kill interrupt send'
  ).split(' '),
);

/** Names a thing of an address by what a person calls it: the collection (`projects`) and what stands in the address. */
export type NameOf = (collection: string, id: string) => string | undefined;

const spaced = (text: string): string => text.replaceAll('-', ' ');
const single = (collection: string): string =>
  collection === 'pulls'
    ? 'pull request'
    : spaced(
        collection
          .replace(/ies$/u, 'y')
          .replace(/(?<=ch|sh|x)es$/u, '')
          .replace(/(?<!s)s$/u, ''),
      );
/** An id nobody reads: a ferret's, a UUID, a commit or a digest. */
const AN_ID = /\b[a-z0-9]{8}-[0-9a-f]{4,8}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/iu;
/** A name that may stand in a sentence: nothing that draws a link or a mark, nothing that looks like a value or an id. */
const plain = (text: string): string | undefined =>
  /^[\p{L}\p{N}][\p{L}\p{N} ._+@-]{0,39}$/u.test(text) && !AN_ID.test(text) && !hiddenValue('', text, 'words')
    ? text
    : undefined;

/** The names an address is about, in order: what {@link actOf} asks {@link NameOf} for. */
export function thingsOf(key: string, path: string): readonly { readonly collection: string; readonly id: string }[] {
  const template = key.slice(key.indexOf(' ') + 1).split('/');
  const parts = path.split('/');
  return template.flatMap((part, at) => {
    if (!part.startsWith(':')) return [];
    let id = parts[at] ?? '';
    try {
      id = decodeURIComponent(id);
    } catch {
      // It stays as it was sent.
    }
    if (part === ':pluginId') return [{ collection: 'plugins', id }];
    if (/^:ferret/u.test(part)) return [{ collection: 'ferrets', id }];
    if (/^:project/u.test(part)) return [{ collection: 'projects', id }];
    // A second one stands behind the first with no word of its own between (`pulls/:project/:number`).
    return [{ collection: template.slice(0, at).findLast(each => !each.startsWith(':')) ?? '', id }];
  });
}

/**
 * The act as the end of "wren asks …": `to archive the project garden`, `to stop :otis`, `for “daemon restart”`. From the door's own address
 * alone, with the thing it is about by its name where one is known.
 */
export function actOf(key: string, path: string, nameOf: NameOf = () => undefined): string {
  const method = key.slice(0, key.indexOf(' '));
  const template = key
    .slice(key.indexOf(' ') + 1)
    .split('/')
    .filter(part => part !== '' && part !== 'v1' && !part.startsWith('*'));
  const last = template.findLastIndex(part => part.startsWith(':'));
  const called = (thing: { readonly collection: string; readonly id: string }): string => {
    const named = nameOf(thing.collection, thing.id);
    const name = named ?? plain(thing.id);
    return named?.startsWith(':') === true
      ? named
      : `the ${single(thing.collection)}${name === undefined ? '' : ` ${name}`}`;
  };
  const things = thingsOf(key, path);
  const thing = things.at(-1);
  const whose = things.slice(0, -1).findLast(each => each.collection === 'ferrets' || each.collection === 'projects');
  const about =
    thing === undefined ? undefined : `${called(thing)}${whose === undefined ? '' : ` of ${called(whose)}`}`;
  const tail = template.slice(last + 1).map(spaced);
  const verb = VERBS[method];
  if (about !== undefined) {
    if (tail.length === 0) return `to ${verb ?? 'send to'} ${about}`;
    if (method === 'POST' && tail.length === 1 && DOES.has(tail[0] as string)) return `to ${String(tail[0])} ${about}`;
    return `for “${[...(verb === undefined ? [] : [verb]), ...tail].join(' ')}” on ${about}`;
  }
  return `for “${[...(verb === undefined ? [] : [verb]), ...tail].join(' ')}”`;
}

/** The longest answer a ferret is told; what is left out is said. */
export const TOLD_MAX = 6000;

/** What a program printed, as the ferret would have read it itself. */
function saidPlainly(answer: unknown): string | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { stdout, stderr, exitCode } = answer as Readonly<Record<string, unknown>>;
  if (typeof stdout !== 'string' || typeof stderr !== 'string') return undefined;
  const printed = [stdout.trim(), stderr.trim()].filter(part => part !== '').join('\n');
  const end = exitCode === 0 ? '' : `It ended with an error (exit ${String(exitCode)}). `;
  return `${end}${printed === '' ? 'It printed nothing.' : printed}`;
}

/**
 * What of a door's answer a ferret is told, or `undefined` when the door answered with nothing. A value that looks like a credential reads
 * hidden, as on the card, and the rest is told; an answer that can not be told at all says so, so a ferret never waits for words that do not come.
 */
export function answerTold(body: string): string | undefined {
  const whole = body.trim();
  if (whole === '') return undefined;
  let text: string;
  try {
    const parsed = shown('', JSON.parse(whole));
    text = saidPlainly(parsed) ?? JSON.stringify(parsed);
  } catch {
    return '(not repeated here: it is no plain text)';
  }
  if (rawTextHoldsSecret(text)) return '(not repeated here: something in it looks like a key or a password)';
  return text.length <= TOLD_MAX
    ? text
    : `${text.slice(0, TOLD_MAX)} … (${String(text.length - TOLD_MAX)} more characters)`;
}
