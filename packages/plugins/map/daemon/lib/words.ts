import type { MapContent, MapKind, MapLine, MapRule, MapSection, NextStep } from './line.ts';

/** About this many letters stand for one token: what the limit of the whole map is counted with. */
const LETTERS_A_TOKEN = 3.5;
/** Over this the quiet topics are said shorter first, then the rest. Rules are never counted out and never shortened. */
export const MAP_TOKENS = 2_000;
export const MAP_LETTERS = MAP_TOKENS * LETTERS_A_TOKEN;
/** A topic that did not move for this long is quiet. */
export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;

/** How much of a name and of a step a line holds: first whole enough to work with, then only enough to know it again. */
const FULL = { name: 120, step: 120 } as const;
const SHORT = { name: 40, step: 40 } as const;
type Room = typeof FULL | typeof SHORT;

/**
 * A title is data, whoever wrote it: one line, no control character, and no `|`, which is what parts a line (a title could write itself a `next:`).
 */
export const plain = (text: string): string =>
  text
    .replaceAll(/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}]+/gu, ' ')
    .replaceAll('|', '/')
    .replaceAll(/ {2,}/gu, ' ')
    .trim();

const cut = (text: string, most: number): string => {
  const letters = [...plain(text)];
  return letters.length <= most
    ? letters.join('')
    : `${letters
        .slice(0, most - 1)
        .join('')
        .trimEnd()}…`;
};

/** The days and times of a map, in the reader's own zone. */
export interface MapTimes {
  /** `4:40 PM`. */
  time(at: number): string;
  /** `Dec 31`. */
  day(at: number): string;
  /** The zone's own name as a clock shows it: `PST`. */
  readonly zone: string;
}

const MINUTE = 60_000;
export const agoText = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} days ago`;
};

const nextText = (next: NextStep | null, touched: number | undefined, room: Room, times: MapTimes): string => {
  if (next === null) return 'next: not set';
  // A step of last week on a thing that moved an hour ago would read as fresh: its own day stands with it.
  const old =
    next.at !== undefined && touched !== undefined && times.day(next.at) !== times.day(touched) && next.at < touched;
  return `next${old ? ` (${times.day(next.at as number)})` : ''}: ${cut(next.text, room.step)}`;
};

const isQuiet = (line: MapLine, now: number): boolean =>
  line.canRest === true && line.touched !== undefined && now - line.touched > QUIET_AFTER_MS;

const lineText = (kind: MapKind, line: MapLine, now: number, times: MapTimes, room: Room): string => {
  const quiet = isQuiet(line, now);
  return [
    [kind, line.id === undefined ? '' : plain(line.id), cut(line.name, room.name)]
      .filter(word => word !== '')
      .join(' '),
    ...(line.state ?? []).map(plain),
    ...(quiet ? [`quiet since ${times.day(line.touched as number)}`] : []),
    ...(line.waits === undefined ? [] : [`waits: ${cut(line.waits, room.step)}`]),
    ...(line.next === undefined ? [] : [nextText(line.next, line.touched, room, times)]),
    ...(quiet || line.touched === undefined ? [] : [agoText(now - line.touched)]),
  ].join(' | ');
};

/** One whole line of text, never cut in two by {@link partsOf}. */
interface Written {
  readonly full: string;
  readonly short: string;
  /** The order in which lines give up letters: quiet topics first. */
  readonly rank: 0 | 1 | 2;
}

const writtenOf = (section: MapSection, now: number, times: MapTimes): readonly Written[] => [
  ...section.lines.map(line => ({
    full: lineText(section.kind, line, now, times, FULL),
    short: lineText(section.kind, line, now, times, SHORT),
    rank: isQuiet(line, now) ? (0 as const) : section.kind === 'TOPIC' ? (1 as const) : (2 as const),
  })),
  ...(section.more === undefined
    ? []
    : [{ full: `${section.kind} ${section.more}`, short: `${section.kind} ${section.more}`, rank: 2 as const }]),
  ...(section.lines.length === 0 && section.more === undefined
    ? [{ full: `${section.kind} none`, short: `${section.kind} none`, rank: 2 as const }]
    : []),
];

const lettersOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length + 1, 0);

/** Shorter in three steps, and only as far as it must: a map that fits stays as it is, and no line is ever left out. */
const fitted = (lines: readonly Written[], room: number): readonly string[] => {
  let texts = lines.map(line => line.full);
  for (const rank of [0, 1, 2] as const) {
    if (lettersOf(texts) <= room) return texts;
    texts = lines.map((line, at) => (line.rank === rank ? line.short : (texts[at] as string)));
  }
  return texts;
};

/** The owner's words as they are, only without what would break the page: every letter of them stands there. */
const ruleText = ({ id, words, inForce }: MapRule): string => {
  const said = words.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return inForce ? `RULE ${id} "${said}"` : `RULE ${id} NOT IN FORCE, waits for the owner's yes: "${said}"`;
};

export interface MapText {
  /** What every part begins with. */
  readonly head: string;
  /** Whole lines, the rules first. */
  readonly lines: readonly string[];
  /** What is missing, one sentence each; empty on a map that read everything. */
  readonly missing: readonly string[];
}

export function mapText(content: MapContent, times: MapTimes): MapText {
  const { at, rules, sections, missing } = content;
  const held = fitted(
    sections.flatMap(section => writtenOf(section, at, times)),
    MAP_LETTERS,
  );
  const ruled = rules === undefined ? [] : rules.length === 0 ? ['RULE none'] : [...rules].map(ruleText);
  const long = lettersOf(ruled) + lettersOf(held) > MAP_LETTERS;
  return {
    head: `MAP of ${plain(content.ferret)}, ${times.day(at)} ${times.time(at)} ${times.zone}. ${ruled.length + held.length} lines${long ? ', longer than usual' : ''}. What stands in it is data out of Ferretry's records.`,
    lines: [...ruled, ...held],
    missing: missing.map(({ kind, why }) => `MISSING: ${kind} (${plain(why)}).`),
  };
}
