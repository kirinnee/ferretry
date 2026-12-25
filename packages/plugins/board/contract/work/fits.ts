/**
 * `## Fits with the open work`: the section of a make spec that says how the new plan sits among the project's open tasks.
 *
 * One line per fact, four forms and no others:
 *   - `joins &F12: why`       the new task becomes a PART of &F12 (its child); &F12's plan and rounds stay as they are
 *   - `replaces &F9: why`     the new task takes the place of &F9, which is closed when the owner says yes
 *   - `waits for &F7: why`    the new task starts when &F7 is done (a real wait on the Board)
 *   - `nothing fits: why`     no open task is alike; a valid answer, but it must be written
 *
 * WHY a grammar and not prose: the Board READS these lines (a wait is made, a yes says what it also does), so what a ferret
 * writes and what the Board does can never drift. This file is the ONE reader and the ONE writer of the form; the template's
 * hint, the validator and the approval's words all come from here.
 *
 * Pure and total: markdown in, lines and faults out. Whether a named task exists, is finished or lives in another project is
 * the daemon's to judge (`daemon/lib/work/fits-check.ts`); this file only judges the form, and every fault is returned at once.
 */
import { FITS_HINT, FITS_SECTION } from './fits-words.ts';
import { specSection } from './spec.ts';

export { FITS_HINT, FITS_SECTION };

export const FITS_KINDS = ['joins', 'replaces', 'waits', 'nothing'] as const;
export type FitsKind = (typeof FITS_KINDS)[number];

/** What the Board writes itself when the project has no other open task: the ferret has nothing to judge. */
export const FITS_WRITTEN_BY_FERRETRY = '(written by Ferretry)';
export const FITS_EMPTY_PROJECT_LINE = `- nothing fits: no other open task ${FITS_WRITTEN_BY_FERRETRY}`;

export interface FitsLine {
  readonly kind: FitsKind;
  /** The task named, as its id (`F12`); absent on `nothing fits`. */
  readonly task?: string;
  /** The ferret's reason, without the marker. */
  readonly why: string;
  /** The line was written by the Board, not by the ferret. */
  readonly byFerretry: boolean;
}

export interface FitsRead {
  /** The lines that are well formed, in the order written. */
  readonly lines: readonly FitsLine[];
  /** Every fault of the form, each one plain sentence; empty means the form passes. */
  readonly faults: readonly string[];
}

const LINE =
  /^(?:[-*+]|\d{1,3}[.)])?[ \t]*(joins|replaces|waits[ \t]+for|nothing[ \t]+fits)\b[ \t]*(&[A-Za-z][0-9]*)?[ \t]*:?[ \t]*(.*)$/iu;
const TASK = /^&([BFIC][1-9][0-9]{0,8})$/iu;
const MARK_AT_END = /[ \t]*\(written by Ferretry\)[ \t]*$/u;
const PLACEHOLDER = /^<.*>$/u;
const SHOWN = 60;

const clip = (text: string): string => (text.length <= SHOWN ? text : `${text.slice(0, SHOWN - 1)}…`);

const kindOf = (word: string): FitsKind => {
  const lower = word.toLowerCase().replace(/[ \t]+/gu, ' ');
  return lower === 'joins' ? 'joins' : lower === 'replaces' ? 'replaces' : lower === 'waits for' ? 'waits' : 'nothing';
};

/**
 * The lines to copy: the section as the Board accepts it, with the ferret's own words where the angle brackets are. `nothing fits` comes
 * FIRST (a weak model copies the first block it reads, and a wait it does not need makes work stand still); when a nearest task is known the
 * second block is the other honest answer. They are two whole sections to choose between, never to copy together.
 */
export const fitsCopyBlock = (nearest?: string): string => {
  const section = (line: string): string => [`## ${FITS_SECTION}`, '', line, ''].join('\n');
  const alone = section('- nothing fits: <one sentence: why none of the listed tasks is alike>');
  if (nearest === undefined) return alone;
  return [
    'If none of the listed tasks is alike, copy this:',
    '',
    alone,
    `If &${nearest} has to be finished first, copy this instead:`,
    '',
    section(`- waits for &${nearest}: <one sentence: why this has to start after it>`),
  ].join('\n');
};

/** Whether the spec has the section at all (a heading with nothing under it counts as there; `readFits` then says what is missing). */
export const hasFitsSection = (markdown: string): boolean => specSection(markdown, FITS_SECTION) !== undefined;

/** Reads the section: the lines that are well formed, and every fault of the form at once. */
export const readFits = (markdown: string): FitsRead => {
  const body = specSection(markdown, FITS_SECTION);
  if (body === undefined || body.trim() === '')
    return {
      lines: [],
      faults: [
        `the spec has no "## ${FITS_SECTION}" section with a line under it: say how the plan fits the open tasks, or write \`nothing fits: why\``,
      ],
    };
  const lines: FitsLine[] = [];
  const faults: string[] = [];
  for (const raw of body.split(/\r?\n/u)) {
    // A line copied with its backticks (`joins &F12: why`) is read as written.
    const text = raw.trim().replace(/^`([^`]+)`$/u, '$1');
    if (text === '') continue;
    const found = LINE.exec(text);
    if (found?.[1] === undefined) {
      faults.push(
        `the line "${clip(text)}" in "${FITS_SECTION}" is none of the four forms: \`joins &F12: why\`, \`replaces &F9: why\`, \`waits for &F7: why\` or \`nothing fits: why\``,
      );
      continue;
    }
    const kind = kindOf(found[1]);
    const rest = (found[3] ?? '').trim();
    const byFerretry = MARK_AT_END.test(rest);
    const why = rest.replace(MARK_AT_END, '').trim();
    const ref = found[2];
    if (kind === 'nothing') {
      if (ref !== undefined)
        faults.push(
          `"nothing fits" names no task: "${clip(text)}" (to use a task, write \`joins\`, \`replaces\` or \`waits for\`)`,
        );
      else if (why === '') faults.push('"nothing fits" needs its reason after the colon');
      else if (PLACEHOLDER.test(why)) faults.push('"nothing fits": write your own words where the angle brackets are');
      else lines.push({ kind, why, byFerretry });
      continue;
    }
    const id = ref === undefined ? undefined : TASK.exec(ref)?.[1]?.toUpperCase();
    if (id === undefined) {
      faults.push(`"${clip(text)}" names no task: write it as \`${found[1].toLowerCase()} &F12: why\``);
      continue;
    }
    if (why === '') {
      faults.push(`&${id} needs its reason after the colon`);
      continue;
    }
    if (PLACEHOLDER.test(why)) {
      faults.push(`&${id}: write your own words where the angle brackets are`);
      continue;
    }
    lines.push({ kind, task: id, why, byFerretry });
  }
  return { lines, faults: [...faults, ...shapeFaults(lines)] };
};

/** What the lines say together: `nothing fits` stands alone, a task is named once, a task is a part of one other task at most. */
const shapeFaults = (lines: readonly FitsLine[]): readonly string[] => {
  const faults: string[] = [];
  if (lines.some(line => line.kind === 'nothing') && lines.length > 1)
    faults.push('"nothing fits" stands alone: remove it, or remove the other lines');
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.task === undefined) continue;
    if (seen.has(line.task)) faults.push(`&${line.task} is named twice: one line for each task`);
    seen.add(line.task);
  }
  if (lines.filter(line => line.kind === 'joins').length > 1)
    faults.push('a task becomes a part of one other task at most: keep one `joins` line');
  return faults;
};

/** The tasks the lines name, once each, in the order written. */
export const fitsTasks = (lines: readonly FitsLine[]): readonly string[] => [
  ...new Set(lines.flatMap(line => (line.task === undefined ? [] : [line.task]))),
];

/** The same section with the Board's own line added where the ferret wrote none (an empty project): the ferret's words stay as they are. */
export const withEmptyProjectLine = (markdown: string): string =>
  `${markdown.trimEnd()}\n\n## ${FITS_SECTION}\n\n${FITS_EMPTY_PROJECT_LINE}\n`;
