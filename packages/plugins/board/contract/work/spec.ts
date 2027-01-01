/**
 * SPEC TEMPLATES AND THEIR VALIDATOR (`work-model.md` "Spec").
 *
 * A spec is Markdown with a FIXED set of `## Section` headings per task kind. It holds no research: it links the
 * Discovery report. How many sections must be filled grows with the {@link SpecDepth} triage derived, so a tiny make
 * task needs only `Goal` and `Done when` while a risky one needs the whole template.
 *
 * One table below owns the sections of every kind, so the template a ferret is handed and the validator that refuses an
 * unfinished spec can never disagree about a heading.
 *
 * WHY parse headings only: the validator's job is "is the section there and is it said", not "is it good". It reads
 * `## Section` lines (outside code fences and comments), so it needs no Markdown library and cannot be fooled by
 * the template's own placeholder comments.
 */
import { ACT_STEPS_HINT } from './act-form.ts';
import { BOUND_HINT } from './bound-form.ts';
import { headingLine } from './heading-line.ts';
import type { WorkKind } from './kinds.ts';
import { depthAtLeast, type SpecDepth } from './triage.ts';
import { FITS_HINT, FITS_SECTION } from './fits-words.ts';

interface SectionDef {
  readonly name: string;
  /** The depth at which the section becomes required. */
  readonly from: SpecDepth;
  /** What goes in it, in words a weaker model can follow. Written into the template as a comment. */
  readonly hint: string;
  /** Required only when the caller says it applies (e.g. `Performance` when triage ranked parameters). */
  readonly conditional?: 'performance' | 'fits';
}

/**
 * What the rounds read of a make spec (`round-spec.ts`): one goal per line with its id, one check per line naming the goals it proves.
 * Shown in the template, so a writer sees the form the rounds need before the owner is asked for a yes to a plan they would refuse.
 */
const DONE_WHEN_HINT =
  'Goals, one line each, every line starting with its id and nothing else in the section, like: - G1: what is true when it is done; - G2: what else is true';
/** The one thing only the lead can know about a check before the owner says yes: the program cannot start a command or ask CI. */
export const COMMAND_STARTS_LINE =
  'Type each command once before you write it: it must start (red is fine). A check: name: copy it from a finished CI run.';

const BUILT_CHECK_HINT =
  'The checks, one line each: `- run: <command>` or `- check: <CI check name>`, ending (proves G1) with the goals it proves; every goal is proved by some check, like: - run: bun test packages/x (proves G1); - check: lint (proves G2). ' +
  COMMAND_STARTS_LINE;

const SECTIONS: Readonly<Record<WorkKind, readonly SectionDef[]>> = {
  'find-out': [
    { name: 'Question', from: 'minimal', hint: 'The one question this task answers, in a sentence.' },
    { name: 'Why it matters', from: 'standard', hint: 'Which decision the answer feeds.' },
    { name: 'Method', from: 'standard', hint: 'The inquiry kind and its steps.' },
    {
      name: 'Bound',
      // Minimal too: without a Bound in the strict `Time:` form a find-out is never "inside its bound", so it could not run without a yes.
      from: 'minimal',
      hint: BOUND_HINT,
    },
    {
      name: 'Answer looks like',
      from: 'minimal',
      hint: 'What a finished answer contains, so it is clear when to stop.',
    },
    { name: 'If inconclusive', from: 'full', hint: 'What to do when the bound is hit without an answer.' },
  ],
  make: [
    { name: 'Goal', from: 'minimal', hint: "The owner's own words." },
    { name: 'Done when', from: 'minimal', hint: DONE_WHEN_HINT },
    {
      name: FITS_SECTION,
      from: 'minimal',
      hint: FITS_HINT,
      conditional: 'fits',
    },
    { name: 'Approach', from: 'standard', hint: 'The decided approach. Link the Discovery report; no research here.' },
    {
      name: 'Decisions',
      from: 'standard',
      hint: 'Every choice between options, each marked owner, lead, rule or new (new: nobody asked for it, so look twice before the yes). What the wish did not ask for is no new: leave it out and tell the owner. The mark stands at the END, in brackets: "- Sort by month, not by name (new)"',
    },
    { name: 'Not doing', from: 'standard', hint: 'What is out of scope, so nobody wonders.' },
    {
      name: 'Performance',
      from: 'standard',
      hint: 'The ranked parameters and whether good is an absolute number or how it feels.',
      conditional: 'performance',
    },
    { name: 'Risk', from: 'standard', hint: 'What can go wrong and how far it reaches.' },
    {
      name: 'Repos',
      from: 'full',
      hint: 'Every repository this touches, one per line: `<repo> into <branch>` when it merges into a branch other than the integration branch (a stacked task names the branch of the task below it), else just `<repo>`.',
    },
    { name: 'Built check', from: 'standard', hint: BUILT_CHECK_HINT },
    {
      name: 'Proven check',
      from: 'full',
      hint: 'The check that proves it works for real (chaos, a number, a watch window, a try-it). Say none if none.',
    },
    { name: 'Rollback', from: 'full', hint: 'How to undo it.' },
  ],
  act: [
    { name: 'Goal', from: 'minimal', hint: 'What changes in the world.' },
    { name: 'Preconditions', from: 'standard', hint: 'What must be true before the first step.' },
    {
      name: 'Steps',
      from: 'minimal',
      hint: ACT_STEPS_HINT,
    },
    { name: 'Abort if', from: 'standard', hint: 'The signs that mean stop now.' },
  ],
  watch: [
    { name: 'What', from: 'minimal', hint: 'What is being watched and why.' },
    { name: 'Probe', from: 'minimal', hint: 'The command, URL or query Ferretry runs.' },
    { name: 'Every', from: 'minimal', hint: 'The cadence.' },
    {
      name: 'Something happened when',
      from: 'standard',
      hint: 'The filter rules: exit code, threshold, regex, changed since last time.',
    },
    { name: 'Window', from: 'standard', hint: 'Until a date or event, or forever.' },
    { name: 'Wake', from: 'standard', hint: 'Who is woken when something happened.' },
    { name: 'Then', from: 'full', hint: 'What the lead is expected to consider. Never automatic.' },
  ],
};

/** Options that switch on a conditional section. */
export interface SpecOptions {
  /** Triage ranked performance parameters, so the `Performance` section is required. */
  readonly performance?: boolean;
  /**
   * The make plan is asked how it fits the open work (not a quick or a tiny task). The TEMPLATE shows the section when it is on; whether a
   * plan holds it, and holds it well, is `fits.ts`'s reader (one answer with every fault and the lines to copy), never this table's.
   */
  readonly fits?: boolean;
}

const applies = (section: SectionDef, depth: SpecDepth, options: SpecOptions): boolean => {
  if (!depthAtLeast(depth, section.from)) return false;
  if (section.conditional === 'performance') return options.performance === true;
  return section.conditional === 'fits' ? options.fits === true : true;
};

/** The section names a spec of this kind and depth must have, in template order. */
export const requiredSections = (kind: WorkKind, depth: SpecDepth, options: SpecOptions = {}): readonly string[] =>
  SECTIONS[kind].filter(section => applies(section, depth, options)).map(section => section.name);

const TITLES: Readonly<Record<WorkKind, string>> = {
  'find-out': 'Find-out spec',
  make: 'Make spec',
  act: 'Act spec',
  watch: 'Watch spec',
};

/** What a template says under a heading, as it stands in the Markdown. */
const remarkOf = (section: SectionDef): string => `<!-- ${section.hint} -->`;

/**
 * The Markdown a ferret is handed to fill in: every section the depth asks for (the conditional `Performance` one only
 * when asked), each with a comment saying what goes in it. Comments do not count as filling.
 */
export const specTemplate = (kind: WorkKind, depth: SpecDepth = 'full', options: SpecOptions = {}): string => {
  const sections = SECTIONS[kind]
    .filter(section => applies(section, depth, { fits: true, ...options }))
    .map(section => `## ${section.name}\n\n${remarkOf(section)}\n`);
  return [`# ${TITLES[kind]}\n`, ...sections].join('\n');
};

/** The words of the tiny template: the three lines a tiny make task with a loop writes for itself (goal, done when, one command). */
export const TINY_TEMPLATE_NAME = 'tiny';

/**
 * The three-line plan of a tiny make task that has a loop: its goal, what says it is done and the ONE command that checks it. It is a
 * make spec at the smallest depth plus its `Built check`, so the same validator reads it; nobody is asked about it.
 */
export const tinySpecTemplate = (): string => {
  const names = ['Goal', 'Done when', 'Built check'];
  const sections = SECTIONS.make
    .filter(section => names.includes(section.name))
    .map(section => `## ${section.name}\n\n${remarkOf(section)}\n`);
  return ['# Tiny make spec (three lines, no yes)\n', ...sections].join('\n');
};

const LEADING_SPACE = /^[ \t]*/;
const TAB_WIDTH = 4;

/** The column a line's words start in (a tab runs to the next multiple of four). */
export const indentOf = (line: string): number =>
  [...(LEADING_SPACE.exec(line)?.[0] ?? '')].reduce(
    (column, char) => (char === '\t' ? column + TAB_WIDTH - (column % TAB_WIDTH) : column + 1),
    0,
  );

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ANY_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;

/**
 * One line of a section: the original source, its words outside comments, and whether it is a fence delimiter.
 * The words and list readers skip delimiters; the source reader counts every line without interpreting its content.
 */
export interface SpecLine {
  /** The line's place in the document (0-based, over the split the scanner reads), so a writer can put a line back where it was. */
  readonly index: number;
  readonly text: string;
  readonly source: string;
  readonly fenced: boolean;
  readonly delimiter: boolean;
  /** The line begins inside a comment an earlier line opened. */
  readonly insideComment: boolean;
}

interface Fence {
  readonly char: string;
  readonly length: number;
}

/** A line closes `fence` when it is only that fence character, at least as many, with no words after it. */
const closesFence = (line: string, fence: Fence): boolean => {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match?.[1] !== undefined && match[1].startsWith(fence.char) && match[1].length >= fence.length;
};

/**
 * The text of `line` outside comments. `inComment` says whether a comment opened on an earlier line is still open; a
 * comment that never closes swallows the rest of the document, so a heading hidden in it is not a heading.
 */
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

/**
 * The `## Sections` of a spec: name (lower-cased) -> the lines under it. A line counts as words when it is not blank,
 * not a comment and not a fence delimiter: an empty code block is not filling, and a code block that holds text is. A
 * fence closes only on its own character at its own length or longer, and an unclosed one runs to the end, so a heading
 * shown inside a code block is never read as a heading. A section named twice is one section (its lines in order).
 */
const scanSections = (
  markdown: string,
): {
  readonly sections: ReadonlyMap<string, readonly SpecLine[]>;
  readonly counts: ReadonlyMap<string, number>;
  readonly headings: readonly SectionHeading[];
} => {
  const sections = new Map<string, SpecLine[]>();
  const counts = new Map<string, number>();
  const headings: SectionHeading[] = [];
  let current: string | null = null;
  let fence: Fence | null = null;
  let inComment = false;
  let at = -1;
  let insideComment = false;
  const put = (source: string, text: string, fenced: boolean, delimiter: boolean): void => {
    if (current !== null) sections.get(current)?.push({ index: at, source, text, fenced, delimiter, insideComment });
  };
  for (const raw of markdown.split(/\r?\n/)) {
    at += 1;
    if (fence !== null) {
      insideComment = false;
      const closes = closesFence(raw, fence);
      if (closes) fence = null;
      put(raw, raw, true, closes);
      continue;
    }
    insideComment = inComment;
    const stripped = stripComments(raw, inComment);
    inComment = stripped.inComment;
    const line = stripped.text;
    const opener = FENCE_OPEN.exec(line);
    // A backtick fence's info string may not hold a backtick; otherwise it is not a fence.
    if (opener?.[1] !== undefined && !(opener[1].startsWith('`') && (opener[2] ?? '').includes('`'))) {
      fence = { char: opener[1].slice(0, 1), length: opener[1].length };
      put(raw, line, true, true);
      continue;
    }
    const heading = headingLine(line);
    if (heading?.level === 2) {
      current = heading.words.toLowerCase();
      if (!sections.has(current)) sections.set(current, []);
      counts.set(current, (counts.get(current) ?? 0) + 1);
      headings.push({ index: at, words: heading.words });
      continue;
    }
    if (ANY_HEADING.test(line)) {
      current = null;
      continue;
    }
    put(raw, line, false, false);
  }
  return { sections, counts, headings };
};

/** A `## ` heading the scanner reads: the line it stands on (from 0) and its words as written. */
interface SectionHeading {
  readonly index: number;
  readonly words: string;
}

/**
 * The `## ` headings of a text that ARE headings, by the one reader of sections there is: a line inside a code block (however it is opened, a
 * line of code in one line is none) or inside a remark is no heading. Whoever else needs to know where a section begins asks here.
 */
export const sectionHeadings = (markdown: string): readonly SectionHeading[] => scanSections(markdown).headings;

const readSectionEntries = (markdown: string): ReadonlyMap<string, readonly SpecLine[]> =>
  scanSections(markdown).sections;

const readSectionLines = (markdown: string): ReadonlyMap<string, readonly string[]> =>
  new Map(
    [...readSectionEntries(markdown)].map(([name, lines]) => [
      name,
      lines.filter(line => !line.delimiter).map(line => line.text),
    ]),
  );

const readSections = (markdown: string): ReadonlyMap<string, boolean> =>
  new Map([...readSectionLines(markdown)].map(([name, lines]) => [name, lines.some(line => line.trim() !== '')]));

/** Every template's remarks, each as its lines (some hold an example on lines of its own). */
const TEMPLATE_REMARKS: readonly (readonly string[])[] = Object.values(SECTIONS)
  .flat()
  .map(section => remarkOf(section).split('\n'));

/**
 * A plan without what the TEMPLATE says to its writer ("The owner's own words."): those remarks are no words of the plan, and its reader would
 * see them. Only a remark that is one of them letter for letter goes, with the blank line behind it. Every other remark, one that was changed
 * and one inside a code block or another remark stay, because what is approved is shown whole.
 */
export const withoutTemplateRemarks = (markdown: string): string => {
  const lines = markdown.split('\n');
  const plain = lines.map(line => line.replace(/\r$/u, ''));
  const gone = new Set<number>();
  for (const { index, fenced, insideComment } of [...readSectionEntries(markdown).values()].flat()) {
    if (fenced || insideComment) continue;
    const remark = TEMPLATE_REMARKS.find(each => each.every((line, at) => plain[index + at] === line));
    if (remark === undefined) continue;
    const end = index + remark.length;
    for (let at = index; at < end; at += 1) gone.add(at);
    if (plain[index - 1]?.trim() === '' && plain[end]?.trim() === '') gone.add(end);
  }
  return gone.size === 0 ? markdown : lines.filter((_, at) => !gone.has(at)).join('\n');
};

/**
 * The words under one `## Section` of a spec (comments removed, code-block text kept, blank edges trimmed), or `undefined`
 * when the heading is not there. The ONE reader of a spec's sections: the validator above and the round runner (which reads
 * `Done when` and `Built check`) both go through it, so neither can disagree with the other about what a heading is.
 */
export const specSection = (markdown: string, name: string): string | undefined => {
  const lines = readSectionLines(markdown).get(name.toLowerCase());
  return lines === undefined ? undefined : lines.join('\n').trim();
};

/** A spec without the sections named in `skipped` (in small letters): every other line as it stands, one before the first heading too. */
export const specWithout = (markdown: string, skipped: ReadonlySet<string>): string => {
  const gone = new Set(
    [...readSectionEntries(markdown)]
      .filter(([name]) => skipped.has(name))
      .flatMap(([, lines]) => lines.map(line => line.index)),
  );
  return markdown
    .split(/\r?\n/)
    .filter((_, at) => !gone.has(at))
    .join('\n');
};

/**
 * The words of the FIRST real section of a spec, by the same scanner the validator reads (a heading shown inside a code block or a
 * comment is no heading), or `undefined` when no section holds a word. A section with nothing under it is passed over.
 */
export const specFirstSectionWords = (markdown: string): string | undefined => {
  for (const lines of readSectionLines(markdown).values()) {
    const words = lines.join('\n').trim();
    if (words !== '') return words;
  }
  return undefined;
};

/**
 * Every line under a section as the scanner classified it: the source line unchanged, its words outside comments, whether it is
 * inside a code fence and whether it is a fence delimiter. The ONE reading of a section's raw lines: a caller that needs to know
 * what a line is (the strict `Bound` reader) takes the scanner's classification and never classifies a line itself. Sections use
 * the same boundaries as the words and list readers; a section named twice is one section; a missing section is `undefined`.
 */
export const specSectionScan = (markdown: string, name: string): readonly SpecLine[] | undefined =>
  readSectionEntries(markdown).get(name.toLowerCase());

/**
 * How many times a spec writes the heading `## <name>` (outside code fences and comments), or 0 when it never does. The scanner
 * merges a section named twice into one, so a reader that needs the section to be ONE contiguous block (the strict `Steps`
 * form: a step and its `Undo:` line may not be split by another heading) asks this too.
 */
export const specSectionCount = (markdown: string, name: string): number =>
  scanSections(markdown).counts.get(name.toLowerCase()) ?? 0;

/**
 * The required sections this spec lacks, in template order; empty means it passes. A heading with nothing under it
 * counts as lacking, because the section is there to be said, not to be named.
 */
export const validateSpec = (
  kind: WorkKind,
  depth: SpecDepth,
  markdown: string,
  options: SpecOptions = {},
): readonly string[] => {
  const have = readSections(markdown);
  return requiredSections(kind, depth, options).filter(name => have.get(name.toLowerCase()) !== true);
};

/** One list item of a spec section: its words, and whether it is a top-level item (a detail is an indented one). */
export interface SpecListItem {
  readonly text: string;
  readonly top: boolean;
}

/** A list item with every line that belongs to it: the indented lines that continue it and the deeper items under it. */
export interface SpecListGroup extends SpecListItem {
  readonly lines: readonly string[];
}

/**
 * A section read as a list: its items, the INDENTED lines that continue an item (`details`: kept, never skipped, so a caller can
 * refuse one that hides a goal or a command), and every non-blank line outside a code fence that is neither an item nor a detail.
 */
export interface SpecList {
  readonly items: readonly SpecListItem[];
  readonly details: readonly string[];
  readonly prose: readonly string[];
}

const LIST_ITEM = /^([ \t]*)([-*+]|[0-9]{1,9}[.)])(?:[ \t]+(.*?))?[ \t]*$/;

interface ReadList {
  readonly items: readonly SpecListItem[];
  readonly groups: readonly SpecListGroup[];
  readonly details: readonly string[];
  readonly prose: readonly string[];
}

const readList = (markdown: string, name: string): ReadList | undefined => {
  const lines = readSectionEntries(markdown).get(name.toLowerCase());
  if (lines === undefined) return undefined;
  const words = lines.filter(line => !line.fenced && line.text.trim() !== '').map(line => line.text);
  const top = Math.min(...words.flatMap(line => (LIST_ITEM.test(line) ? [indentOf(line)] : [])));
  const items: SpecListItem[] = [];
  const groups: { text: string; top: boolean; lines: string[] }[] = [];
  const details: string[] = [];
  const prose: string[] = [];
  let inItem = false;
  for (const line of words) {
    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      inItem = true;
      const entry = { text: item[3] ?? '', top: indentOf(line) === top };
      items.push(entry);
      // A deeper item belongs to the top item above it; a top item starts a group of its own.
      if (entry.top || groups.length === 0) groups.push({ ...entry, lines: [entry.text] });
      else groups[groups.length - 1]?.lines.push(entry.text);
    } else if (inItem && indentOf(line) > top) {
      details.push(line.trim());
      groups[groups.length - 1]?.lines.push(line.trim());
    } else {
      inItem = false;
      prose.push(line.trim());
    }
  }
  return { items, groups, details, prose };
};

/**
 * One section of a spec read as a LIST, the one list reader every consumer of a spec's items goes through (the round
 * runner's `Done when` goals and `Built check` commands both do), or `undefined` when the heading is not there. An item
 * starts with `-`, `*`, `+` or `1.`/`1)`. The TOP level is the smallest indent among the section's items, so a list
 * indented as a whole still has its items at the top; a deeper item is a detail of the item above it, as is an indented
 * line that continues one (returned in `details`). A non-blank line that is neither is prose, returned in `prose` so the caller can refuse it
 * rather than lose it. Text inside a code fence is example, never an item and never prose.
 */
export const specSectionList = (markdown: string, name: string): SpecList | undefined => {
  const read = readList(markdown, name);
  return read === undefined ? undefined : { items: read.items, details: read.details, prose: read.prose };
};

/**
 * The same section as {@link specSectionList}, each TOP-LEVEL item with every line that belongs to it (its own words, the
 * indented lines that continue it and the deeper items under it), so a reader can ask of ONE step or ONE decision what its
 * own lines say and never what a neighbour's do. The prose lines come with it.
 */
export const specSectionGroups = (
  markdown: string,
  name: string,
): { readonly groups: readonly SpecListGroup[]; readonly prose: readonly string[] } | undefined => {
  const read = readList(markdown, name);
  return read === undefined ? undefined : { groups: read.groups.filter(group => group.top), prose: read.prose };
};

/** One line of a section's list as it stands in the document: where it is, what it leads with, and what it says. */
export interface SpecLocatedLine {
  /** The line's place in the document (see {@link SpecLine.index}). */
  readonly index: number;
  /** The line as written. */
  readonly source: string;
  /** An item of the section's top level, a deeper item or continuation (`detail`), or a line that is neither (`prose`). */
  readonly kind: 'item' | 'detail' | 'prose';
  /** For an item: whether it is at the top level (the smallest indent among the section's items). */
  readonly top: boolean;
  /** What the line leads with before its words: its indent and bullet or number, with the space after it (empty for prose). */
  readonly lead: string;
  /** Its words: an item's text after the bullet, a continuation or prose line trimmed. */
  readonly body: string;
  /** Whether the line holds a comment (its words are then not what is written, so a writer leaves it alone). */
  readonly commented: boolean;
}

/**
 * The lines of one section's list WITH their places in the document, classified exactly as {@link specSectionList} classifies them (the
 * same top level, the same detail and prose rule; a code fence is never a line), so a writer that puts a line right edits the line the
 * reader read. `undefined` when the heading is not there.
 */
export const specSectionLocated = (markdown: string, name: string): readonly SpecLocatedLine[] | undefined => {
  const scanned = readSectionEntries(markdown).get(name.toLowerCase());
  if (scanned === undefined) return undefined;
  const words = scanned.filter(line => !line.fenced && line.text.trim() !== '');
  const top = Math.min(...words.flatMap(line => (LIST_ITEM.test(line.text) ? [indentOf(line.text)] : [])));
  const out: SpecLocatedLine[] = [];
  let inItem = false;
  for (const line of words) {
    const item = LIST_ITEM.exec(line.text);
    const commented = line.source !== line.text;
    if (item !== null) {
      inItem = true;
      const body = item[3] ?? '';
      const bodyAt =
        body === ''
          ? line.text.trimEnd().length
          : line.text.indexOf(body, (item[1] ?? '').length + (item[2] ?? '').length);
      out.push({
        index: line.index,
        source: line.source,
        kind: 'item',
        top: indentOf(line.text) === top,
        lead: line.text.slice(0, bodyAt),
        body,
        commented,
      });
    } else if (inItem && indentOf(line.text) > top) {
      out.push({
        index: line.index,
        source: line.source,
        kind: 'detail',
        top: false,
        lead: '',
        body: line.text.trim(),
        commented,
      });
    } else {
      inItem = false;
      out.push({
        index: line.index,
        source: line.source,
        kind: 'prose',
        top: false,
        lead: '',
        body: line.text.trim(),
        commented,
      });
    }
  }
  return out;
};
