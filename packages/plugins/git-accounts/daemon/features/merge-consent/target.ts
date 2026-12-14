/**
 * Which merge a `gh` argv is. Pure: argv in, an act out, so the gate decides on exactly what would run.
 *
 * Three acts are a merge (a ferret needs consent for each):
 * - `gh pr merge <number|url|branch>` (and `--auto`, which merges later);
 * - `gh api -X PUT repos/o/r/pulls/N/merge` (a method that writes: `PUT`/`POST`, or any `-f` field with no `-X`);
 * - `gh api -X POST repos/o/r/merges` (one branch into another, with no pull request to look at).
 * `gh pr merge --disable-auto` ends an auto-merge; it merges nothing, so it is not an act here.
 */

export type MergeAct =
  | {
      readonly kind: 'pr';
      /** What names the pull request: its number, its address, or a branch. `undefined`: the argv names none. */
      readonly selector: string | undefined;
      readonly repo: string | undefined;
      readonly auto: boolean;
      readonly admin: boolean;
      /** The value of `--match-head-commit`, when given. */
      readonly matchHead: string | undefined;
    }
  | { readonly kind: 'api'; readonly repo: string; readonly number: number }
  | { readonly kind: 'branches' };

/** `pr merge`'s flags that take a value in the next argument. */
const VALUED = new Set([
  '-R',
  '--repo',
  '-b',
  '--body',
  '-t',
  '--subject',
  '-A',
  '--author-email',
  '--match-head-commit',
]);
const PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]{0,9})(?:[/?#].*)?$/u;
const REPO = /^(?:github\.com\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u;
const MERGE_ENDPOINT =
  /^(?:https:\/\/api\.github\.com)?\/?repos\/([^/?]+)\/([^/?]+)\/pulls\/([1-9][0-9]{0,9})\/merge(?:\?.*)?$/u;
const BRANCHES_ENDPOINT = /^(?:https:\/\/api\.github\.com)?\/?repos\/[^/?]+\/[^/?]+\/merges(?:\?.*)?$/u;

const repoName = (text: string | undefined): string | undefined => {
  const match = text === undefined ? null : REPO.exec(text);
  return match === null || match === undefined ? undefined : `${match[1] as string}/${match[2] as string}`;
};

function prMerge(argv: readonly string[]): MergeAct | undefined {
  let selector: string | undefined;
  let repo: string | undefined;
  let auto = false;
  let admin = false;
  let matchHead: string | undefined;
  for (let at = 2; at < argv.length; at += 1) {
    const arg = argv[at] as string;
    if (arg === '--disable-auto') return undefined;
    if (!arg.startsWith('-')) {
      selector ??= arg;
      continue;
    }
    const [name, inline] = arg.startsWith('--') ? (arg.split(/=(.*)/su, 2) as [string, string?]) : [arg, undefined];
    if (name === '--auto' || name === '-a') auto = true;
    if (name === '--admin') admin = true;
    const takesNext = inline === undefined && VALUED.has(name);
    if (takesNext) at += 1;
    const value = inline ?? (takesNext ? argv[at] : undefined);
    if (name === '-R' || name === '--repo') repo = repoName(value);
    if (name === '--match-head-commit') matchHead = value;
  }
  return { kind: 'pr', selector, repo, auto, admin, matchHead };
}

function apiMerge(argv: readonly string[]): MergeAct | undefined {
  let method: string | undefined;
  let fields = false;
  let endpoint: string | undefined;
  for (let at = 1; at < argv.length; at += 1) {
    const arg = argv[at] as string;
    if (arg.startsWith('-')) {
      const [name, inline] = arg.startsWith('--') ? (arg.split(/=(.*)/su, 2) as [string, string?]) : [arg, undefined];
      const valued =
        name === '-X' ||
        name === '--method' ||
        name === '-H' ||
        name === '--header' ||
        name === '-f' ||
        name === '--raw-field';
      const takesNext = inline === undefined && valued;
      if (takesNext) at += 1;
      const value = inline ?? (takesNext ? argv[at] : undefined);
      if (name === '-X' || name === '--method') method = value?.toUpperCase();
      if (name === '-f' || name === '--raw-field') fields = true;
      continue;
    }
    endpoint ??= arg;
  }
  if (endpoint === undefined) return undefined;
  // gh sends POST when a field is given and no method is; a bare GET only reads ("is it merged").
  const writes = method === 'PUT' || method === 'POST' || method === 'PATCH' || (method === undefined && fields);
  if (!writes) return undefined;
  const merge = MERGE_ENDPOINT.exec(endpoint);
  if (merge !== null)
    return { kind: 'api', repo: `${merge[1] as string}/${merge[2] as string}`, number: Number(merge[3]) };
  return BRANCHES_ENDPOINT.test(endpoint) ? { kind: 'branches' } : undefined;
}

/** The merge `argv` would make, or `undefined` when it is not one. */
export function mergeActOf(argv: readonly string[]): MergeAct | undefined {
  if (argv[0] === 'pr' && argv[1] === 'merge') return prMerge(argv);
  if (argv[0] === 'api') return apiMerge(argv);
  return undefined;
}

/** A pull request named by a number, or by its address (which also names the repository). */
export function pullOf(
  selector: string,
): { readonly number: number; readonly repo?: string } | { readonly branch: string } {
  if (/^[1-9][0-9]{0,9}$/u.test(selector)) return { number: Number(selector) };
  const url = PR_URL.exec(selector);
  if (url !== null) return { number: Number(url[3]), repo: `${url[1] as string}/${url[2] as string}` };
  return { branch: selector };
}
