/**
 * ONE THING OF A PROJECT THAT HAS A PAGE HERE: a pull request, a run of CI, an issue. What names it, what its tab is called, the address of
 * its whole page, and the way back from such an address. Every opener (a link in a chat, a row of the Project panel, the strip) goes
 * through this, so a thing has one tab and one address however it was reached. Pure.
 */
import { z } from 'zod';
import { GITHUB_LOGIN, GITHUB_REPO_NAME } from '../../contract/index.ts';
import { parseRepoSegment, repoSegment } from '../../contract/repo-segment.ts';

/** Where on the page of a pull request or an issue: one comment, or lines of a changed file. */
export type ThingPlace =
  | { readonly comment: string }
  | {
      readonly path: string;
      readonly line?: number | undefined;
      readonly endLine?: number | undefined;
      /** Lines of the old side of the diff; absent: the new side. */
      readonly side?: 'left' | undefined;
    };

const InRepo = {
  project: z.uuid(),
  owner: z.string().regex(GITHUB_LOGIN),
  name: z
    .string()
    .regex(GITHUB_REPO_NAME)
    .refine(name => name !== '.' && name !== '..'),
};
const Id = z.number().int().positive();
const Issue = z.object({ kind: z.literal('issue'), ...InRepo, number: Id });
const Run = z.object({
  kind: z.literal('run'),
  ...InRepo,
  runId: Id,
  attempt: Id.optional(),
  jobId: Id.optional(),
});
const PULL_TABS = ['files', 'ci'] as const;
const Pull = z.object({ kind: z.literal('pull'), ...InRepo, number: Id, tab: z.enum(PULL_TABS).optional() });
/** What is kept of a thing: its address only, no word of a stranger's and no place. */
export const ThingSchema = z.discriminatedUnion('kind', [Pull, Run, Issue]);

type Placed = { readonly at?: ThingPlace | undefined };
export type PullThing = Readonly<z.infer<typeof Pull>> & Placed;
export type RunThing = Readonly<z.infer<typeof Run>>;
export type IssueThing = Readonly<z.infer<typeof Issue>> & Placed;
export type Thing = PullThing | RunThing | IssueThing;

/** Its id in the Project panel's list of tabs: GitHub reads names without case, so one thing never has two. */
export const thingId = (thing: Thing): string =>
  `${thing.kind}-${repoSegment(thing).toLowerCase()}-${String(thing.kind === 'run' ? thing.runId : thing.number)}`;

/** The name on its tab. */
export const thingLabel = (thing: Thing): string =>
  thing.kind === 'run' ? 'CI run' : `${thing.kind === 'issue' ? 'Issue ' : ''}#${String(thing.number)}`;

/** What it is, whole: for a tooltip. */
export const thingName = (thing: Thing): string => {
  const repo = `${thing.owner}/${thing.name}`;
  if (thing.kind === 'run') return thing.jobId === undefined ? `CI run of ${repo}` : `CI job of ${repo}`;
  return `${thing.kind === 'pull' ? 'Pull request' : 'Issue'} ${repo}#${String(thing.number)}`;
};

const COMMENT = /^(?:issuecomment-|discussion_r|pullrequestreview-)[1-9][0-9]{0,19}$/u;
const LINE = /^[1-9][0-9]{0,6}$/u;

const placeQuery = (query: URLSearchParams, at: ThingPlace | undefined): void => {
  if (at === undefined) return;
  if ('comment' in at) {
    query.set('comment', at.comment);
    return;
  }
  query.set('file', at.path);
  if (at.line !== undefined) query.set('line', String(at.line));
  if (at.endLine !== undefined) query.set('end', String(at.endLine));
  if (at.side !== undefined) query.set('side', at.side);
};

/** The whole page's address. `opened`: a press on a link leads there, so its way back is the page the press was on. */
export function thingPath(daemon: string, thing: Thing, opened = false): string {
  const query = new URLSearchParams();
  const base = `/d/${encodeURIComponent(daemon)}/pulls/${encodeURIComponent(thing.project)}/${encodeURIComponent(repoSegment(thing))}`;
  let path: string;
  if (thing.kind === 'run') {
    path = `runs/${String(thing.runId)}`;
    if (thing.attempt !== undefined) query.set('attempt', String(thing.attempt));
    if (thing.jobId !== undefined) query.set('job', String(thing.jobId));
  } else {
    path = `${thing.kind === 'issue' ? 'issues/' : ''}${String(thing.number)}`;
    if (thing.kind === 'pull' && thing.tab === 'ci') path += '/ci';
    if (thing.kind === 'pull' && thing.tab === 'files') query.set('tab', 'files');
    placeQuery(query, thing.at);
  }
  if (opened) query.set('from', 'link');
  const text = query.toString();
  return `${base}/${path}${text === '' ? '' : `?${text}`}`;
}

const numberOf = (value: string | null, shape: RegExp): number | undefined =>
  value !== null && shape.test(value) ? Number(value) : undefined;

/** What the query of a page's address says about where on it to stand. Anything that is not exactly a place is none. */
export function placeOf(search: string): ThingPlace | undefined {
  const query = new URLSearchParams(search);
  const comment = query.get('comment');
  if (comment !== null) return COMMENT.test(comment) ? { comment } : undefined;
  const path = query.get('file');
  if (path === null || path === '' || path.length > 4096) return undefined;
  const line = numberOf(query.get('line'), LINE);
  const endLine = numberOf(query.get('end'), LINE);
  return {
    path,
    ...(line === undefined ? {} : { line }),
    ...(line === undefined || endLine === undefined ? {} : { endLine }),
    ...(query.get('side') === 'left' ? { side: 'left' as const } : {}),
  };
}

/** Which run of a page's address: its attempt and the job to stand at. */
export function runPlaceOf(search: string): { readonly attempt?: number; readonly jobId?: number } {
  const query = new URLSearchParams(search);
  const attempt = numberOf(query.get('attempt'), /^[1-9][0-9]{0,3}$/u);
  const jobId = numberOf(query.get('job'), /^[1-9][0-9]{0,14}$/u);
  return { ...(attempt === undefined ? {} : { attempt }), ...(jobId === undefined ? {} : { jobId }) };
}

/** Which tab of a pull request's page the address asks for. */
export const pullTabOf = (search: string): 'files' | undefined =>
  new URLSearchParams(search).get('tab') === 'files' ? 'files' : undefined;

/** Whether a press on a link led to this page. */
export const openedByLink = (search: string): boolean => new URLSearchParams(search).get('from') === 'link';

/** The thing one of this app's own addresses names (`thingPath`, a row of a list), or `undefined`: any other page. */
export function thingOfPath(to: string): Thing | undefined {
  const url = new URL(to, 'http://app.invalid');
  const match = /\/pulls\/([^/]+)\/([^/]+)\/(?:(runs|issues)\/)?([1-9][0-9]{0,14})(\/ci)?\/?$/u.exec(url.pathname);
  if (match === null) return undefined;
  const [, project = '', segment = '', area, id = '', ci] = match;
  let repo: ReturnType<typeof parseRepoSegment>;
  try {
    repo = parseRepoSegment(decodeURIComponent(segment));
  } catch {
    return undefined;
  }
  if (repo === undefined || (ci !== undefined && area !== undefined)) return undefined;
  const at = placeOf(url.search);
  const tab = ci === undefined ? pullTabOf(url.search) : 'ci';
  const read = ThingSchema.safeParse(
    area === 'runs'
      ? { kind: 'run', project, ...repo, runId: Number(id), ...runPlaceOf(url.search) }
      : area === 'issues'
        ? { kind: 'issue', project, ...repo, number: Number(id) }
        : { kind: 'pull', project, ...repo, number: Number(id), ...(tab === undefined ? {} : { tab }) },
  );
  if (!read.success) return undefined;
  return at === undefined || read.data.kind === 'run' ? read.data : { ...read.data, at };
}
