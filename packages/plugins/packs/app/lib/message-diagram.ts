/**
 * THE MESSAGE DIAGRAM'S FACTS (`GET /v1/ferrets/:ferretId/pack/messages`), as pure functions: who is shown, which messages, the
 * lifelines' order and colours, each arrow's place, and the words for it. Nothing here reads a clock, a daemon or the DOM, so
 * the diagram, the phone list and the notes under them cannot disagree.
 *
 * LIFELINES: the lead first, then the helpers in the order the daemon listed them (start order, as the tree is), then the
 * owner ("You") and Ferretry's own notices. Only a ferret that has a message in view, or that the filter names, gets a line.
 * Colours cycle through {@link LIFELINE_COLOURS} so two NEIGHBOURING lifelines never share one.
 */
import type { PackMessage, PackMessageOutcome, PackMessages, PackSender } from '../../contract/index.ts';

/** The design system's series colours, in the order they are handed out. */
const LIFELINE_COLOURS: readonly string[] = [
  'var(--viz-1)',
  'var(--viz-2)',
  'var(--viz-3)',
  'var(--viz-4)',
  'var(--viz-5)',
  'var(--viz-6)',
];

/** Lifeline ids for the two senders that are not ferrets. */
const OWNER_LINE = '@owner';
const FERRETRY_LINE = '@ferretry';

export interface Lifeline {
  readonly id: string;
  /** What a person reads at the top of the line. */
  readonly name: string;
  readonly colour: string;
  /** Position left to right, from 0. */
  readonly index: number;
}

/** Which messages are in view: one ferret's (`first`), or only those between two (`first` and `second`). */
export interface DiagramFilter {
  readonly first?: string | undefined;
  readonly second?: string | undefined;
}

/** The lifeline a sender sits on. */
const lineOfSender = (sender: PackSender): string =>
  sender.kind === 'ferret' ? sender.id : sender.kind === 'owner' ? OWNER_LINE : FERRETRY_LINE;

/** The words a person reads for a sender; Ferretry's notices name the part that wrote them when the daemon said so. */
const senderName = (sender: PackSender): string =>
  sender.kind === 'ferret' ? sender.name : sender.kind === 'owner' ? 'You' : (sender.feature ?? 'Ferretry');

/** Messages kept by the filter: one ferret on either end; two ferrets, only between them (either direction). */
export function filterMessages(messages: readonly PackMessage[], filter: DiagramFilter): readonly PackMessage[] {
  const { first, second } = filter;
  if (first === undefined || first === '') return messages;
  return messages.filter(message => {
    const from = lineOfSender(message.from);
    const to = message.to.id;
    if (second === undefined || second === '') return from === first || to === first;
    return (from === first && to === second) || (from === second && to === first);
  });
}

/** The lifelines for the messages in view (and the ferrets the filter names), in drawing order, each with its colour. */
export function lifelinesOf(
  read: PackMessages,
  shown: readonly PackMessage[],
  filter: DiagramFilter,
): readonly Lifeline[] {
  const wanted = new Set<string>();
  for (const message of shown) {
    wanted.add(lineOfSender(message.from));
    wanted.add(message.to.id);
  }
  if (filter.first !== undefined && filter.first !== '') wanted.add(filter.first);
  if (filter.second !== undefined && filter.second !== '') wanted.add(filter.second);
  const named: { id: string; name: string }[] = read.members.filter(member => wanted.has(member.id));
  // The owner and Ferretry come last so the lead stays first.
  if (wanted.has(OWNER_LINE)) named.push({ id: OWNER_LINE, name: 'You' });
  if (wanted.has(FERRETRY_LINE)) named.push({ id: FERRETRY_LINE, name: 'Ferretry' });
  return named.map((line, index) => ({
    ...line,
    index,
    colour: LIFELINE_COLOURS[index % LIFELINE_COLOURS.length] ?? 'var(--accent)',
  }));
}

/** Oldest first: a time axis runs downwards, so the first message is at the top. */
export const inTimeOrder = (messages: readonly PackMessage[]): readonly PackMessage[] =>
  [...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));

/** The sizes one zoom step draws at, in pixels. */
export interface DiagramScale {
  readonly column: number;
  readonly row: number;
}
export const ZOOM_STEPS: readonly DiagramScale[] = [
  { column: 100, row: 40 },
  { column: 140, row: 44 },
  { column: 190, row: 56 },
];
export const DEFAULT_ZOOM = 1;
export const DEFAULT_SCALE: DiagramScale = { column: 140, row: 44 };
/** Room above the lifelines for their names. */
export const HEADER_HEIGHT = 44;

export interface Arrow {
  readonly message: PackMessage;
  readonly from: Lifeline;
  readonly to: Lifeline;
  readonly y: number;
  readonly x1: number;
  readonly x2: number;
  /** Where its words sit: the middle of a GAP between two lifelines, never on one. */
  readonly labelX: number;
  readonly dashed: boolean;
}

/** Each arrow's place: x from its two lifelines' centres, y from its position in time. */
export function arrowsOf(
  ordered: readonly PackMessage[],
  lines: readonly Lifeline[],
  scale: DiagramScale,
): readonly Arrow[] {
  const byId = new Map(lines.map(line => [line.id, line] as const));
  const centre = (line: Lifeline): number => line.index * scale.column + scale.column / 2;
  return ordered.flatMap((message, row) => {
    const from = byId.get(lineOfSender(message.from));
    const to = byId.get(message.to.id);
    if (from === undefined || to === undefined) return [];
    return [
      {
        message,
        from,
        to,
        y: HEADER_HEIGHT + row * scale.row + scale.row / 2,
        x1: centre(from),
        x2: centre(to),
        labelX:
          Math.min(centre(from), centre(to)) +
          (Math.floor((Math.abs(from.index - to.index) - 1) / 2) + 0.5) * scale.column,
        dashed: message.outcome === 'not-delivered' || message.outcome === 'unsure',
      },
    ];
  });
}

/** The size of the whole drawing. */
export const sizeOf = (lines: number, rows: number, scale: DiagramScale): { width: number; height: number } => ({
  width: Math.max(1, lines) * scale.column,
  height: HEADER_HEIGHT + rows * scale.row + 8,
});

const OUTCOME_WORDS: Readonly<Record<PackMessageOutcome, string>> = {
  delivered: 'delivered',
  waiting: 'waiting to be typed',
  unsure: 'may have landed',
  'not-delivered': 'not delivered',
};
export const outcomeWord = (outcome: PackMessageOutcome): string => OUTCOME_WORDS[outcome];

/** The few words that fit in one gap of the diagram, under the arrow; a delivered message needs none. */
const SHORT_WORDS: Readonly<Record<PackMessageOutcome, string>> = {
  delivered: '',
  waiting: 'waiting',
  unsure: 'may have landed',
  'not-delivered': 'not delivered',
};
export const shortOutcomeWord = (outcome: PackMessageOutcome): string => SHORT_WORDS[outcome];

/** `10:42` for today, `Dec 21, 10:42` for another day, in the reader's own zone (or `timeZone`, for a test). */
export function clockWords(at: string, nowMs: number, timeZone?: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '—';
  const zone = timeZone === undefined ? {} : { timeZone };
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
    ...zone,
  }).format(ms);
  const day = (value: number): string =>
    new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'numeric', day: 'numeric', ...zone }).format(value);
  if (day(ms) === day(nowMs)) return time;
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...zone }).format(ms);
  return `${date}, ${time}`;
}

/** The phone's line for one message: "lead → tobi, 10:42". */
export const lineWords = (message: PackMessage, nowMs: number, timeZone?: string): string =>
  `${senderName(message.from)} → ${message.to.name}, ${clockWords(message.at, nowMs, timeZone)}`;

/** "Showing the newest 200 of 612 messages", or `undefined` when nothing was left out. */
export const capWords = (shown: number, total: number): string | undefined =>
  shown >= total ? undefined : `Showing the newest ${shown} of ${total} messages`;

/** What the diagram cannot show, said in full sentences: only what is true of THIS read. */
export function limitNotes(read: PackMessages): readonly string[] {
  const notes: string[] = [];
  if (read.unreadable > 0)
    notes.push(
      `${read.unreadable === 1 ? '1 ferret’s' : `${read.unreadable} ferrets’`} messages could not be read, so what was sent to ${read.unreadable === 1 ? 'it is' : 'them is'} missing.`,
    );
  if (read.notRead > 0)
    notes.push(
      `${read.notRead} more ${read.notRead === 1 ? 'ferret is' : 'ferrets are'} in this pack than one read opens (the ones that ended longest ago are left out): what was sent to ${read.notRead === 1 ? 'it is' : 'them is'} missing.`,
    );
  if (read.fromOutsideTotal > 0)
    notes.push(
      `${read.fromOutsideTotal} ${read.fromOutsideTotal === 1 ? 'message was' : 'messages were'} sent to this pack by a ferret this machine does not list as part of it (from outside, or archived) and ${read.fromOutsideTotal === 1 ? 'is' : 'are'} not drawn.`,
    );
  notes.push(
    'Messages from a pack member to someone outside the pack, and messages to an archived helper, are not drawn. A message the daemon refused before it was accepted leaves no record, so it is not drawn either.',
  );
  return notes;
}
