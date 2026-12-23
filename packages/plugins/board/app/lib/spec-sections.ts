/**
 * A SPEC SPLIT INTO ITS SECTIONS, and what changed in each since an older text of it. Pure: no clock, no storage, no drawing.
 *
 * A section starts at a Markdown heading (`#` to `######`, outside a fenced block) and runs to the next one; what comes before the first
 * heading is the opening section with no name. Sections are matched by their heading's words (case and spacing ignored), so a section that
 * moved is not "changed", one whose body differs is, and one the older text did not have is "new". A heading only the older text had is
 * "removed". The daemon carries the text of the CURRENT version only, so the older text is whatever the reader last read (see
 * `item-work-read.ts`): this file never asks where it came from.
 */

export interface SpecSection {
  /** The heading's words (`''` for the opening section). */
  readonly heading: string;
  /** The section's text, heading line included, as written. */
  readonly text: string;
}

type SectionChange = 'same' | 'new' | 'changed';

interface ChangedSection extends SpecSection {
  readonly change: SectionChange;
}

export interface SpecDiff {
  readonly sections: readonly ChangedSection[];
  /** The headings the older text had and this one does not. */
  readonly removed: readonly string[];
}

const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(```|~~~)/;

/** The text cut at its headings. A text with no heading is one section with no name; an empty text has none. */
export const splitSections = (markdown: string): readonly SpecSection[] => {
  const sections: { heading: string; lines: string[] }[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading !== null) sections.push({ heading: heading[1] ?? '', lines: [line] });
    else if (sections.length === 0) sections.push({ heading: '', lines: [line] });
    else sections[sections.length - 1]?.lines.push(line);
  }
  return sections
    .map(section => ({ heading: section.heading, text: section.lines.join('\n').trim() }))
    .filter(section => section.text !== '');
};

/** A heading as a key: case and runs of spaces do not make a different section. */
const keyOf = (heading: string): string => heading.toLowerCase().replace(/\s+/g, ' ').trim();

/** Each section of `after`, marked against `before`; with no older text every section is plain (nothing to compare with). */
export const diffSections = (before: string | null, after: string): SpecDiff => {
  const now = splitSections(after);
  if (before === null) return { sections: now.map(section => ({ ...section, change: 'same' as const })), removed: [] };
  const old = new Map<string, SpecSection>();
  for (const section of splitSections(before)) old.set(keyOf(section.heading), section);
  const seen = new Set<string>();
  const sections = now.map((section): ChangedSection => {
    const key = keyOf(section.heading);
    seen.add(key);
    const was = old.get(key);
    return { ...section, change: was === undefined ? 'new' : was.text === section.text ? 'same' : 'changed' };
  });
  const removed = [...old].filter(([key]) => !seen.has(key)).map(([, section]) => section.heading || 'The opening');
  return { sections, removed };
};
