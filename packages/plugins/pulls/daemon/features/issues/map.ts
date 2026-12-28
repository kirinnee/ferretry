/**
 * GitHub's issue answers, folded into the wire shapes (pure). GitHub's JSON is read by LOOSE schemas that name only the
 * fields used, so anything else it sends (a `body_html`, avatar addresses, `_links`, reactions) is never copied out. Text
 * strangers wrote is bounded and kept as DATA; an address is only kept when it is on github.com.
 */
import { z } from 'zod';
import {
  MAX_ISSUE_ASSIGNEES,
  MAX_ISSUE_LABELS,
  MAX_TEXT,
  type IssueDetail,
  type IssueLabel,
  type IssueState,
  type IssueSummary,
  type RepoRef,
} from '../../../contract/index.ts';
import { githubUrl } from '../detail/map.ts';

const Instant = z.iso.datetime();
const Login = z.looseObject({ login: z.string().min(1) });

const RawLabel = z.union([z.string().min(1), z.looseObject({ name: z.string().min(1) })]);

const RawIssue = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  user: Login.nullish(),
  state: z.string(),
  state_reason: z.string().nullish(),
  labels: z.array(z.unknown()).default([]),
  assignees: z.array(z.unknown()).default([]),
  comments: z.number().int().nonnegative().default(0),
  created_at: Instant,
  updated_at: Instant,
  html_url: z.string().optional(),
  body: z.string().nullish(),
  /** Present on a pull request: the issues API lists those too, and they are not issues. */
  pull_request: z.unknown().optional(),
});

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

export const issueUrl = (repo: Pick<RepoRef, 'owner' | 'name'>, number: number): string =>
  `https://github.com/${repo.owner}/${repo.name}/issues/${String(number)}`;

/**
 * The key an issue's card is looked up by: its address, lower-cased. GitHub's owner and repository names are
 * case-insensitive, and the address a card was linked under (the project's own spelling) can differ from the one built
 * from a path or a GitHub answer, so every writer and reader of the index goes through this one function.
 */
export const cardKey = (address: string): string => address.toLowerCase();

function labelsOf(raw: readonly unknown[]): IssueLabel[] {
  const out: IssueLabel[] = [];
  for (const item of raw) {
    const parsed = RawLabel.safeParse(item);
    if (!parsed.success) continue;
    const label = parsed.data;
    out.push({ name: clip(typeof label === 'string' ? label : label.name, 100) });
    if (out.length === MAX_ISSUE_LABELS) break;
  }
  return out;
}

function assigneesOf(raw: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    const parsed = Login.safeParse(item);
    if (parsed.success) out.push(clip(parsed.data.login, 100));
    if (out.length === MAX_ISSUE_ASSIGNEES) break;
  }
  return out;
}

/** The list row of an issue, or `undefined` when GitHub's object is not an issue (a pull request, an odd shape). */
export function mapSummary(raw: unknown, repo: RepoRef, cards: ReadonlyMap<string, string>): IssueSummary | undefined {
  const parsed = RawIssue.safeParse(raw);
  if (!parsed.success || parsed.data.pull_request !== undefined) return undefined;
  const issue = parsed.data;
  const url = issueUrl(repo, issue.number);
  const card = cards.get(cardKey(url));
  return {
    repo,
    number: issue.number,
    title: clip(issue.title, 1024),
    author: { login: clip(issue.user?.login ?? 'ghost', 100) },
    labels: labelsOf(issue.labels),
    assignees: assigneesOf(issue.assignees),
    comments: issue.comments,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    url: githubUrl(issue.html_url) ?? url,
    ...(card === undefined ? {} : { card }),
  };
}

/** GitHub's state and its reason as one word; a state it has not named before is not guessed at. */
function stateOf(state: unknown, reason: unknown): IssueState | undefined {
  if (state === 'open') return 'open';
  if (state !== 'closed') return undefined;
  return reason === 'not_planned' ? 'not-planned' : reason === 'duplicate' ? 'duplicate' : 'closed';
}

/** One issue with its body (the body as written, bounded) and whether it is still open. */
export function mapDetail(raw: unknown, repo: RepoRef, cards: ReadonlyMap<string, string>): IssueDetail | undefined {
  const summary = mapSummary(raw, repo, cards);
  if (summary === undefined) return undefined;
  const {
    body,
    state: named,
    state_reason: reason,
  } = raw as { body?: unknown; state?: unknown; state_reason?: unknown };
  const state = stateOf(named, reason);
  return {
    ...summary,
    ...(state === undefined ? {} : { state }),
    body: typeof body === 'string' ? clip(body, MAX_TEXT) : '',
  };
}
