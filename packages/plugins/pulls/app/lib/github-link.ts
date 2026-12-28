/**
 * WHAT A github.com ADDRESS IS: the one place that decides it. A pull request (its files, its checks, one comment of it), a run of CI (one
 * job of it), an issue (one comment of it); every other address is `undefined`, an ordinary link.
 *
 * It is read strictly, because anybody can write one: `https`, the host `github.com` itself, no user, no port, and a path that is exactly
 * one of these shapes with names and numbers GitHub could have given. An address with anything more (one commit of a pull request, a
 * run's artifacts) is something we have no page for, so it is not guessed at: it stays GitHub's. Pure: nothing is read or asked.
 */
import { GITHUB_LOGIN, GITHUB_REPO_NAME } from '../../contract/index.ts';

/** A place on the page: one comment, by the name GitHub gives it in the address (`issuecomment-12`, `discussion_r12`, `pullrequestreview-12`). */
const COMMENT = /^#((?:issuecomment-|discussion_r|pullrequestreview-)[1-9][0-9]{0,19})$/u;
const NUMBER = /^[1-9][0-9]{0,8}$/u;
/** A run's or a job's id: GitHub's own are past nine digits, and a number JavaScript holds exactly has at most fifteen. */
const RUN_ID = /^[1-9][0-9]{0,14}$/u;
const ATTEMPT = /^[1-9][0-9]{0,3}$/u;

interface InRepo {
  readonly owner: string;
  readonly name: string;
}

export type GithubLink =
  | (InRepo & {
      readonly kind: 'pull';
      readonly number: number;
      /** Where on the page; absent: its conversation. */
      readonly tab?: 'files' | 'ci';
      readonly comment?: string;
    })
  | (InRepo & { readonly kind: 'run'; readonly runId: number; readonly attempt?: number; readonly jobId?: number })
  | (InRepo & { readonly kind: 'issue'; readonly number: number; readonly comment?: string });

const parse = (href: string): URL | undefined => {
  try {
    return new URL(href);
  } catch {
    return undefined;
  }
};

/** What `href` is, or `undefined`: an address we have no page for. */
export function githubLink(href: string): GithubLink | undefined {
  const url = parse(href);
  if (url === undefined || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '')
    return undefined;
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return undefined;
  // One closing slash is GitHub's own; an empty part anywhere else is not one of its addresses.
  const parts = url.pathname.replace(/\/$/u, '').split('/').slice(1);
  const [owner = '', name = '', area, id = '', ...rest] = parts;
  if (!GITHUB_LOGIN.test(owner) || !GITHUB_REPO_NAME.test(name) || name === '.' || name === '..') return undefined;
  const repo = { owner, name };
  const comment = COMMENT.exec(url.hash)?.[1];
  const [sub, more, ...beyond] = rest;
  if (area === 'pull' && NUMBER.test(id)) {
    if (more !== undefined) return undefined;
    const pull = { kind: 'pull', ...repo, number: Number(id) } as const;
    // A comment on a line stands in the files, whatever page the address names.
    if (comment?.startsWith('discussion_r') === true && (sub === undefined || sub === 'files'))
      return { ...pull, tab: 'files', comment };
    if (sub === undefined || sub === 'commits') return comment === undefined ? pull : { ...pull, comment };
    if (sub === 'files' || sub === 'changes') return { ...pull, tab: 'files' };
    return sub === 'checks' ? { ...pull, tab: 'ci' } : undefined;
  }
  if (area === 'issues' && NUMBER.test(id) && sub === undefined)
    return { kind: 'issue', ...repo, number: Number(id), ...(comment === undefined ? {} : { comment }) };
  if (area === 'actions' && id === 'runs' && sub !== undefined && RUN_ID.test(sub)) {
    const run = { kind: 'run', ...repo, runId: Number(sub) } as const;
    const [value, ...after] = beyond;
    if (more === undefined) return run;
    if (value === undefined || after.length > 0) return undefined;
    if (more === 'job' && RUN_ID.test(value)) return { ...run, jobId: Number(value) };
    if (more === 'attempts' && ATTEMPT.test(value)) return { ...run, attempt: Number(value) };
  }
  return undefined;
}
