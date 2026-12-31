/** Classify on resources, then dispatch only constructed commands. */
import type { MergeMethod } from '../../../contract/index.ts';
import { mergeMutation, mergeShaped, SYNC_MERGE } from '../../lib/merge-shape.ts';
export type MergeAct =
  | {
      readonly kind: 'pr';
      readonly selector: string | undefined;
      readonly repo: string | undefined;
      readonly method: MergeMethod;
      readonly auto: boolean;
      readonly admin: boolean;
      readonly cancel: boolean;
      /** The head the caller says it reviewed (`--match-head-commit`); `undefined` when none, or an empty one. */
      readonly matchHead?: string;
    }
  | {
      readonly kind: 'api';
      readonly repo: string;
      readonly number: number;
      readonly method: MergeMethod;
      readonly sha?: string;
    }
  | { readonly kind: 'invalid' };
const invalid: MergeAct = { kind: 'invalid' };
const repoOf = (s: string): string | undefined =>
  /^(?:github\.com\/)?[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/iu.test(s)
    ? s.replace(/^github\.com\//iu, '').toLowerCase()
    : undefined;
const numberOf = (s: string): number | undefined =>
  /^0*[1-9][0-9]*$/u.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : undefined;
function prMerge(argv: readonly string[]): MergeAct {
  let selector: string | undefined, repo: string | undefined, matchHead: string | undefined;
  let method: MergeMethod = 'squash';
  let auto = false,
    admin = false,
    cancel = false;
  const seen = new Set<string>();
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (!arg.startsWith('-')) {
      if (selector !== undefined) return invalid;
      selector = arg;
      continue;
    }
    const [raw, inline] = arg.split(/=(.*)/su, 2);
    const name =
      (
        { '-R': '--repo', '-s': '--squash', '-m': '--merge', '-r': '--rebase', '-a': '--auto' } as Record<
          string,
          string
        >
      )[raw as string] ?? (raw as string);
    if (seen.has(name)) return invalid;
    seen.add(name);
    if (name === '--repo' || name === '--match-head-commit') {
      const value = inline ?? argv[++at];
      if (value === undefined || value.startsWith('-')) return invalid;
      if (name === '--repo') {
        repo = repoOf(value);
        if (repo === undefined) return invalid;
      } else if (value !== '') matchHead = value;
      continue;
    }
    if (inline !== undefined) return invalid;
    if (name === '--merge' || name === '--squash' || name === '--rebase') {
      if (['--merge', '--squash', '--rebase'].filter(key => seen.has(key)).length !== 1) return invalid;
      method = name.slice(2) as MergeMethod;
    } else if (name === '--auto') auto = true;
    else if (name === '--admin') admin = true;
    else if (name === '--disable-auto') cancel = true;
    else return invalid;
  }
  if (cancel && [...seen].some(name => name !== '--repo' && name !== '--disable-auto')) return invalid;
  return {
    kind: 'pr',
    selector,
    repo,
    method,
    auto,
    admin,
    cancel,
    ...(matchHead === undefined ? {} : { matchHead }),
  };
}
function apiMerge(argv: readonly string[]): MergeAct | undefined {
  let method: string | undefined, endpoint: string | undefined;
  let bad = false,
    hasFields = false;
  const fields = new Map<string, string>();
  for (let at = 1; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (!arg.startsWith('-')) {
      if (endpoint !== undefined) bad = true;
      endpoint ??= arg;
      continue;
    }
    const [raw, inline] = arg.split(/=(.*)/su, 2);
    const name = raw as string;
    if (['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input'].includes(name)) {
      const value = inline ?? argv[++at];
      if (value === undefined) {
        bad = true;
        continue;
      }
      if (name === '-X' || name === '--method') {
        if (method !== undefined) bad = true;
        method = value.toUpperCase();
      } else if (name === '-f' || name === '--raw-field') {
        hasFields = true;
        const pair = /^([^=]+)=(.*)$/su.exec(value);
        if (pair === null || fields.has(pair[1] as string)) bad = true;
        else fields.set(pair[1] as string, pair[2] as string);
      } else {
        bad = true;
        if (['-F', '--field', '--input'].includes(name)) hasFields = true;
      }
    } else bad = true;
  }
  const resource = (endpoint ?? '').replace(/^https:\/\/api\.github\.com\//iu, '').replace(/^\//u, '');
  if (resource.split('?')[0]?.toLowerCase() === 'graphql' && argv.some(arg => mergeMutation(arg))) return invalid;
  if ((method ?? (hasFields ? 'POST' : 'GET')) === 'GET') return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(resource).split('?')[0] ?? '';
  } catch {
    return invalid;
  }
  if (!mergeShaped(decoded)) return undefined;
  const match = SYNC_MERGE.exec(resource);
  if (bad || method !== 'PUT' || match === null) return invalid;
  const number = numberOf(match[3] as string),
    mergeMethod = fields.get('merge_method') ?? 'squash',
    sha = fields.get('sha');
  if (
    number === undefined ||
    !['merge', 'squash', 'rebase'].includes(mergeMethod) ||
    [...fields.keys()].some(key => key !== 'merge_method' && key !== 'sha')
  )
    return invalid;
  if (sha !== undefined && !/^[0-9a-f]{40,64}$/u.test(sha)) return invalid;
  return {
    kind: 'api',
    repo: `${match[1]}/${match[2]}`.toLowerCase(),
    number,
    method: mergeMethod as MergeMethod,
    ...(sha === undefined ? {} : { sha }),
  };
}
export function mergeActOf(argv: readonly string[]): MergeAct | undefined {
  if (argv[0] === 'pr' && argv[1] === 'merge') return prMerge(argv);
  if (argv[0] === 'api') return apiMerge(argv);
  return undefined;
}
export function pullOf(
  selector: string,
): { readonly number: number; readonly repo?: string } | { readonly branch: string } {
  const number = numberOf(selector);
  if (number !== undefined) return { number };
  const url = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(0*[1-9][0-9]*)\/?$/iu.exec(
    selector,
  );
  const n = url === null ? undefined : numberOf(url[3] as string);
  return url === null || n === undefined
    ? { branch: selector }
    : { number: n, repo: `${url[1]}/${url[2]}`.toLowerCase() };
}
/** The pull request of a branch, when exactly one is open. */
export const branchPull = (body: unknown): number | undefined => {
  const rows = Array.isArray(body) ? (body as { number?: unknown }[]) : [];
  const only = rows.length === 1 ? rows[0]?.number : undefined;
  return typeof only === 'number' && Number.isSafeInteger(only) && only > 0 ? only : undefined;
};
/** The merge a person is asked for past a no: the one pull request, the way they were shown, and never another commit than `sha`. */
export const pinnedMergeArgs = (
  act: Exclude<MergeAct, { readonly kind: 'invalid' }>,
  { repo, number, sha }: { readonly repo: string; readonly number: number; readonly sha: string },
): string[] =>
  act.kind === 'api'
    ? immediateMergeArgs(repo, number, act.method, sha)
    : [
        ...['pr', 'merge', String(number), '-R', repo, `--${act.method}`, '--match-head-commit', sha],
        ...(act.admin ? ['--admin'] : []),
      ];
/** Immediate REST merge never silently enables auto-merge or queues another head. */
export const immediateMergeArgs = (repo: string, number: number, method: MergeMethod, sha: string): string[] => [
  'api',
  '-X',
  'PUT',
  `repos/${repo}/pulls/${number}/merge`,
  '-f',
  `merge_method=${method}`,
  '-f',
  `sha=${sha}`,
];
