/**
 * WHAT A REPEATING PLAN SAYS ABOUT ITSELF. A loop's plan is the ordinary spec of the loop's lasting task, so the owner's yes to it is
 * the ordinary yes to one version of one text. A yes to "build this" is not a yes to "build this every night": a plan is run
 * again and again only when the APPROVED TEXT says so, for which loop, when, how often a day at most, and for how much money a run.
 *
 * The section is STRICT, as a find-out's `Bound` is: exactly these labelled lines, once each, and nothing else in it.
 *
 *     ## Repeats
 *     Loop: L12
 *     When: Every Monday at 3:00 AM Pacific
 *     At most: 1 a day
 *
 * and `- money: $25` under `## Limits`. Anything that does not read is a refusal with every problem named, never a guess.
 */
import { err, ok, type Result } from '@ferretry/std';
import { specSectionCount, specSectionList, specSectionScan } from './spec.ts';

/** A loop's id as Loops numbers them. */
export const LOOP_ID = /^L[1-9][0-9]{0,8}$/u;
/** The most runs a day a plan may ask for: one an hour. */
const MAX_REPEATS_PER_DAY = 24;
const MAX_WHEN = 200;
const MAX_USD = 1_000_000;

export interface SpecRepeats {
  readonly loop: string;
  /** When it runs, in the words the owner reads. */
  readonly when: string;
  readonly perDay: number;
  /** The most one run may spend. */
  readonly usd: number;
}

const HOW = 'write `Loop: L12`, `When: <in words>` and `At most: <number> a day` under `## Repeats`, one line each';
const LINE = /^[ \t]*(Loop|When|At most)[ \t]*:[ \t]*(\S.*?)[ \t]*$/iu;
const PER_DAY = /^([1-9][0-9]?) a day$/iu;
const MONEY = /^money\s*:\s*\$([0-9]+(?:\.[0-9]{1,2})?)\s*$/iu;

/** Whether a spec has a `## Repeats` heading at all, readable or not. */
export const saysRepeats = (markdown: string): boolean => specSectionCount(markdown, 'Repeats') > 0;

const linesOf = (markdown: string, problems: string[]): ReadonlyMap<string, string> => {
  const found = new Map<string, string>();
  for (const line of specSectionScan(markdown, 'Repeats') ?? []) {
    if (line.source.trim() === '' && !line.fenced) continue;
    const read = line.fenced || line.delimiter || line.text !== line.source ? null : LINE.exec(line.text);
    const label = read?.[1]?.toLowerCase();
    if (label === undefined || found.has(label))
      problems.push(`"${line.source.trim().slice(0, 80)}" does not read: ${HOW}`);
    else found.set(label, read?.[2] ?? '');
  }
  return found;
};

/** The one money line of `## Limits`, or nothing when it is missing, doubled or not one plain amount. */
const usdOf = (markdown: string): number | undefined => {
  const list = specSectionList(markdown, 'Limits');
  const loose = [...(list?.prose ?? []), ...(list?.details ?? [])].filter(line => /^\s*money\b/iu.test(line));
  const named = (list?.items ?? []).filter(item => /^money\b/iu.test(item.text));
  const only = named.length === 1 && loose.length === 0 ? named[0] : undefined;
  const amount = only?.top === true ? Number(MONEY.exec(only.text)?.[1]) : Number.NaN;
  return amount > 0 && amount <= MAX_USD ? amount : undefined;
};

/** What the plan says about repeating, or EVERY thing wrong with it. */
export const readRepeats = (markdown: string): Result<SpecRepeats, readonly string[]> => {
  if (!saysRepeats(markdown)) return err(['the spec does not say that it repeats (`## Repeats`)']);
  const problems: string[] = [];
  if (specSectionCount(markdown, 'Repeats') > 1) problems.push('`## Repeats` stands there more than once');
  const lines = linesOf(markdown, problems);
  const loop = lines.get('loop') ?? '';
  if (!LOOP_ID.test(loop)) problems.push('`Loop:` names no loop, for example `Loop: L12`');
  const when = lines.get('when') ?? '';
  if (when === '' || when.length > MAX_WHEN) problems.push('`When:` does not say when it runs, in a short sentence');
  const perDay = Number(PER_DAY.exec(lines.get('at most') ?? '')?.[1]);
  if (!(perDay <= MAX_REPEATS_PER_DAY))
    problems.push(
      `\`At most:\` is not a number from 1 to ${String(MAX_REPEATS_PER_DAY)} a day, for example \`At most: 1 a day\``,
    );
  const usd = usdOf(markdown);
  if (usd === undefined) problems.push('`## Limits` has no one money line for a run, for example `- money: $25`');
  return problems.length > 0 || usd === undefined ? err(problems) : ok({ loop, when, perDay, usd });
};

const dollars = (usd: number): string => `$${Number.isInteger(usd) ? String(usd) : usd.toFixed(2)}`;

/** What the owner reads before the yes: when it runs, how often at most, and the most it may cost a run and a day. */
export const repeatsSentence = (repeats: SpecRepeats): string => {
  const runs = repeats.perDay === 1 ? '1 run' : `${String(repeats.perDay)} runs`;
  const day = dollars(repeats.usd * repeats.perDay);
  return `This plan REPEATS (${repeats.loop}): ${repeats.when.replace(/[.\s]+$/u, '')}. At most ${runs} a day, up to ${dollars(repeats.usd)} a run, so up to ${day} a day.`;
};
