/**
 * WHAT THE ROUND RUNNER READS OF A MAKE SPEC (E10). A make task's spec is Markdown; the runner needs exactly two of its sections
 * as DATA, and refuses to start rounds when it cannot read them (a task whose checks nobody can read proves nothing):
 *
 *  - `## Done when`: the goals. A goal is a list item that starts with its id (`G1`, `G2`, ...): `- G1: the refusal writes no row`.
 *    A top-level list item that is NOT a goal is refused, never skipped (a dropped criterion is one nobody proves); an
 *    indented item is a detail of the goal above it.
 *  - `## Built check`: what says the work is built. One item per line, in one of two forms, each optionally ending in
 *    `(proves G1, G2)` to name the goals it proves:
 *      `- run: bun test packages/x`            a command the RUNNER runs on the head (as the lead, see `checkpoint.ts`);
 *      `- check: unit (proves G3)`             a CI check by the name it reports under (read by sha from Pulls).
 *    A goal is proved on a commit when EVERY check naming it passed on that commit. A goal no check names could never be
 *    proved, so it is refused here, not discovered after five rounds.
 *
 * Pure: it reads the text and says what it holds or what is wrong, in sentences a lead can act on. Sections are cut by the Board's
 * own spec reader (`specSection`), so a heading inside a code block or a comment is never one here either.
 */
import { specSection } from '@ferretry/plugin-board/contract';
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

const ITEM = /^\s*(?:[-*]|[0-9]+[.)])\s+(.*\S)\s*$/u;
const GOAL = /^(G[0-9]+)\b[\s:.)—–-]*(.*)$/u;
const PROVES = /^(.*?)\s*\(\s*proves\s+(G[0-9]+(?:\s*,\s*G[0-9]+)*)\s*\)\s*$/iu;
const CONTROL = new RegExp('[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u2028\\u2029]', 'u');

/**
 * A value written between one pair of backticks reads as what is inside them. A CI check name keeps them EXACTLY (``lint `` names
 * the check `lint `, which GitHub treats as another check than `lint`); a command or a goal is read trimmed.
 */
const unticked = (value: string, exact = false): string => {
  const match = /^`([^`]+)`$/u.exec(value);
  return match?.[1] === undefined ? value : exact ? match[1] : match[1].trim();
};

const readGoals = (text: string | undefined, problems: string[]): readonly SpecGoal[] => {
  if (text === undefined || text === '') {
    problems.push('the spec has no `Done when` section with goals (`- G1: ...`)');
    return [];
  }
  const goals: SpecGoal[] = [];
  for (const line of text.split('\n')) {
    const item = ITEM.exec(line)?.[1];
    if (item === undefined || /^\s/u.test(line)) continue;
    const goal = GOAL.exec(unticked(item));
    if (goal?.[1] === undefined || !GOAL_ID.test(goal[1])) {
      problems.push(
        `a \`Done when\` item is not a goal: start it with its id, like \`- G1: ...\`, not: ${item.slice(0, 120)}`,
      );
      continue;
    }
    if (goals.some(known => known.id === goal[1])) problems.push(`goal ${goal[1]} is listed twice in \`Done when\``);
    else goals.push({ id: goal[1], text: (goal[2] ?? '').trim() });
  }
  if (goals.length === 0) problems.push('`Done when` names no goal: start each goal with its id, like `- G1: ...`');
  if (goals.length > MAX_GOALS)
    problems.push(`\`Done when\` has ${String(goals.length)} goals; at most ${String(MAX_GOALS)}`);
  return goals;
};

const readChecks = (text: string | undefined, problems: string[]): readonly BuiltCheck[] => {
  if (text === undefined || text === '') {
    problems.push('the spec has no `Built check` section (`- run: <command>` or `- check: <name>`)');
    return [];
  }
  const checks: BuiltCheck[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const item = ITEM.exec(line)?.[1];
    const body = item === undefined ? undefined : /^(run|check)\s*:\s*(.*\S)$/iu.exec(item);
    if (body?.[1] === undefined || body[2] === undefined) {
      problems.push(
        `a \`Built check\` line must be \`- run: <command>\` or \`- check: <name>\`, not: ${line.trim().slice(0, 120)}`,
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
  const problems: string[] = [];
  const goals = readGoals(specSection(markdown, 'Done when'), problems);
  const checks = readChecks(specSection(markdown, 'Built check'), problems);
  const known = new Set(goals.map(goal => goal.id));
  for (const check of checks)
    for (const id of check.proves)
      if (!known.has(id)) problems.push(`\`${checkName(check)}\` proves ${id}, which \`Done when\` does not list`);
  for (const goal of goals)
    if (!checks.some(check => check.proves.includes(goal.id)))
      problems.push(`no check proves ${goal.id}: add \`(proves ${goal.id})\` to the check that shows it`);
  return problems.length === 0 ? ok({ goals, checks }) : err(problems);
};
