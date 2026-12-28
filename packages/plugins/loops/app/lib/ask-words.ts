/**
 * THE WORDS OF LOOPS' TWO OWNER CARDS (`ask:loops`): plain values in, plain strings out, so the cards only draw them.
 * What a command shows as (hidden characters made visible), how often and how long in words, what wakes a watch, and the
 * daemon's refusal as one sentence.
 */
import type { WatchRule, WatchRow } from '../../contract/index.ts';
import { WATCH_ITEM_HEAD } from '../../contract/ask-keys.ts';
import { hasUnseenCharacters, MAX_WATCH_MESSAGES } from '../../contract/watch-wire.ts';

/** A stretch of text, and whether it is a visible escape written for a character the owner could not otherwise see. */
export interface TextPart {
  readonly text: string;
  readonly escaped: boolean;
}

const UNSEEN_EACH = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** `\u202e` for a character in the first plane, `\u{1f600}` beyond it: the spelling a person can look up. */
const escapeOf = (char: string): string => {
  const code = char.codePointAt(0) ?? 0;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
};

/**
 * The text as the owner must read it: every control, bidirectional, zero-width or separator character (a tab apart, which is
 * visible) is replaced by its escape, and the pieces are returned so the escapes can be marked. The text is never cut.
 */
export const visibleParts = (text: string): readonly TextPart[] => {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(UNSEEN_EACH)) {
    const at = match.index ?? 0;
    if (match[0] === '\t') continue;
    if (at > from) parts.push({ text: text.slice(from, at), escaped: false });
    parts.push({ text: escapeOf(match[0]), escaped: true });
    from = at + match[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), escaped: false });
  return parts;
};

/** Whether the text holds anything {@link visibleParts} had to make visible (the card says so). */
export const holdsHiddenCharacters = (text: string): boolean => hasUnseenCharacters(text);

/** "every 30 seconds", "every 5 minutes", "every 2 hours", "every day": the whole unit the number divides into. */
export const everyWords = (seconds: number): string => {
  const unit = (size: number, name: string): string | undefined =>
    seconds % size === 0 ? (seconds / size === 1 ? `every ${name}` : `every ${seconds / size} ${name}s`) : undefined;
  return (
    unit(86_400, 'day') ?? unit(3_600, 'hour') ?? unit(60, 'minute') ?? unit(1, 'second') ?? `every ${seconds} seconds`
  );
};

/** "up to 30 seconds": the most one check may run before it is stopped. */
export const limitWords = (seconds: number): string =>
  seconds % 60 === 0 ? `up to ${seconds / 60} ${seconds === 60 ? 'minute' : 'minutes'}` : `up to ${seconds} seconds`;

const quoted = (text: string): string =>
  `“${visibleParts(text)
    .map(part => part.text)
    .join('')}”`;

/** One rule in the words a person reads: what makes the watch wake the lead. */
const ruleWords = (rule: WatchRule): string => {
  switch (rule.kind) {
    case 'exit-nonzero':
      return 'the command exits with an error';
    case 'threshold':
      return `the number is ${rule.op} ${rule.limit}`;
    case 'contains':
      return `the answer holds ${quoted(rule.text)}${rule.ignoreCase ? ' (any case)' : ''}`;
    case 'not-contains':
      return `the answer no longer holds ${quoted(rule.text)}${rule.ignoreCase ? ' (any case)' : ''}`;
    case 'changed':
      return 'the answer changes';
  }
};

/** Everything that wakes the watch, one line each: its rules, then the filters that settle a doubt. */
export const wakeLines = (spec: WatchRow['spec']): readonly string[] => [
  ...spec.rules.map(ruleWords),
  ...(spec.decisionApi ? ['the decision API says so, when the rules leave a doubt'] : []),
  ...(spec.modelFilter ? ['the cheap model says so, when the rules and the API leave a doubt'] : []),
];

/** What kind of thing is checked, as a label for the target. */
export const TARGET_LABEL = {
  command: 'Command',
  http: 'Address',
  file: 'File',
  github: 'GitHub',
} as const;

/** How to know what to say: the one line over the buttons. An address may act when it is asked, so the line promises nothing of it. */
export const LOOK_FIRST = {
  command: 'Look at the command: it should only look, and change nothing.',
  http: 'It only asks this address.',
  file: 'It only reads this file.',
  github: 'It only reads this on GitHub.',
} as const;

/** The watch by its task's title, out of the title of its item; plain words where the item has none. */
export const watchNameOf = (subject: string | undefined): string =>
  subject?.startsWith(WATCH_ITEM_HEAD) === true ? `the watch “${subject.slice(WATCH_ITEM_HEAD.length)}”` : 'this watch';

/** How many messages it may send, and when they are used up that silence does not mean all is quiet. Nothing where the daemon has no limit. */
export const messageWords = (row: Pick<WatchRow, 'messagesToday'>): string | undefined =>
  row.messagesToday === undefined
    ? undefined
    : row.messagesToday >= MAX_WATCH_MESSAGES
      ? `${row.messagesToday} of ${MAX_WATCH_MESSAGES} messages today: what it finds next waits in the Log.`
      : `At most ${MAX_WATCH_MESSAGES} a day.`;

/** The folder a watch runs in. The daemon adds it to the row; a row without it says so rather than leaving a gap. */
export const folderOf = (row: WatchRow): string | undefined => {
  const folder = (row as { readonly folder?: unknown }).folder;
  return typeof folder === 'string' && folder !== '' ? folder : undefined;
};

/** The HTTP status a failed call carried, if any. */
const statusOf = (failure: unknown): number | undefined => {
  const status = (failure as { readonly status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

/** True when the daemon ANSWERED with a refusal (4xx): the write is known not to have happened. No answer or a 5xx is not known. */
export const knownNotSent = (failure: unknown): boolean => {
  const status = statusOf(failure);
  return status !== undefined && status >= 400 && status < 500;
};

/**
 * A refusal or failure as ONE sentence for the card: the daemon's own words when it gave any, with who said no, never an
 * empty line and never a stack. A 403 is a refusal of this device, a 409 "already settled or changed", other statuses plain.
 */
export const refusalWords = (failure: unknown): string => {
  const said = failure instanceof Error && failure.message.trim() !== '' ? failure.message.trim() : undefined;
  const status = statusOf(failure);
  if (status === 403) return `The daemon refused this: ${said ?? 'this device may not do that.'}`;
  if (status === 409) return `Not done, it changed or was already settled: ${said ?? 'the daemon refused it.'}`;
  return said === undefined ? 'The daemon did not answer.' : `It did not go through: ${said}`;
};
