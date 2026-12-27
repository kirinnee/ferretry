/**
 * Releases (Projects design, step 5): per GitHub repository of a project, the latest release and what is waiting to be
 * released (the commits and merged PRs on the default branch since that release's tag). Read-only: nothing here publishes.
 *
 * AN ENTRY IS ONE OF TWO THINGS. `read`: GitHub answered for this repository (the release may be absent: "No releases
 * yet"). `unread`: no usable answer came (no account, paused for the rate limit, refused, failed). A miss is `unread`,
 * never "no releases". Text that strangers wrote (a release name, a PR title) is bounded here and drawn inert by the app.
 * Nothing here can carry a token.
 */
import { z } from 'zod';
import { PULLS_CODES, type PullsCode } from './policy.ts';
import { RepoRefSchema } from './wire.ts';

const Instant = z.iso.datetime();
const Url = z.url().max(500);

/** The most merged PRs one repository lists: a longer wait says how many more there are. */
export const MAX_READY_PULLS = 30;
/**
 * The most commits GitHub lists in a compare that asks for no paging: the newest ones, the last being the head. More are
 * counted (GitHub's own total) and never listed. A paging parameter would turn this round (page 1 is then the OLDEST).
 */
export const MAX_COMPARE_COMMITS = 250;
/** The most repositories one answer holds (a project's watch holds no more). */
export const MAX_RELEASE_REPOS = 50;

export const LatestReleaseSchema = z.strictObject({
  tag: z.string().min(1).max(255),
  /** The release's own title; absent when GitHub has none (the tag is then the name). */
  name: z.string().min(1).max(255).optional(),
  publishedAt: Instant,
  url: Url,
});
export type LatestRelease = z.infer<typeof LatestReleaseSchema>;

export const ReadyPullSchema = z.strictObject({
  number: z.number().int().positive(),
  title: z.string().min(1).max(300),
});
export type ReadyPull = z.infer<typeof ReadyPullSchema>;

/** What is on the default branch since the latest release's tag. */
export const ReadyToReleaseSchema = z.strictObject({
  branch: z.string().min(1).max(255),
  /** GitHub's own count of commits ahead of the tag (the whole count, even past what is listed). */
  commits: z.number().int().nonnegative(),
  /** Merged PRs named by the commits that were read, newest first, at most {@link MAX_READY_PULLS}. */
  pulls: z.array(ReadyPullSchema).max(MAX_READY_PULLS),
  /** Merged PRs found in the commits read beyond the ones listed (never silently dropped). */
  morePulls: z.number().int().nonnegative(),
  /** The compare read held fewer commits than the count: the PR list is of the newest ones only. */
  capped: z.boolean(),
});
export type ReadyToRelease = z.infer<typeof ReadyToReleaseSchema>;

const CODES = Object.values(PULLS_CODES) as [PullsCode, ...PullsCode[]];

export const ReleaseEntrySchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('read'),
    repo: RepoRefSchema,
    /** Absent: the repository has no release yet. */
    latest: LatestReleaseSchema.optional(),
    /** Absent with no `latest` (nothing to count from), or when the count itself could not be read (`readyCode`). */
    ready: ReadyToReleaseSchema.optional(),
    /** Why the waiting count could not be read, when the release itself could. */
    readyCode: z.enum(CODES).optional(),
    /** When this answer was last confirmed with GitHub (an unchanged answer is a free `304`, still a fresh check). */
    checkedAt: Instant,
  }),
  z.strictObject({
    state: z.literal('unread'),
    repo: RepoRefSchema,
    code: z.enum(CODES),
  }),
]);
export type ReleaseEntry = z.infer<typeof ReleaseEntrySchema>;

/** `GET /v1/pulls/:project/releases`: one entry per GitHub repository of the project. */
export const ReleasesAnswerSchema = z.strictObject({
  project: z.string().min(1).max(128),
  repos: z.array(ReleaseEntrySchema).max(MAX_RELEASE_REPOS),
  /** How many of the project's repositories came after the {@link MAX_RELEASE_REPOS}th and were not read; absent when all were. */
  notListed: z.number().int().positive().optional(),
});
export type ReleasesAnswer = z.infer<typeof ReleasesAnswerSchema>;
