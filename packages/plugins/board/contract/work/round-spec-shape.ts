/**
 * THE BOARD WRITES THE FORM, THE LEAD DOES NOT HAVE TO (`round-spec.ts` is what the rounds read). When a make plan is written, the form the
 * rounds need is put on it BEFORE it is stored and shown to the owner, so the text the owner approves is the text the rounds read. A lead
 * that wrote plain prose, bold goal ids, check boxes or a command with words around it is not sent back four times for the form.
 *
 * It only ever adds the missing form around the lead's own words; it never changes a word, a meaning or an order. A check box (`[ ]`),
 * a bullet or the ticks around a command are form, not words:
 *  - a top-level item under `Done when` without a goal id gets the next one (`G3: ...`); `**G1** ...` and `` `G1` ...`` become `G1: ...`;
 *  - a line under `Built check` that is a command becomes `- run: <command>`: a command in ticks, a plain line of known tools (also
 *    `bun install && bun test`), or a line with exactly ONE such command in ticks and words around it (the sentence stays under it as a
 *    detail line, no word lost); one code block of commands under it is one run line each;
 *  - `proves G1, G2` written with a dash, a colon, an `and` or no brackets becomes `(proves G1, G2)`;
 *  - the same command (or check name) listed twice is ONE line naming the goals of both;
 *  - checks that name no goal at all prove every goal (the strict reading: a goal is proved when every check passed). A goal that no
 *    check names while another check names goals is NOT guessed: the reader refuses it, as it did.
 * What cannot be read without a guess (a sentence among the goals, a check that is prose with no command in it) is left as written and
 * refused by the reader, every fault at once. The refusal then carries `copyBlock`: the two sections as the Board would write them with
 * the one guess it can make (a sentence among the goals is a goal), which the reader reads when copied over the two sections as they are.
 *
 * Pure: markdown in, markdown and the list of what was done out.
 */
import { LONG_SPACE_RUN, LONG_SPACE_RUN_SENTENCE, readMakeSpec, roundSpecRefusal } from './round-spec.ts';
import { COMMAND_STARTS_LINE, specSectionLocated, specSectionScan, type SpecLocatedLine } from './spec.ts';

export interface ShapedSpec {
  /** The plan in the form the rounds read: the same text as given when nothing needed doing. */
  readonly markdown: string;
  /** What was done, in sentences the lead can read in the task's history. Empty when nothing was. */
  readonly changes: readonly string[];
}

export interface ShapeOptions {
  /** Also number a sentence among the goals as a goal (a guess: used for the lines to copy, never when a plan is stored). */
  readonly numberProse?: boolean;
}

/** What the reader accepts as a goal: the id first (it reads a body wholly in one pair of ticks as what is inside them). */
const GOAL_LEAD = /^G[0-9]+\b/u;
/** A goal id written with emphasis or ticks: `**G1** words`, `**G1:** words`, `` `G1` words``. */
const DECORATED_GOAL = /^(\*\*|__|\*|_|`)(G[0-9]+):?\1[ \t]*[:.)]?[ \t]*(\S.*)$/u;
const ANY_GOAL_ID = /^(?:\*\*|__|\*|_|`)?G([0-9]+)/u;
const WHOLE_TICKS = /^`([^`]+)`$/u;
const CHECK_LINE = /^(run|check)\s*:\s*(\S.*)$/iu;
/** A check box before the words of an item: form, not words. */
const BOX = /^\[[ xX]\][ \t]*/u;
/** The reader's own form: `(proves G1, G2)` at the end. */
const STRICT_PROVES = /\(\s*proves\s+G[0-9]+(?:\s*,\s*G[0-9]+)*\s*\)\s*$/iu;
/** What closes a line from its `proves`: `proves G1`, `proves G1, G2`, `proves G1 and G2`, `(proves G1).`, read with its spaces folded. */
const PROVES_TAIL = /^proves[ \t]+(G[0-9]+(?:[ \t]*(?:,|and|&)[ \t]*G[0-9]+)*)[ \t]*\)?[ \t]*\.?$/iu;
const PROVES_WORD = /proves/giu;
/**
 * Any way a lead writes it: `(proves G1)`, `- proves G1, G2`, `: proves G1 and G2`, `proves G1.` The line is looked at from each `proves` on,
 * with that tail's spaces folded, and its head cut by hand: a pattern that tries every split of a long run of spaces holds the daemon for seconds.
 */
const splitProves = (rest: string): { readonly head: string; readonly goals: string } | null => {
  for (const found of rest.matchAll(PROVES_WORD)) {
    const at = found.index ?? 0;
    const goals = PROVES_TAIL.exec(rest.slice(at).replace(/[ \t]+/gu, ' '))?.[1];
    if (goals === undefined) continue;
    let head = rest.slice(0, at).trimEnd();
    if (head.endsWith('(')) head = head.slice(0, -1).trimEnd();
    if (/[-–—:,]$/u.test(head)) head = head.slice(0, -1).trimEnd();
    return { head, goals };
  }
  return null;
};
/** A line that is only a command the lead ran by hand: a known tool first, then words that look like arguments, nothing like a sentence. */
const TOOL =
  /^(?:bun|bunx|npm|npx|pnpm|yarn|node|deno|task|just|make|cargo|go|pytest|python|python3|uv|ruby|bundle|rake|mvn|gradle|dotnet|composer|nix|tsc|biome|knip|eslint|prettier|vitest|jest|ruff|mypy|\.\/\S+|scripts\/\S+)$/u;
/** After a tool, a plain line needs one sign that it is a command and not a sentence: a flag, a path, a dot, a colon, or a verb of the trade. */
const COMMAND_SIGN = /^(?:-|.*[/.:=@])/u;
const COMMAND_VERBS = new Set([
  'test',
  'tests',
  'run',
  'build',
  'lint',
  'check',
  'install',
  'typecheck',
  'format',
  'compile',
  'start',
  'ci',
  'i',
  'fmt',
  'clippy',
  'dev',
  'serve',
  'watch',
  'exec',
]);
/** Words before a command in ticks that turn the sentence round: it says what NOT to run. */
const SAYS_NO = /\b(?:not|never|without|fails?|failing|no|don't|doesn't|cannot|can't)\b/iu;
/**
 * The only words a sentence may hold around ONE command in ticks for the command to be the check: it says the command passes, is green, runs
 * or ends with 0. Any other word (`never run by a ferret`, `Kirin runs it himself`, `must fail before`) leaves the line as written, so it is refused
 * and the lead names the command himself: a run line is run by the rounds, and for a plan that needs no yes nobody sees it first.
 */
const AROUND_WORDS = new Set([
  'passes',
  'pass',
  'passing',
  'passed',
  'is',
  'are',
  'be',
  'green',
  'ok',
  'runs',
  'run',
  'works',
  'work',
  'succeeds',
  'succeed',
  'ends',
  'with',
  'exit',
  'code',
  'zero',
  'all',
  'every',
  'tests',
  'test',
  'checks',
  'check',
  'suite',
  'still',
  'clean',
  'without',
  'errors',
  'error',
  'and',
  'see',
  'the',
  'a',
  'then',
  'should',
  'must',
]);
const aroundIsClosed = (words: string): boolean =>
  /^[\p{L}\p{N}\s.,:;()'’–—-]*$/u.test(words) &&
  (words.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every(word => AROUND_WORDS.has(word) || word === '0');
/** A path that is run itself, `./x.sh` or `scripts/x.sh`: a command with no arguments. */
const RUN_PATH = /^(?:\.\/|scripts\/)\S+$/u;
const ARGUMENT = /^[A-Za-z0-9_./:=@%+~*-]+$/u;
const SENTENCE_WORDS = new Set([
  'passes',
  'pass',
  'passing',
  'works',
  'green',
  'tests',
  'with',
  'and',
  'the',
  'for',
  'should',
  'must',
  'is',
  'are',
  'ok',
  'then',
  'all',
  ...[
    'not',
    'never',
    'no',
    'nobody',
    'only',
    'by',
    'hand',
    'manually',
    'later',
    'himself',
    'here',
    'until',
    'unless',
    'when',
    'if',
    'before',
    'after',
    'without',
    'does',
    'cannot',
  ],
]);
const MAX_COMMAND_WORDS = 12;

const tickedInside = (body: string): string => WHOLE_TICKS.exec(body)?.[1] ?? body;

const wordsOfCommand = (text: string): string[] =>
  text
    .trim()
    .replace(/^\$\s+/u, '')
    .split(/\s+/u);

/** A tool that does a job with no argument; every other tool alone only prints its help and ends with 0, which proves nothing. */
const ALONE = new Set(['make', 'pytest', 'tsc', 'knip', 'vitest', 'jest']);

/** A word that ends a sentence is not an argument; the end of a path (`.`, `./...`, `src/.`) is. */
const endsLikeSentence = (word: string): boolean =>
  /[,;:]$/u.test(word) || (/\.$/u.test(word) && !/^(?:\.|\.\.|\.\.\.|.*\/\.|.*\/\.\.\.)$/u.test(word));

/** Whether a tool's first word is a sign it runs something: a flag, a path, a dot, a colon, a verb of the trade, or another tool. */
const isSign = (word: string): boolean =>
  COMMAND_SIGN.test(word) || COMMAND_VERBS.has(word.toLowerCase()) || TOOL.test(word);

/** A plain line (no ticks) that is a command: a known tool, the FIRST word after it a sign, the rest like arguments. */
const isPlainCommand = (text: string): boolean => {
  const [first, ...rest] = wordsOfCommand(text);
  if (first === undefined || rest.length >= MAX_COMMAND_WORDS || !TOOL.test(first)) return false;
  if (rest.length === 0) return ALONE.has(first) || RUN_PATH.test(first);
  return (
    rest.every(word => ARGUMENT.test(word) && !endsLikeSentence(word) && !SENTENCE_WORDS.has(word.toLowerCase())) &&
    isSign(rest[0] ?? '')
  );
};

/** What is written between ticks or in a code block is a command when a known tool (or a path that runs) comes first; its words are free. */
const isMarkedCommand = (text: string): boolean => {
  const [first, ...rest] = wordsOfCommand(text);
  if (first === undefined || !TOOL.test(first)) return false;
  return rest.length > 0 || ALONE.has(first) || RUN_PATH.test(first);
};

/** One command, or several joined by `&&` where every part is one. */
const parts = (text: string): string[] => text.split(/[ \t]*&&[ \t]*/u);
const isCommand = (text: string): boolean => parts(text).every(part => isPlainCommand(part));
const isMarked = (text: string): boolean => parts(text).every(part => isMarkedCommand(part));

interface Check {
  readonly word: string;
  readonly subject: string;
  readonly lead: string;
  readonly index: number;
  /** The sentences kept under the run line, whole: the words around the command (each repeat of the command adds its own). */
  readonly details: string[];
  proves: string[];
  /** The line must be written again: it was not in the form (a command alone, a box, a loose `proves`, no bullet). */
  touched: boolean;
  /** The goals were written loosely (`- proves G1`, `and`): the line says so in the history once it is put right. */
  readonly loose: boolean;
}

/** The check a line of `Built check` is, or `undefined` when it is not one without a guess. */
const checkOf = (line: SpecLocatedLine): Check | undefined => {
  const boxed = BOX.test(line.body);
  const body = line.body.replace(BOX, '').trim();
  const lead = line.kind === 'item' ? line.lead.replace(BOX, '') : `${/^\s*/u.exec(line.source)?.[0] ?? ''}- `;
  const written = CHECK_LINE.exec(body);
  const rest = written?.[2] ?? body;
  const proved = splitProves(rest);
  const subject = (proved?.head ?? rest).trim();
  const proves = proved === null ? [] : [...new Set(proved.goals.match(/G[0-9]+/gu) ?? [])];
  const loose = proved !== null && !STRICT_PROVES.test(rest);
  const base = { lead, index: line.index, proves, loose, details: [] as string[] };
  if (written?.[1] !== undefined) {
    // `run: <words> \`cmd\` <words>`: a shell RUNS what stands in ticks, so only the closed list of words may stand around ONE command.
    if (written[1].toLowerCase() === 'run' && subject.includes('`') && !WHOLE_TICKS.test(subject))
      return sentenceAround(subject, base, body);
    return { ...base, word: written[1], subject, touched: boxed || loose || line.kind === 'prose' };
  }
  if (subject !== '' && (isMarked(WHOLE_TICKS.exec(subject)?.[1] ?? '') || isCommand(subject)))
    return { ...base, word: 'run', subject, touched: true };
  // Exactly one command in ticks with words around it: the command is the check, the sentence stays under it, whole.
  // A sentence that says no (`never run ... here`, `... without ...`) before the ticks is not a command: nobody can tell what it asks.
  return sentenceAround(subject, base, body);
};

/** A line with exactly ONE command in ticks and nothing but the closed list of words around it: the command is the check, the sentence stays under it. */
const sentenceAround = (
  subject: string,
  base: Omit<Check, 'word' | 'subject' | 'touched'>,
  body: string,
): Check | undefined => {
  const spans = [...subject.matchAll(/`([^`]+)`/gu)];
  const only = spans.length === 1 ? spans[0]?.[1] : undefined;
  if (only === undefined || !isMarked(only)) return undefined;
  const before = subject.slice(0, subject.indexOf(`\`${only}\``));
  const after = subject.slice(before.length + only.length + 2);
  if (SAYS_NO.test(before) || !aroundIsClosed(`${before} ${after}`)) return undefined;
  return { ...base, word: 'run', subject: `\`${only}\``, touched: true, details: [body] };
};

/** One code block under `Built check` that is only commands, when the section holds no other check: a run line each. */
const fencedChecks = (
  markdown: string,
  guess: boolean,
): { readonly checks: Check[]; readonly drop: readonly number[] } | undefined => {
  const scanned = specSectionScan(markdown, 'Built check') ?? [];
  const delimiters = scanned.filter(line => line.delimiter);
  const content = scanned.filter(line => line.fenced && !line.delimiter && line.text.trim() !== '');
  if (delimiters.length !== 2 || content.length === 0) return undefined;
  const commands = content.map(line => line.text.trim().replace(/^\$\s+/u, ''));
  if (!commands.every(command => (guess ? true : isMarked(command)))) return undefined;
  const checks: Check[] = content.map((line, at) => ({
    word: 'run',
    subject: commands[at] ?? '',
    lead: '- ',
    index: line.index,
    details: [],
    proves: [],
    touched: true,
    loose: false,
  }));
  return { checks, drop: delimiters.map(line => line.index) };
};

/** The plan with its goals numbered and its checks in the form; `markdown` unchanged when there was nothing to put right. */
export const shapeMakeSpec = (markdown: string, options: ShapeOptions = {}): ShapedSpec => {
  // A run of spaces this long is refused by the reader and by the write: no pattern here ever sees it.
  if (LONG_SPACE_RUN.test(markdown)) return { markdown, changes: [] };
  const edits = new Map<number, readonly string[]>();
  const changes: string[] = [];

  // A line directly under an item (no empty line between) that starts with a small letter is the rest of it, as markdown shows it: it gets
  // the indent the reader needs, never a word changed. Anything else (a capital, a goal id, a command, a line after an empty line) is a
  // line of its own. `own` says a line of the section that is a thing of its own (a check) and so never a continuation.
  const wrapped = new Set<number>();
  const continued = (
    lines: readonly SpecLocatedLine[],
    own: (line: SpecLocatedLine) => boolean = () => false,
  ): void => {
    let before: SpecLocatedLine | undefined;
    let width = 0;
    for (const line of lines) {
      if (line.kind === 'item') width = line.lead.length;
      const under =
        before !== undefined &&
        before.index + 1 === line.index &&
        (before.kind !== 'prose' || wrapped.has(before.index));
      if (line.kind === 'prose' && !line.commented && under && width > 0 && /^[a-z]/u.test(line.body) && !own(line)) {
        wrapped.add(line.index);
        edits.set(line.index, [`${' '.repeat(width)}${line.body}`]);
      }
      before = line;
    }
  };

  // `Done when`: every top-level item starts with its goal id.
  const goalLines = specSectionLocated(markdown, 'Done when') ?? [];
  continued(goalLines);
  const bodyOf = (line: SpecLocatedLine): string => line.body.replace(BOX, '').trim();
  const leadOf = (line: SpecLocatedLine): string =>
    line.kind === 'item' ? line.lead.replace(BOX, '') : `${/^\s*/u.exec(line.source)?.[0] ?? ''}- `;
  // A goal written without its bullet (`G1: a`) holds its id as well: the next goal is numbered after it.
  const topItems = goalLines.filter(
    line =>
      ((line.kind === 'item' && line.top) ||
        (line.kind === 'prose' && !wrapped.has(line.index) && GOAL_LEAD.test(tickedInside(bodyOf(line))))) &&
      bodyOf(line) !== '',
  );
  // A goal written without its bullet (`G1: a` on a line of its own) is a goal; a bullet is form. A sentence is one only by guess.
  const items = goalLines.filter(
    line =>
      !line.commented &&
      ((line.kind === 'item' && line.top) ||
        (line.kind === 'prose' &&
          !wrapped.has(line.index) &&
          (options.numberProse === true || GOAL_LEAD.test(tickedInside(bodyOf(line)))))) &&
      bodyOf(line) !== '',
  );
  // A goal whose line holds a comment is left as written, but its id is still counted.
  let highest = topItems.reduce((most, item) => Math.max(most, Number(ANY_GOAL_ID.exec(bodyOf(item))?.[1] ?? 0)), 0);
  const goals: string[] = topItems
    .filter(item => item.commented)
    .flatMap(item => GOAL_LEAD.exec(tickedInside(bodyOf(item)))?.slice(0, 1) ?? []);
  const numbered: string[] = [];
  const fromProse: string[] = [];
  const spelled: string[] = [];
  let bulleted = 0;
  let unboxed = false;
  let group: { index: number; id: string; lead: string; text: string } | undefined;
  for (const item of items) {
    const body = bodyOf(item);
    const lead = leadOf(item);
    const boxed = BOX.test(item.body);
    if (boxed) unboxed = true;
    const own = GOAL_LEAD.exec(tickedInside(body)) ?? GOAL_LEAD.exec(body);
    if (own !== null) {
      goals.push(own[0]);
      if (item.kind === 'prose') bulleted += 1;
      if (boxed || item.kind === 'prose') edits.set(item.index, [`${lead}${body}`]);
      group = undefined;
      continue;
    }
    if (item.kind === 'prose') {
      // A line that ends in a colon introduces the list under it: it is kept, as a comment, and is no goal.
      if (body.endsWith(':')) {
        edits.set(item.index, [`${/^\s*/u.exec(item.source)?.[0] ?? ''}<!-- ${body.replace(/-->/gu, '--&gt;')} -->`]);
        group = undefined;
        continue;
      }
      // The lines of one paragraph are one goal.
      if (group !== undefined && group.index + 1 === item.index) {
        group.text = `${group.text} ${body}`;
        edits.set(group.index, [`${group.lead}${group.id}: ${group.text}`]);
        edits.set(item.index, []);
        group.index = item.index;
        continue;
      }
    }
    const decorated = DECORATED_GOAL.exec(body);
    if (decorated?.[2] !== undefined && decorated[3] !== undefined) {
      edits.set(item.index, [`${lead}${decorated[2]}: ${decorated[3]}`]);
      goals.push(decorated[2]);
      spelled.push(decorated[2]);
      continue;
    }
    // Words that name a goal inside them (`make sure G2 still holds`): which goal this is cannot be told, so it is not numbered.
    if (/\bG[0-9]+\b/u.test(body)) continue;
    highest += 1;
    const id = `G${String(highest)}`;
    edits.set(item.index, [`${lead}${id}: ${body}`]);
    goals.push(id);
    numbered.push(id);
    group = item.kind === 'prose' ? { index: item.index, id, lead, text: body } : undefined;
    if (item.kind === 'prose') fromProse.push(id);
  }
  if (bulleted > 0) changes.push(`added the bullet to ${String(bulleted)} goal line(s) written without one`);
  if (spelled.length > 0) changes.push(`wrote the goal ids of ${spelled.join(', ')} as \`G1: ...\``);
  if (numbered.length > 0) changes.push(`gave the goals without an id their ids: ${numbered.join(', ')}`);
  if (unboxed) changes.push('took the check boxes off the goals and checks (a box is form, not words)');

  // `Built check`: every check a `run:` or `check:` line, a repeated one merged, and a check that names no goal proving them all.
  const found = specSectionLocated(markdown, 'Built check') ?? [];
  continued(found, line => checkOf(line) !== undefined);
  const checks: Check[] = [];
  for (const line of found) {
    if (line.commented || line.kind === 'detail' || (line.kind === 'item' && !line.top) || wrapped.has(line.index))
      continue;
    const check = checkOf(line);
    if (check === undefined) continue;
    checks.push(check);
    if (check.touched && !CHECK_LINE.test(line.body.replace(BOX, '').trim()))
      changes.push(`wrote \`run:\` before the command ${check.subject}`);
    else if (check.loose) changes.push(`wrote the goals of the check ${check.subject} as (proves ...)`);
  }
  if (checks.length === 0) {
    const fenced = fencedChecks(markdown, options.numberProse === true);
    if (fenced !== undefined) {
      checks.push(...fenced.checks);
      for (const at of fenced.drop) edits.set(at, []);
      changes.push(
        `wrote the commands of the code block under \`Built check\` as run lines: ${fenced.checks.map(check => check.subject).join(', ')}`,
      );
    }
  }
  const seen = new Map<string, Check>();
  const kept: Check[] = [];
  for (const check of checks) {
    // The same command with and without ticks is one check (the reader names it by what is inside the ticks).
    const key = `${check.word.toLowerCase()}\u0000${tickedInside(check.subject).trim()}`;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, check);
      kept.push(check);
      continue;
    }
    for (const id of check.proves) if (!first.proves.includes(id)) first.proves.push(id);
    // The sentence around the repeat stays too: under the kept line, no word lost.
    first.details.push(...check.details);
    first.touched = true;
    edits.set(check.index, []);
    changes.push(`merged the check ${check.subject}, listed twice, into one line`);
  }
  const ordered = [...new Set(goals)].sort((left, right) => Number(left.slice(1)) - Number(right.slice(1)));
  if (goals.length > 0 && kept.length > 0 && kept.every(check => check.proves.length === 0)) {
    for (const check of kept) {
      check.proves = ordered;
      check.touched = true;
    }
    changes.push('named every goal as proved by every check (no check named a goal)');
  }
  // A sentence made a goal by guess is tied to no command: every check proves it, as a goal no check names does.
  for (const check of kept)
    for (const id of fromProse)
      if (!check.proves.includes(id)) {
        check.proves.push(id);
        check.touched = true;
      }
  for (const check of kept) {
    if (!check.touched) continue;
    const proves = check.proves.length === 0 ? '' : ` (proves ${check.proves.join(', ')})`;
    const line = `${check.lead}${check.word}: ${check.subject}${proves}`;
    edits.set(check.index, [line, ...check.details.map(detail => `${' '.repeat(check.lead.length)}${detail}`)]);
  }
  if (kept.some(check => check.details.length > 0))
    changes.push('kept the sentence around a command under its run line');

  if (wrapped.size > 0)
    changes.push(`indented ${String(wrapped.size)} line(s) that continue the item above (no word changed)`);
  if (edits.size === 0) return { markdown, changes: [] };
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdown.split(/\r?\n/u).flatMap((line, at) => edits.get(at) ?? [line]);
  return { markdown: lines.join(eol), changes };
};

/** The words of one section as the document holds them, under its heading, with the blank edges cut. */
const sectionBlock = (markdown: string, name: string, heading: string): string => {
  const lines = (specSectionScan(markdown, name) ?? []).map(line => line.source);
  while (lines.length > 0 && lines[0]?.trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop();
  return [heading, ...lines].join('\n');
};

/**
 * The two sections as the Board would write them with the one guess it can make (a sentence among the goals is a goal), or `undefined`
 * when the rounds could still not read them (a check with no command in it: only the lead knows it). Copied over the two sections as
 * they are, they are read: the refusal's lines to copy always pass.
 */
export const copyBlock = (markdown: string): string | undefined => {
  const guessed = shapeMakeSpec(markdown, { numberProse: true }).markdown;
  if (!readMakeSpec(guessed).ok) return undefined;
  return `${sectionBlock(guessed, 'Done when', '## Done when')}\n\n${sectionBlock(guessed, 'Built check', '## Built check')}`;
};

export interface ReadyForRounds {
  /** The text to store: the plan in the form. */
  readonly markdown: string;
  readonly changes: readonly string[];
  /** A sentence of its own for the history: what `fy round start` will need (empty when nothing). */
  readonly after?: string;
  /** Why the rounds still could not read it (every fault at once, with the lines to copy), or `undefined` when they can. */
  readonly refusal: string | undefined;
}

/** The commands in a code block under `Built check`, named, so the lead sees which ones to write as run lines. */
const fenceNote = (markdown: string): string => {
  const lines = (specSectionScan(markdown, 'Built check') ?? [])
    .filter(line => line.fenced && !line.delimiter && line.text.trim() !== '')
    .map(line => line.text.trim());
  return lines.length === 0
    ? ''
    : `\nThe code block under \`Built check\` is an example and is never run; as run lines: ${lines
        .slice(0, 5)
        .map(command => `- run: ${command}`)
        .join(' ')}`;
};

/** What the project can say about where CI runs: its GitHub repository (`owner/name`), `null` when it names none, `undefined` when it was not asked. */
export interface ReadyOptions {
  readonly repository?: string | null | undefined;
}

/** What a `check:` line needs and the project cannot give: the rounds read it from CI, which only a GitHub repository has. */
export const CI_CHECK_WITHOUT_REPOSITORY =
  "a `check:` line names a CI check, and the Board finds no GitHub repository for this project's folder (its origin names none, or it could not be read now), so no CI runs for it. An independent review is done by the rounds: leave that line out. For a test you can run, write `- run: <command> (proves G1)`";

/** The CI checks a plan names (its `check:` lines), read from the section itself, whatever else is wrong with the plan. */
export const ciChecksOf = (markdown: string): readonly string[] =>
  (LONG_SPACE_RUN.test(markdown) ? [] : (specSectionLocated(markdown, 'Built check') ?? [])).flatMap(line => {
    if (line.kind !== 'item' || !line.top || line.commented) return [];
    const found = CHECK_LINE.exec(line.body.replace(BOX, '').trim());
    return found?.[1]?.toLowerCase() === 'check' && found[2] !== undefined
      ? [found[2].replace(/\s*\(\s*proves[^)]*\)\s*$/iu, '')]
      : [];
  });

/** A make plan put in the form, and what is still wrong with it after that. */
export const readyForRounds = (markdown: string, options: ReadyOptions = {}): ReadyForRounds => {
  if (LONG_SPACE_RUN.test(markdown)) return { markdown, changes: [], after: '', refusal: LONG_SPACE_RUN_SENTENCE };
  const shaped = shapeMakeSpec(markdown);
  // A plan that names CI checks needs a place where they run. What the project can say is known now, so it is said now, with every other fault.
  const ci = ciChecksOf(shaped.markdown);
  const refusal = roundSpecRefusal(
    shaped.markdown,
    ci.length > 0 && options.repository === null ? [CI_CHECK_WITHOUT_REPOSITORY] : [],
  );
  if (refusal === undefined) {
    const after =
      ci.length > 0 && typeof options.repository === 'string'
        ? `The plan names CI checks (${ci.join(', ')}): \`fy round start\` needs --repo ${options.repository} and --branch <the branch they run on>.`
        : '';
    return { ...shaped, after, refusal: undefined };
  }
  // With a CI check the project cannot run, the lines to copy would carry that check back: no block, the answer names the line to change.
  const block = ci.length > 0 && options.repository === null ? undefined : copyBlock(markdown);
  // The sentence about the command is said only when the checks are at fault; a tool the Board does not know, in a code block, is a guess.
  const read = readMakeSpec(shaped.markdown);
  const checksAtFault = !read.ok && read.error.some(problem => /Built check|no check proves/u.test(problem));
  const guessedFence = fencedChecks(markdown, false) === undefined && fencedChecks(markdown, true) !== undefined;
  const guess = guessedFence
    ? '\nThe code block under `Built check` was taken as commands: if these are not commands, write the command that shows each goal.'
    : '';
  return {
    ...shaped,
    refusal:
      block === undefined
        ? `${refusal}${checksAtFault ? `\nWrite each check as \`- run: <the command that shows it>\`: only you know the command. Leave the \`(proves ...)\` off and every check proves every goal.${fenceNote(markdown)}` : ''}`
        : `${refusal}${guess}\n${COMMAND_STARTS_LINE}\nCopy these two sections over the ones in your plan (the rounds read them as they are):\n${block}`,
  };
};
