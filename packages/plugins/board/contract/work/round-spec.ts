/**
 * WHAT THE ROUND RUNNER READS OF A MAKE SPEC (E10). A make task's spec is Markdown; the runner needs exactly two of its sections
 * as DATA, and refuses to start rounds when it cannot read them (a task whose checks nobody can read proves nothing):
 *
 *  - `## Done when`: the goals. A goal is a list item that starts with its id (`G1`, `G2`, ...): `- G1: the refusal writes no row`.
 *    A top-level list item that is NOT a goal, or a line of prose, is refused, never skipped (a dropped criterion is one
 *    nobody proves); an indented item or line is a detail of the goal above it UNLESS it starts like a goal or a command (see
 *    THE ONE TOTAL RULE below). "Top level" is the smallest indent among the section's items, so a list indented as a whole
 *    still has its goals at the top. Fail-safe: a misplaced goal is never read, never dropped.
 *  - `## Built check`: what says the work is built. One item per line, in one of two forms, each optionally ending in
 *    `(proves G1, G2)` to name the goals it proves:
 *      `- run: bun test packages/x`            a command the RUNNER runs on the head (as the lead, see `checkpoint.ts`);
 *      `- check: unit (proves G3)`             a CI check by the name it reports under (read by sha from Pulls).
 *    Only top-level items are checks (an indented one is a detail, unless it starts with `run:` or `check:`, which is
 *    refused with a sentence), a line of prose is refused, and nothing inside a code fence is ever a check.
 *  - THE ONE TOTAL RULE, over EVERY line of both sections (the Board's reader returns the indented continuation lines too, so
 *    none is skipped before the rule): normalise the line (leading space, bullets, numbers, task-list boxes, quotes, ticks and
 *    emphasis stripped); if it then starts like a goal (`G3: ...`) or a command (`run: ...`, `check: ...`), in any case, and the
 *    line is not itself a top-level item, it is refused with a sentence naming it.
 *    A goal is proved on a commit when EVERY check naming it passed on that commit. A goal no check names could never be
 *    proved, so it is refused here, not discovered after five rounds.
 *
 * Pure: it reads the text and says what it holds or what is wrong, in sentences a lead can act on. Sections and their lists are read by the Board's
 * own spec reader (`specSectionList`), so a heading inside a code block or a comment is never one here either.
 *
 * ONE READER, in the Board's contract: the round runner (Loops) reads a spec with these functions, and the Board asks the same ones when a
 * make spec is written (`roundSpecRefusal`), so a plan the rounds would refuse never reaches the owner for a yes.
 */
import { COMMAND_STARTS_LINE, specSectionList, type SpecList } from './spec.ts';
import { err, ok, type Result } from '@ferretry/std';

/** Goal ids as the spec names them. */
export const GOAL_ID = /^G[0-9]{1,3}$/u;
const MAX_GOALS = 50;
const MAX_CHECKS = 30;
const MAX_COMMAND = 2000;
const MAX_CHECK_NAME = 200;

export interface SpecGoal {
  readonly id: string;
  readonly text: string;
}

/** A command the runner runs, or a CI check it reads; `proves` are the goal ids it settles. */
export type BuiltCheck =
  | { readonly kind: 'run'; readonly command: string; readonly proves: readonly string[] }
  | { readonly kind: 'check'; readonly name: string; readonly proves: readonly string[] };

export interface MakeSpecChecks {
  readonly goals: readonly SpecGoal[];
  readonly checks: readonly BuiltCheck[];
}

/** The namespaces a check is judged under: what the runner ran here, and what CI reported. A name in one is never one in the other. */
export const LOCAL_NAMESPACE = 'local:';
export const CI_NAMESPACE = 'ci:';

/** The name a check is judged under: `local:<command>` for a command the runner runs, `ci:<name>` for a CI check. They never collide. */
export const checkName = (check: BuiltCheck): string =>
  check.kind === 'run' ? `${LOCAL_NAMESPACE}${check.command}` : `${CI_NAMESPACE}${check.name}`;

const GOAL = /^(G[0-9]+)\b[\s:.)—–-]*(.*)$/u;
/** An indented item that STARTS like a goal or a command is a misplaced one: it is refused, never kept as a detail and never dropped. */
const STARTS_LIKE_GOAL = /^G[0-9]+(?![a-z0-9])/iu;
const STARTS_LIKE_CHECK = /^(?:run|check)[`*_~]*\s*:/iu;
/** What a markdown line may lead with before its words: space, a bullet or number, a task-list box, a quote, backticks, emphasis. */
const LEADING_DECOR = /^(?:\s+|[-*+]\s+|[0-9]{1,9}[.)]\s+|\[[ xX]\]\s*|[`*_~>]+)/u;

/** A line as its words read: every leading marker, box, quote, tick and emphasis mark stripped, until none is left. */
const wordsOf = (line: string): string => {
  let out = line;
  for (;;) {
    const next = out.replace(LEADING_DECOR, '');
    if (next === out) return out;
    out = next;
  }
};

/**
 * THE ONE TOTAL RULE over EVERY line of a section (the Board's reader hands back the continuation lines too, so nothing is skipped
 * before this): a line that is NOT itself a top-level item and whose words (see `wordsOf`) start like a goal (`G2: ...`) or a
 * command (`run: ...`, `check: ...`) is a misplaced criterion. It is refused with a sentence naming the line, never kept as a
 * detail of the item above and never dropped: a dropped criterion is one nobody proves.
 */
const misplaced = (section: string, list: SpecList): readonly string[] =>
  [...list.items.filter(item => !item.top).map(item => item.text), ...list.details].flatMap(line => {
    const words = wordsOf(line);
    const goal = STARTS_LIKE_GOAL.exec(words)?.[0];
    if (goal !== undefined)
      return [
        `${goal} is indented under another item in \`${section}\`: put it at the top level, not: ${line.slice(0, 120)}`,
      ];
    return STARTS_LIKE_CHECK.test(words)
      ? [
          `a command is indented under another item in \`${section}\`: put it at the top level, not: ${line.slice(0, 120)}`,
        ]
      : [];
  });
const PROVES = /^(.*?)\s*\(\s*proves\s+(G[0-9]+(?:\s*,\s*G[0-9]+)*)\s*\)\s*$/iu;
const CONTROL = new RegExp('[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u2028\\u2029]', 'u');

/**
 * A value written between one pair of backticks reads as what is inside them. A CI check name keeps them EXACTLY (``lint `` names
 * the check `lint `, which GitHub treats as another check than `lint`); a command or a goal is read trimmed.
 */
/** A run of this many spaces or tabs in a plan is refused before any pattern reads a line: no real plan holds even eight in a row. */
export const LONG_SPACE_RUN = /[^\S\n]{201}/u;
export const LONG_SPACE_RUN_SENTENCE = 'a line holds more than 200 spaces or tabs in a row: take them out';

const unticked = (value: string, exact = false): string => {
  const match = /^`([^`]+)`$/u.exec(value);
  return match?.[1] === undefined ? value : exact ? match[1] : match[1].trim();
};

/** True when the section holds a list item or a line of prose (a fence of examples alone says nothing). */
const said = (list: SpecList | undefined): list is SpecList =>
  list !== undefined && (list.items.length > 0 || list.prose.length > 0);

const readGoals = (list: SpecList | undefined, problems: string[]): readonly SpecGoal[] => {
  if (!said(list)) {
    problems.push(
      list === undefined
        ? 'the spec has no `Done when` section with goals (`- G1: ...`)'
        : '`Done when` holds no goal line (a code block or a comment is not read): write each goal as `- G1: ...`',
    );
    return [];
  }
  const goals: SpecGoal[] = [];
  problems.push(...misplaced('Done when', list));
  for (const item of list.items) {
    if (!item.top) continue;
    const goal = GOAL.exec(unticked(item.text));
    if (goal?.[1] === undefined || !GOAL_ID.test(goal[1])) {
      problems.push(
        `a \`Done when\` item is not a goal: start it with its id, like \`- G1: ...\`, not: ${item.text.slice(0, 120)}`,
      );
      continue;
    }
    if (goals.some(known => known.id === goal[1])) problems.push(`goal ${goal[1]} is listed twice in \`Done when\``);
    else goals.push({ id: goal[1], text: (goal[2] ?? '').trim() });
  }
  for (const line of list.prose)
    problems.push(
      `a \`Done when\` line is not a goal: write it as an item starting with its id, like \`- G1: ...\`, not: ${line.slice(0, 120)}`,
    );
  if (goals.length === 0) problems.push('`Done when` names no goal: start each goal with its id, like `- G1: ...`');
  if (goals.length > MAX_GOALS)
    problems.push(`\`Done when\` has ${String(goals.length)} goals; at most ${String(MAX_GOALS)}`);
  return goals;
};

const readChecks = (list: SpecList | undefined, problems: string[]): readonly BuiltCheck[] => {
  if (!said(list)) {
    problems.push(
      list === undefined
        ? 'the spec has no `Built check` section (`- run: <command>` or `- check: <name>`)'
        : '`Built check` holds no check line (a command in a code block is an example and is never run): write each as `- run: <command> (proves G1)`',
    );
    return [];
  }
  const checks: BuiltCheck[] = [];
  problems.push(...misplaced('Built check', list));
  const lines = [
    ...list.items.filter(item => item.top).map(item => ({ text: item.text, item: true })),
    ...list.prose.map(text => ({ text, item: false })),
  ];
  for (const line of lines) {
    const body = line.item ? /^(run|check)\s*:\s*(.*\S)$/iu.exec(line.text) : null;
    if (body?.[1] === undefined || body[2] === undefined) {
      problems.push(
        `a \`Built check\` line must be \`- run: <command>\` or \`- check: <name>\`, not: ${line.text.slice(0, 120)} (write \`- run:\` before the command: only that form is a command)`,
      );
      continue;
    }
    const proved = PROVES.exec(body[2]);
    const kind = body[1].toLowerCase() === 'run' ? 'run' : 'check';
    const subject = unticked((proved?.[1] ?? body[2]).trim(), kind === 'check');
    const proves = proved?.[2] === undefined ? [] : [...new Set(proved[2].split(',').map(id => id.trim()))];
    if (subject.trim() === '' || CONTROL.test(subject)) {
      problems.push(`a \`${kind}:\` line in \`Built check\` is blank or holds a control character`);
      continue;
    }
    if (kind === 'run' && subject.includes('`')) {
      // A shell RUNS what stands in ticks: ticks around only a part of the command, or words after the command, are a sentence, not a command.
      problems.push(
        `a \`run:\` line in \`Built check\` holds ticks around only a part of the command: write the command alone, or all of it in one pair of ticks: ${line.text.slice(0, 120)}`,
      );
      continue;
    }
    if (kind === 'run' && subject.length > MAX_COMMAND) {
      problems.push(`a command in \`Built check\` is longer than ${String(MAX_COMMAND)} characters`);
      continue;
    }
    if (kind === 'check' && subject.length > MAX_CHECK_NAME) {
      problems.push(`a check name in \`Built check\` is longer than ${String(MAX_CHECK_NAME)} characters`);
      continue;
    }
    const check: BuiltCheck = kind === 'run' ? { kind, command: subject, proves } : { kind, name: subject, proves };
    if (checks.some(known => checkName(known) === checkName(check)))
      problems.push(`\`${checkName(check)}\` is listed twice in \`Built check\``);
    else checks.push(check);
  }
  if (checks.length === 0) problems.push('`Built check` names no check to run or read');
  if (checks.length > MAX_CHECKS)
    problems.push(`\`Built check\` has ${String(checks.length)} checks; at most ${String(MAX_CHECKS)}`);
  return checks;
};

/** The goals and the checks of a make spec, or EVERY thing wrong with them (so a lead fixes the spec once). */
export const readMakeSpec = (markdown: string): Result<MakeSpecChecks, readonly string[]> => {
  if (LONG_SPACE_RUN.test(markdown)) return err([LONG_SPACE_RUN_SENTENCE]);
  const problems: string[] = [];
  const goals = readGoals(specSectionList(markdown, 'Done when'), problems);
  const checks = readChecks(specSectionList(markdown, 'Built check'), problems);
  const known = new Set(goals.map(goal => goal.id));
  for (const check of checks)
    for (const id of check.proves)
      if (!known.has(id)) problems.push(`\`${checkName(check)}\` proves ${id}, which \`Done when\` does not list`);
  for (const goal of goals)
    if (!checks.some(check => check.proves.includes(goal.id)))
      problems.push(`no check proves ${goal.id}: add \`(proves ${goal.id})\` to the check that shows it`);
  return problems.length === 0 ? ok({ goals, checks }) : err(problems);
};

/** The right form, shown with every refusal and in the template: two sections, a goal with its id, a check that names the goal it proves. */
export const ROUND_SPEC_EXAMPLE = [
  '## Done when',
  '',
  '- G1: what is true when it is done',
  '',
  '## Built check',
  '',
  '- run: bun test packages/x (proves G1)',
  '',
  COMMAND_STARTS_LINE,
].join('\n');

/**
 * Whether the round runner could read this make spec, and if not, EVERYTHING wrong with it in one answer: each sentence once (a line that
 * repeats a fault says it once), then the right form. `undefined` when it reads. The runner and the Board both call {@link readMakeSpec},
 * so they cannot give two answers for one text.
 */
export const roundSpecRefusal = (markdown: string, more: readonly string[] = []): string | undefined => {
  const read = readMakeSpec(markdown);
  const problems = [...new Set([...(read.ok ? [] : read.error), ...more])];
  if (problems.length === 0) return undefined;
  return `the rounds could not read this spec, so it is not stored: ${problems.join('; ')}. Example (only the form, not part of this plan):\n${ROUND_SPEC_EXAMPLE}`;
};
