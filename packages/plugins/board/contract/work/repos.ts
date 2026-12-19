/**
 * THE `Repos` SECTION OF A SPEC, READ (`work-model.md` "Spec", owner decision 17 Dec: "each task merges into the branch its
 * spec names under Repos; a stack merges bottom up").
 *
 * One line per repository: `<repo> into <branch>` names the branch the work merges into, and a plain `<repo>` line merges
 * into the project's integration branch (`base: null`). A line may sit in a list (`- repo into branch`). A spec written before
 * the `into` form has only plain lines, and they read as they always did.
 *
 * Pure and total: a section that holds a line it cannot read is REFUSED with a sentence naming the line, never half-read, so
 * a stack is never guessed from a typo. A spec with no `Repos` section (a tiny task needs none) names no repos.
 */
import { specSection } from './spec.ts';

/** One repository the work touches and the branch it merges into. */
export interface RepoLine {
  readonly repo: string;
  /** The branch named after `into`, or `null` for the project's integration branch. */
  readonly base: string | null;
}

export type ReposRead =
  | { readonly ok: true; readonly repos: readonly RepoLine[] }
  | { readonly ok: false; readonly problem: string };

/** The longest repo or branch word read: a git ref is far shorter, and a bound keeps a pasted paragraph from parsing. */
const MAX_WORD = 255;
const LIST_MARK = /^(?:[-*+]|[0-9]{1,9}[.)])[ \t]+/;
const LINE = /^(\S+)(?:[ \t]+into[ \t]+(\S+))?$/;
const REPO_WORD = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** Whether a word is a usable branch name: no leading dash or slash, no `..`, no `//`, no trailing slash, dot or `.lock`. */
export const isBranchName = (word: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(word) &&
  word.length <= MAX_WORD &&
  !word.includes('..') &&
  !word.includes('//') &&
  !word.endsWith('/') &&
  !word.endsWith('.') &&
  !word.endsWith('.lock');

const refusal = (line: string): string =>
  `the Repos line "${line.slice(0, 80)}" is not "<repo> into <branch>" or a plain "<repo>": write one repository per line, ` +
  'for example "ferretry/app into feature/base" or "ferretry/app"';

/** The repos a spec's `Repos` section names, or the sentence that says which line cannot be read. */
export const parseRepos = (markdown: string): ReposRead => {
  const text = specSection(markdown, 'Repos');
  if (text === undefined) return { ok: true, repos: [] };
  const repos: RepoLine[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(LIST_MARK, '').trim();
    if (line === '') continue;
    const match = LINE.exec(line);
    const repo = match?.[1];
    const base = match?.[2];
    if (repo === undefined || !REPO_WORD.test(repo) || repo.length > MAX_WORD)
      return { ok: false, problem: refusal(line) };
    if (base !== undefined && !isBranchName(base)) return { ok: false, problem: refusal(line) };
    repos.push({ repo, base: base ?? null });
  }
  return { ok: true, repos };
};

/** The sentence that refuses a spec whose `Repos` section cannot be read, or `null` when it can. The one check a spec save will call (E3 wires it; today the sweep reports it). */
export const reposProblem = (markdown: string): string | null => {
  const read = parseRepos(markdown);
  return read.ok ? null : read.problem;
};
