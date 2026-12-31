import type { PlacePlanLine } from '@ferretry/core-asks/contract';

/**
 * WHAT OTHER PLUGINS ADD TO A PLAN (`planLines` of the general places), as a section of the plan's own TEXT, written in the moment the version
 * is stored. So it needs no field of its own, and every reader has it: the owner reads it in the plan, the yes covers it, a reviewer reads it.
 * It never changes afterwards: a plugin that is switched off or says something else later is heard at the next version.
 *
 * The section belongs to the plugins. For each new version it is taken out of the text and written anew from what they say then: with nothing to say
 * it is gone, so no plan asks the owner about something that no longer holds.
 */
export const ADDED_SECTION = 'Where it stands';
/** What the section was called before: a stored plan has it, and a rewrite takes it out and writes the new one, never both. */
const OLD_ADDED_SECTION = 'Also in this plan';
/** The plan's own section the lines stand right behind: what the plan is for, so the first thing read after it is where it stands. */
const GOAL_SECTION = 'Goal';

const NEW = ' (new)';
/** A line under the heading that the section is made of: a row, or nothing. */
const OWN_LINE = /^(?:- .*)?$/u;

/**
 * Which lines of a text are a fence or stand inside a fenced block: a "## " line there is code, never a heading. A fence is three or more
 * backticks or tildes; it closes only by one of the same kind, at least as long, with nothing after it.
 */
const fenced = (lines: readonly string[]): boolean[] => {
  let open: { readonly kind: string; readonly size: number } | undefined;
  return lines.map(line => {
    const run = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (run === undefined) return open !== undefined;
    if (open === undefined) open = { kind: run.charAt(0), size: run.length };
    else if (run.charAt(0) === open.kind && run.length >= open.size && line.trim() === run) open = undefined;
    return true;
  });
};

/**
 * Where the section's heading stands, by either of its names and however the line ends; -1 when there is none. The heading is the plugins' only
 * when the first line under it that is not blank is a row: "## Where it stands" is also a heading a ferret may write itself, and its prose stays
 * as it was written, with its heading.
 */
const headingAt = (lines: readonly string[]): number => {
  const code = fenced(lines);
  return lines.findIndex(
    (line, at) =>
      !code[at] &&
      [ADDED_SECTION, OLD_ADDED_SECTION].some(name => line.trimEnd() === `## ${name}`) &&
      (lines.slice(at + 1).find(next => next.trim() !== '') ?? '').startsWith('- '),
  );
};
const isOwnLine = (line: string | undefined): boolean => OWN_LINE.test((line ?? '').trimEnd());

/** The text without the section: its heading and the rows right under it. Every other line stays as it was written. */
const withoutAdded = (markdown: string): string => {
  const lines = markdown.split('\n');
  const from = headingAt(lines);
  if (from < 0) return markdown;
  let to = from + 1;
  while (to < lines.length && isOwnLine(lines[to])) to += 1;
  // A plan that has both names (an old section the plugin wrote and a new one) loses both.
  return withoutAdded(`${[...lines.slice(0, from), ...lines.slice(to)].join('\n').trimEnd()}\n`);
};

/**
 * The plan with these lines right behind its `## Goal` section (at its end when it has none) and no older ones; a plan that never had any, and
 * gets none, stays the same to the letter.
 */
export function withAdded(markdown: string, lines: readonly PlacePlanLine[]): string {
  const bare = withoutAdded(markdown);
  if (lines.length === 0) return bare;
  const section = [
    `## ${ADDED_SECTION}`,
    '',
    ...lines.map(line => `- ${line.text}${line.decision === true ? NEW : ''}`),
    '',
  ];
  const all = bare.split('\n');
  const code = fenced(all);
  const goal = all.findIndex((line, at) => !code[at] && line.trimEnd() === `## ${GOAL_SECTION}`);
  const next = goal < 0 ? -1 : all.findIndex((line, at) => at > goal && !code[at] && /^## /u.test(line));
  if (next < 0) return [bare.trimEnd(), '', ...section].join('\n');
  return [all.slice(0, next).join('\n').trimEnd(), '', ...section, all.slice(next).join('\n')].join('\n');
}

/** The section's rows, in their words, each with whether it is a decision the owner has not made. */
export const addedIn = (markdown: string): readonly PlacePlanLine[] => {
  const lines = markdown.split('\n');
  const from = headingAt(lines);
  if (from < 0) return [];
  const rows: PlacePlanLine[] = [];
  for (const line of lines.slice(from + 1)) {
    if (!isOwnLine(line)) break;
    const text = line.slice(2).trim();
    if (text === '') continue;
    rows.push(text.endsWith(NEW) ? { text: text.slice(0, -NEW.length), decision: true } : { text });
  }
  return rows;
};

/** What the write of a plan says to rows under the heading that no plugin wrote: they would be gone without a word. */
export const ADDED_SECTION_SENTENCE = `\`## ${ADDED_SECTION}\` is written by plugins only: move your own lines to another section, such as \`## Decisions\`, and take an old line of a plugin out, it is written anew`;

/** Whether `markdown` has rows in the section that did not stand in the version before (`before`): a ferret wrote them itself. */
export const hasOwnRows = (markdown: string, before: string): boolean => {
  const known = new Set(addedIn(before).map(line => line.text));
  return addedIn(markdown).some(line => !known.has(line.text));
};
