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
import type { WorkKind } from './kinds.ts';
import { depthAtLeast, type SpecDepth } from './triage.ts';

interface SectionDef {
  readonly name: string;
  /** The depth at which the section becomes required. */
  readonly from: SpecDepth;
  /** What goes in it, in words a weaker model can follow. Written into the template as a comment. */
  readonly hint: string;
  /** Required only when the caller says it applies (e.g. `Performance` when triage ranked parameters). */
  readonly conditional?: 'performance';
}

const SECTIONS: Readonly<Record<WorkKind, readonly SectionDef[]>> = {
  'find-out': [
    { name: 'Question', from: 'minimal', hint: 'The one question this task answers, in a sentence.' },
    { name: 'Why it matters', from: 'standard', hint: 'Which decision the answer feeds.' },
    { name: 'Method', from: 'standard', hint: 'The inquiry kind and its steps.' },
    {
      name: 'Bound',
      // Minimal too: without a stated bound a find-out is never "inside its bound", so it could not run without a yes.
      from: 'minimal',
      hint: 'The most time, money and rounds it may use. Crossing it needs the owner.',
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
    { name: 'Done when', from: 'minimal', hint: 'Goals G1, G2, ... each with a check that passes or fails.' },
    { name: 'Approach', from: 'standard', hint: 'The decided approach. Link the Discovery report; no research here.' },
    {
      name: 'Decisions',
      from: 'standard',
      hint: 'Every choice between options, each marked owner, lead, rule or new (new needs the owner).',
    },
    { name: 'Not doing', from: 'standard', hint: 'What is out of scope, so nobody wonders.' },
    {
      name: 'Performance',
      from: 'standard',
      hint: 'The ranked parameters and whether good is an absolute number or how it feels.',
      conditional: 'performance',
    },
    { name: 'Risk', from: 'standard', hint: 'What can go wrong and how far it reaches.' },
    { name: 'Repos', from: 'full', hint: 'Every repository this touches.' },
    { name: 'Built check', from: 'standard', hint: 'The command or check that says it is built.' },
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
      hint: 'A numbered list. Each step has: do, check, undo. Write `no undo` on a step that cannot be reversed: that is the point of no return.',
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
}

const applies = (section: SectionDef, depth: SpecDepth, options: SpecOptions): boolean => {
  if (!depthAtLeast(depth, section.from)) return false;
  return section.conditional === 'performance' ? options.performance === true : true;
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

/**
 * The Markdown a ferret is handed to fill in: every section the depth asks for (the conditional `Performance` one only
 * when asked), each with a comment saying what goes in it. Comments do not count as filling.
 */
export const specTemplate = (kind: WorkKind, depth: SpecDepth = 'full', options: SpecOptions = {}): string => {
  const sections = SECTIONS[kind]
    .filter(section => applies(section, depth, options))
    .map(section => `## ${section.name}\n\n<!-- ${section.hint} -->\n`);
  return [`# ${TITLES[kind]}\n`, ...sections].join('\n');
};

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}##[ \t]+(.+?)[ \t]*$/;
const ANY_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const CLOSING_HASHES = /[ \t]+#+$/;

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

/** What a spec holds under one `## Section`: whether any words are there, and the lines outside comments, in order. */
interface SectionRead {
  readonly filled: boolean;
  readonly lines: readonly string[];
}

/**
 * The `## Sections` of a spec: name (lower-cased) -> whether it has any words under it, and its lines. A line counts as
 * words when it is not blank, not a comment and not a fence delimiter: an empty code block is not filling, and a code
 * block that holds text is. A fence closes only on its own character at its own length or longer, and an unclosed one
 * runs to the end, so a heading shown inside a code block is never read as a heading.
 */
const scanSections = (markdown: string): ReadonlyMap<string, SectionRead> => {
  const sections = new Map<string, { filled: boolean; lines: string[] }>();
  let current: { filled: boolean; lines: string[] } | null = null;
  let fence: Fence | null = null;
  let inComment = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (fence !== null) {
      if (current !== null) current.lines.push(raw);
      if (closesFence(raw, fence)) fence = null;
      else if (current !== null && raw.trim() !== '') current.filled = true;
      continue;
    }
    const stripped = stripComments(raw, inComment);
    inComment = stripped.inComment;
    const line = stripped.text;
    const opener = FENCE_OPEN.exec(line);
    // A backtick fence's info string may not hold a backtick; otherwise it is not a fence.
    if (opener?.[1] !== undefined && !(opener[1].startsWith('`') && (opener[2] ?? '').includes('`'))) {
      fence = { char: opener[1].slice(0, 1), length: opener[1].length };
      current?.lines.push(line);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading?.[1] !== undefined) {
      const name = heading[1].replace(CLOSING_HASHES, '').trim().toLowerCase();
      current = sections.get(name) ?? { filled: false, lines: [] };
      sections.set(name, current);
      continue;
    }
    if (ANY_HEADING.test(line)) {
      current = null;
      continue;
    }
    if (current !== null) {
      current.lines.push(line);
      if (line.trim() !== '') current.filled = true;
    }
  }
  return sections;
};

/**
 * The words under one `## Section` of a spec (its name read without case), outside comments, trimmed: what the spec
 * SAYS there, for a rule that must read a criterion and not just see that one exists. `undefined` when the spec has no
 * such section. A fence's delimiter lines stay in the text, so a criterion shown in a code block is not the bare phrase.
 */
export const sectionText = (markdown: string, name: string): string | undefined => {
  const found = scanSections(markdown).get(name.toLowerCase());
  return found === undefined ? undefined : found.lines.join('\n').trim();
};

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
  const have = scanSections(markdown);
  return requiredSections(kind, depth, options).filter(name => have.get(name.toLowerCase())?.filled !== true);
};
