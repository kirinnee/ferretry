/**
 * THE WORDS OF A CODE WALK THAT NOBODY WOULD SEE. Durian draws a `codewalk` from its files, its steps and their notes, and drops every other word
 * of the fence in silence. So a walk is drawn only when it shows each word of it, and is the code it is when it does not: the app asks here
 * (`app/hypermedia/parse-message.ts`), and `fy render check` names the line (`cli/reading/check.ts`).
 */

/** `@file <path>` and `@step <path>#<lines>` as Durian reads them (`src/core/dh-lib.ts`), with what follows on the line. */
const FILE_LINE = /^@file\s+(\S+)(.*)$/u;
const STEP_LINE = /^@step\b\s*(\S*)(.*)$/u;
/** The lines a step names, behind its path. */
const RANGE = /#L?\d+(?:-L?\d+)?$/u;
/** The one setting the opening line of a walk may have, and those of a step. A walk has no title, and a file written in the fence is of no repository. */
const MOVES = /^(?:animate="?(?:on|off|auto)"?)?$/u;
const STEP_SETTINGS = /^(?:\s+(?:focus="?L?\d+(?:-L?\d+)?"?|mark="?L?\d+(?:,L?\d+)*"?|animate="?(?:on|off|auto)"?))*$/u;

export interface UnshownWords {
  /** The line of the fence, counted from its opening line, which is 0. */
  readonly at: number;
  readonly why: string;
}

/**
 * The first line of a walk with words it would not show, or `undefined` when it shows them all. `opening` is what stands behind the word
 * `codewalk`, `body` the lines of the fence.
 */
export function unshownInWalk(opening: string, body: readonly string[]): UnshownWords | undefined {
  if (!MOVES.test(opening.trim()))
    return {
      at: 0,
      why: 'only animate= may follow the word, and nothing else there is shown: write a title above the fence',
    };
  const files = new Map<string, number>();
  const walked = new Set<string>();
  let stepped = false;
  for (const [index, line] of body.entries()) {
    const at = index + 1;
    const step = STEP_LINE.exec(line);
    if (step !== null) {
      stepped = true;
      walked.add((step[1] ?? '').replace(RANGE, ''));
      if (!STEP_SETTINGS.test((step[2] ?? '').trimEnd()))
        return { at, why: 'words behind the lines of a step are not shown: write them under it, as its note' };
      continue;
    }
    if (stepped) continue;
    const [, path, rest = ''] = FILE_LINE.exec(line) ?? [];
    if (path === undefined) {
      if (files.size === 0 && line.trim() !== '')
        return { at, why: 'words before the first @file or @step are not shown: write them above the fence' };
      continue;
    }
    if (rest.trim() !== '')
      return { at, why: 'words behind the path of a @file are not shown: write them above the fence' };
    if (files.has(path)) return { at, why: `the file ${path} is written twice, and only one of them is shown` };
    files.set(path, at);
  }
  for (const [path, at] of files) if (!walked.has(path)) return { at, why: `no step shows the file ${path}` };
  return undefined;
}
