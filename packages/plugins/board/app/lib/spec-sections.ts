/**
 * A SPEC SPLIT INTO ITS SECTIONS, and what changed in each since an older text of it. Pure: no clock, no storage, no drawing.
 *
 * A section starts at a Markdown heading (`#` to `######`, outside a fenced block) and runs to the next one; what comes before the first
 * heading is the opening section with no name. The rules are the ones the daemon reads a spec with (`contract/work/spec.ts`): lines end in
 * `\n` or `\r\n` (the text is compared with the line ends made equal), and a fence closes only on its own sign at its own length or longer,
 * so a longer fence can show a shorter one and a heading shown inside a code block is never a heading.
 *
 * It is a MIRROR of `scanSections` (`contract/work/spec.ts`, which Board's app may not change and which is not exported); `spec-sections-parity.test.ts`
 * gives both the same texts so a drift shows. Comments are blanked the same way, so a heading inside `<!-- -->` is no heading here either.
 *
 * A section is matched by its PLACE: the headings above it plus its own words (case and spacing ignored) and how many times that same place
 * came before it, so two `### Files` under two parents are two sections and a section that moved is "new" and "removed", never "changed".
 * One whose body differs is "changed", one the older text did not have is "new", one only the older text had is "removed". The daemon carries
 * the text of the CURRENT version only, so the older text is whatever the reader last read (see `item-work-read.ts`).
 */

export interface SpecSection {
  /** The heading's words (`''` for the opening section). */
  readonly heading: string;
  /** The section's text, heading line included, as written (line ends made `\n`). */
  readonly text: string;
  /** The text under the heading line: what a change is measured on, so a heading written in another case is not a change. */
  readonly body: string;
  /** Where the section is: the headings above it, its own and its count, lower-cased. Two sections never share one. */
  readonly place: string;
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

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*$/;
/** The daemon's rule: closing hashes count only after a space, so `## Use C#` keeps its `#`. */
const CLOSING_HASHES = /[ \t]+#+$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

interface Fence {
  readonly char: string;
  readonly length: number;
}

/** A fence closes only on its own sign, at its own length or longer, with nothing after it but spaces. */
const closes = (line: string, fence: Fence): boolean => {
  const found = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return found?.[1] !== undefined && found[1].startsWith(fence.char) && found[1].length >= fence.length;
};

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';

/** The text of `line` outside comments; `inComment` says a comment opened on an earlier line is still open (it may never close). */
const stripComments = (line: string, inComment: boolean): { readonly text: string; readonly inComment: boolean } => {
  let text = '';
  let rest = line;
  let open = inComment;
  while (rest !== '') {
    if (open) {
      const close = rest.indexOf(COMMENT_CLOSE);
      if (close === -1) return { text, inComment: true };
      rest = rest.slice(close + COMMENT_CLOSE.length);
      open = false;
    } else {
      const start = rest.indexOf(COMMENT_OPEN);
      if (start === -1) return { text: text + rest, inComment: false };
      text += rest.slice(0, start);
      rest = rest.slice(start + COMMENT_OPEN.length);
      open = true;
    }
  }
  return { text, inComment: open };
};

const words = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

interface Open {
  readonly heading: string;
  readonly level: number;
  readonly lines: string[];
}

/** The text cut at its headings, before places are worked out. */
const scan = (markdown: string): readonly Open[] => {
  const opened: Open[] = [];
  let fence: Fence | null = null;
  let inComment = false;
  const put = (line: string): void => {
    if (opened.length === 0) opened.push({ heading: '', level: 0, lines: [] });
    opened[opened.length - 1]?.lines.push(line);
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (fence !== null) {
      if (closes(line, fence)) fence = null;
      put(line);
      continue;
    }
    const stripped = stripComments(line, inComment);
    inComment = stripped.inComment;
    const clean = stripped.text;
    const opener = FENCE_OPEN.exec(clean);
    // A backtick fence's info string may not hold a backtick; otherwise it is not a fence.
    if (opener?.[1] !== undefined && !(opener[1].startsWith('`') && (opener[2] ?? '').includes('`'))) {
      fence = { char: opener[1].slice(0, 1), length: opener[1].length };
      put(line);
      continue;
    }
    const heading = HEADING.exec(clean);
    if (heading?.[2] !== undefined)
      opened.push({
        heading: heading[2].replace(CLOSING_HASHES, '').trim(),
        level: heading[1]?.length ?? 1,
        lines: [line],
      });
    else put(line);
  }
  return opened;
};

const titles = (opened: readonly Open[]): number => opened.filter(section => section.level === 1).length;

/**
 * The sections with their places. A spec with exactly ONE `#` title keeps it out of every place (a new title must not make every section
 * new and removed), but its words still count as its body: a changed title is a change.
 */
const build = (opened: readonly Open[], titleOnly: boolean): readonly SpecSection[] => {
  const path: { readonly level: number; readonly words: string }[] = [];
  const counts = new Map<string, number>();
  const sections: SpecSection[] = [];
  for (const section of opened) {
    const text = section.lines.join('\n').trim();
    if (text === '') continue;
    while (path.length > 0 && (path[path.length - 1]?.level ?? 0) >= section.level) path.pop();
    const above = path.map(entry => entry.words).join(' / ');
    const isTitle = titleOnly && section.level === 1;
    const here = isTitle ? '(title)' : words(section.heading);
    const named = `${above} / ${here}`;
    const count = (counts.get(named) ?? 0) + 1;
    counts.set(named, count);
    if (section.level > 0 && !isTitle) path.push({ level: section.level, words: here });
    sections.push({
      heading: section.heading,
      text,
      body: (section.level === 0
        ? text
        : `${isTitle ? `${section.heading.trim()}\n` : ''}${section.lines.slice(1).join('\n')}`
      ).trim(),
      place: `${named} #${count}`,
    });
  }
  return sections;
};

/** The text cut at its headings. A text with no heading is one section with no name; an empty text has none. */
export const splitSections = (markdown: string): readonly SpecSection[] => {
  const opened = scan(markdown);
  return build(opened, titles(opened) === 1);
};

/** Each section of `after`, marked against `before`; with no older text every section is plain (nothing to compare with). */
export const diffSections = (before: string | null, after: string): SpecDiff => {
  const scanned = scan(after);
  if (before === null) {
    const plain = build(scanned, titles(scanned) === 1);
    return { sections: plain.map(section => ({ ...section, change: 'same' as const })), removed: [] };
  }
  const scannedBefore = scan(before);
  // "Exactly one title" is decided for BOTH texts together: a second title on one side only must not move the first one into the path.
  const titleOnly = titles(scanned) === 1 && titles(scannedBefore) === 1;
  const now = build(scanned, titleOnly);
  const old = new Map<string, SpecSection>();
  for (const section of build(scannedBefore, titleOnly)) old.set(section.place, section);
  const seen = new Set<string>();
  const sections = now.map((section): ChangedSection => {
    seen.add(section.place);
    const was = old.get(section.place);
    return { ...section, change: was === undefined ? 'new' : was.body === section.body ? 'same' : 'changed' };
  });
  const removed = [...old].filter(([place]) => !seen.has(place)).map(([, section]) => section.heading || 'the opening');
  return { sections, removed };
};
