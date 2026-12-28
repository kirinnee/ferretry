/**
 * Issues (Projects design, step 5): a project's open GitHub issues, one issue's page, and "make a card" from one. Its reads are read-only
 * on GitHub: nothing here comments, closes or labels.
 *
 * AN ENTRY IS ONE OF TWO THINGS. `read`: GitHub answered for this repository (it may hold no open issue). `unread`: no usable
 * answer came (no account, paused for the rate limit, refused, failed); a miss is `unread`, never "no issues". Text strangers
 * wrote (a title, a body, a label, a comment) is bounded here and drawn inert by the app. Nothing here can carry a token.
 */
import { z } from 'zod';
import { PULLS_CODES, type PullsCode } from './policy.ts';
import { MAX_TEXT, PullCommentSchema, RepoRefSchema } from './wire.ts';
import { PullPausedSchema } from './page.ts';

const Instant = z.iso.datetime();
const Url = z.url().max(500);

/** The most open issues one repository lists (the newest-updated first); more are said ("and more on GitHub"). */
export const MAX_ISSUES_PER_REPO = 100;
/** The most repositories one answer holds. */
export const MAX_ISSUE_REPOS = 50;
/** The most labels and assignees one issue shows. */
export const MAX_ISSUE_LABELS = 20;
export const MAX_ISSUE_ASSIGNEES = 10;
/** The most comments one issue page carries (two GitHub pages of 100); past it `truncated` says so. */
export const MAX_ISSUE_COMMENTS = 200;

/** `B12`, `F412`, `I3`, `C9`: a board card's id as Board names it (the pattern is Board's; no import of its contract). */
export const CARD_ID_PATTERN = /^[BFIC][1-9][0-9]{0,8}$/u;
const CardId = z.string().regex(CARD_ID_PATTERN);

/** A label is its name alone: GitHub's label colours are not used (the app's own theme draws every label the same). */
export const IssueLabelSchema = z.strictObject({ name: z.string().min(1).max(100) });
export type IssueLabel = z.infer<typeof IssueLabelSchema>;

export const IssueSummarySchema = z.strictObject({
  repo: RepoRefSchema,
  number: z.number().int().positive(),
  title: z.string().max(1024),
  author: z.strictObject({ login: z.string().min(1).max(100) }),
  labels: z.array(IssueLabelSchema).max(MAX_ISSUE_LABELS),
  assignees: z.array(z.string().min(1).max(100)).max(MAX_ISSUE_ASSIGNEES),
  comments: z.number().int().nonnegative(),
  createdAt: Instant,
  updatedAt: Instant,
  url: Url,
  /** The board card made from this issue, when there is one: the issue is then not offered again. */
  card: CardId.optional(),
});
export type IssueSummary = z.infer<typeof IssueSummarySchema>;

const CODES = Object.values(PULLS_CODES) as [PullsCode, ...PullsCode[]];

export const IssueRepoEntrySchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('read'),
    repo: RepoRefSchema,
    /** Newest-updated first. */
    issues: z.array(IssueSummarySchema).max(MAX_ISSUES_PER_REPO),
    /** More open issues exist than are listed. */
    more: z.boolean(),
    /** When this answer was last confirmed with GitHub (an unchanged answer is a free `304`, still a fresh check). */
    checkedAt: Instant,
  }),
  z.strictObject({ state: z.literal('unread'), repo: RepoRefSchema, code: z.enum(CODES) }),
]);
export type IssueRepoEntry = z.infer<typeof IssueRepoEntrySchema>;

/** `GET /v1/pulls/:project/issues`: one entry per GitHub repository of the project. */
export const IssuesAnswerSchema = z.strictObject({
  project: z.string().min(1).max(128),
  repos: z.array(IssueRepoEntrySchema).max(MAX_ISSUE_REPOS),
  /** How many of the project's repositories came after the 50th and were not read; absent when all were. */
  notListed: z.number().int().positive().optional(),
});
export type IssuesAnswer = z.infer<typeof IssuesAnswerSchema>;

/** Whether an issue is still open; a closed one says when it was closed as not planned (or as a duplicate of another). */
export const ISSUE_STATES = ['open', 'closed', 'not-planned', 'duplicate'] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export const IssueDetailSchema = IssueSummarySchema.extend({
  /** Absent when it is not known (a computer whose Ferretry is older): the page then says nothing, never "open". */
  state: z.enum(ISSUE_STATES).optional(),
  /** The description as the author wrote it. Never GitHub's rendered HTML. */
  body: z.string().max(MAX_TEXT),
});
export type IssueDetail = z.infer<typeof IssueDetailSchema>;

export const IssuePageSchema = z.strictObject({
  kind: z.literal('page'),
  issue: IssueDetailSchema,
  /** Comments, oldest first. */
  comments: z.array(PullCommentSchema).max(MAX_ISSUE_COMMENTS),
  truncated: z.boolean(),
});
export type IssuePage = z.infer<typeof IssuePageSchema>;

/** `GET /v1/pulls/:project/:repo/issues/:number`: a page, or a pause ("until when"). */
export const IssuePageAnswerSchema = z.discriminatedUnion('kind', [IssuePageSchema, PullPausedSchema]);
export type IssuePageAnswer = z.infer<typeof IssuePageAnswerSchema>;

/** `POST …/issues/:number/task` takes nothing: the issue, the project and who holds the card are decided by the daemon. */
export const MakeCardRequestSchema = z.strictObject({});
export type MakeCardRequest = z.infer<typeof MakeCardRequestSchema>;

/** `201`: the card is on the board. `existing` says the issue already had one (nothing new was made). */
export const MadeCardAnswerSchema = z.strictObject({
  kind: z.literal('card'),
  id: CardId,
  existing: z.boolean(),
  /** The kernel says this is the first answer given again, not a second card (it sets it on a repeat of a request id). */
  replayed: z.boolean(),
  /** The callsign of the ferret that holds a card just made; absent for one the issue already had. */
  holder: z.string().min(1).max(100).optional(),
});
export type MadeCardAnswer = z.infer<typeof MadeCardAnswerSchema>;

/** Why a card was not made. A closed list: each one is ours. */
export const ISSUE_CARD_CODES = {
  /** The daemon has no Board, or Board refused. */
  noBoard: 'pulls_no_board',
  /** No live ferret of the project can hold the card. */
  noHolder: 'pulls_no_holder',
  /** The card could not be recorded in the audit log, so it was not made. */
  notRecorded: 'pulls_card_not_recorded',
} as const;

export const ISSUE_AUDIT = { cardMade: 'pulls.issue.card' } as const;
