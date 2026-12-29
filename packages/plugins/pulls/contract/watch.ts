/**
 * Watching a project's pull requests and CI (r9 E2): the settings in `config/pulls.yaml`, the last-seen snapshot the
 * daemon keeps so a change is told once (also across a restart), the wake-up event and what the status route answers.
 *
 * NOTHING HERE CAN CARRY A TOKEN (the contract test reads every schema in `wire.ts`; this file follows the same rule).
 * Text that strangers wrote (a PR title) is bounded here and never put in a push beyond the title.
 */
import { defineConfig, defineEvent, defineState, neverLoosens, type ConfigFileDef } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { widenWatchLimits } from './watch.upgrade.ts';
import { CI_STATES, PullSummarySchema, RepoRefSchema } from './wire.ts';

// ─── what can notify ──────────────────────────────────────────────────────────────────────────────────────────────

/** The events a watch can tell the phone about. A closed list: the screen and the config use the same words. */
export const WATCH_EVENTS = [
  'ciFailed',
  'reviewRequested',
  'changesRequested',
  'approved',
  'ciPassed',
  'comment',
  'closed',
] as const;
export type WatchEvent = (typeof WATCH_EVENTS)[number];

/** On by default: CI failed on your PR; a review asked of you; changes requested or approved on your PR. */
export const DEFAULT_NOTIFY: Readonly<Record<WatchEvent, boolean>> = Object.freeze({
  ciFailed: true,
  reviewRequested: true,
  changesRequested: true,
  approved: true,
  ciPassed: false,
  comment: false,
  closed: false,
});

export const NotifyChoicesSchema = z.strictObject({
  ciFailed: z.boolean().optional(),
  reviewRequested: z.boolean().optional(),
  changesRequested: z.boolean().optional(),
  approved: z.boolean().optional(),
  ciPassed: z.boolean().optional(),
  comment: z.boolean().optional(),
  closed: z.boolean().optional(),
});
export type NotifyChoices = z.infer<typeof NotifyChoicesSchema>;

// ─── config/pulls.yaml ────────────────────────────────────────────────────────────────────────────────────────────

/** A project id as Projects mints it (a UUID); a plain string here so no contract imports another's. */
export const WatchProjectIdSchema = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/u);

export const ProjectWatchSettingSchema = z.strictObject({
  /**
   * A person's own choice. Absent (r11 S7): watched when the project has a linked GitHub reader, else off. A watch asks
   * GitHub on a timer, with the account the owner already linked to that project and never another.
   */
  watch: z.boolean().optional(),
  notify: NotifyChoicesSchema.default({}),
});
export type ProjectWatchSetting = z.infer<typeof ProjectWatchSettingSchema>;

export const PullsConfigSchema = z.strictObject({
  projects: z.record(WatchProjectIdSchema, ProjectWatchSettingSchema).default({}),
});
export type PullsConfig = z.infer<typeof PullsConfigSchema>;

/**
 * Watching and notifying can only ADD requests and pushes to a phone the owner already holds, and never reach anything
 * more: no setting here widens what a credential may do, so nothing is held for the owner.
 */
export const PullsConfigDef = defineConfig({
  file: 'pulls.yaml',
  schema: PullsConfigSchema,
  axis: 'configure',
  loosens: neverLoosens,
  names: {
    'projects.*.watch': 'Watch the pull requests of one project',
    'projects.*.notify.ciFailed': 'Tell me when checks fail, in one project',
    'projects.*.notify.ciPassed': 'Tell me when checks pass, in one project',
    'projects.*.notify.reviewRequested': 'Tell me when my review is asked for, in one project',
    'projects.*.notify.changesRequested': 'Tell me when changes are asked for, in one project',
    'projects.*.notify.approved': 'Tell me when one is approved, in one project',
    'projects.*.notify.comment': 'Tell me about comments, in one project',
    'projects.*.notify.closed': 'Tell me when one is closed, in one project',
  },
}) as unknown as ConfigFileDef<PullsConfig>;

/** Who made a project's watch what it is: the daemon's default (a linked account), or the owner's own choice. */
export type WatchedBy = 'default' | 'you';

/** A project watched only by default tells the phone nothing until an event is ticked (no surprise pushes). */
const NO_NOTIFY: Readonly<Record<WatchEvent, boolean>> = Object.freeze({
  ciFailed: false,
  reviewRequested: false,
  changesRequested: false,
  approved: false,
  ciPassed: false,
  comment: false,
  closed: false,
});

/**
 * What a project's settings come to. The watch is the owner's stored choice, else ON when the project has a GitHub
 * reader (`linked`) and off when it has none. A project watched by default notifies nothing until the owner ticks an
 * event; one the owner watched on purpose keeps the defaults. A person's own ticks sit on top either way.
 */
export function settingsOf(
  config: PullsConfig | undefined,
  project: string,
  linked: boolean,
): {
  readonly watch: boolean;
  readonly watchedBy: WatchedBy;
  readonly notify: Readonly<Record<WatchEvent, boolean>>;
} {
  const own = config?.projects[project];
  const watchedBy: WatchedBy = own?.watch === undefined ? 'default' : 'you';
  const base = watchedBy === 'you' ? DEFAULT_NOTIFY : NO_NOTIFY;
  const notify = { ...base };
  for (const event of WATCH_EVENTS) notify[event] = own?.notify[event] ?? base[event];
  return { watch: own?.watch ?? linked, watchedBy, notify };
}

/**
 * The stored setting after a PATCH: only what the patch names changes. A notify-only patch leaves `watch` exactly as it
 * was stored (absent stays absent, so the default keeps applying and a tick never silently stops a watch).
 */
export function nextSetting(own: ProjectWatchSetting | undefined, patch: WatchPatch): ProjectWatchSetting {
  const watch = patch.watch ?? own?.watch;
  return { ...(watch === undefined ? {} : { watch }), notify: { ...(own?.notify ?? {}), ...(patch.notify ?? {}) } };
}

// ─── the last-seen snapshot (state/pulls/watch/<project>.json) ────────────────────────────────────────────────────

/** One open PR as the watch last saw it: the summary a screen shows, and what the next tick compares against. */
export const WatchedPullSchema = PullSummarySchema.extend({
  /** Whether the connected account wrote it. */
  mine: z.boolean(),
  /** Whether the connected account is asked to review it. */
  requestedMe: z.boolean(),
  /** Comments in the main conversation (kept for the account's own PRs only; 0 otherwise). */
  comments: z.number().int().nonnegative(),
  /** A short fingerprint of the per-check data a PR page shows (each check's name, state and result): it moves when one check does. */
  checks: z.string().max(40).optional(),
});
export type WatchedPull = z.infer<typeof WatchedPullSchema>;

const WatchUrl = z.url().max(500);

/** One workflow run of ANY branch, out of the read the watch already makes. Text strangers wrote is cleaned and cut before it is kept. */
export const WatchedRunSchema = z.strictObject({
  id: z.number().int().positive(),
  /** The workflow's name. */
  name: z.string().max(100),
  /** The run's title (a commit line or a PR title), cleaned and cut. */
  title: z.string().max(200),
  branch: z.string().max(255),
  /** The commit the run is for: runs of one commit and branch are ONE row in the CI tab. */
  headSha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/u)
    .optional(),
  event: z.string().max(40),
  /** Our one CI word for the run. */
  ci: z.enum(CI_STATES),
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  by: z.string().max(100).optional(),
  url: WatchUrl.optional(),
});
export type WatchedRun = z.infer<typeof WatchedRunSchema>;

/** One commit of the default branch. */
export const WatchedCommitSchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{7,64}$/u),
  /** The first line of the message, cleaned and cut. */
  line: z.string().max(200),
  by: z.string().max(100).optional(),
  at: z.iso.datetime(),
  url: WatchUrl.optional(),
});
export type WatchedCommit = z.infer<typeof WatchedCommitSchema>;

/** The repository's default branch: its newest commits and the CI word of the newest one. */
export const WatchedMainSchema = z.strictObject({
  branch: z.string().max(255),
  /** Newest first; empty for a repository with no commit. */
  commits: z.array(WatchedCommitSchema).max(5),
  /** CI of the newest commit; absent when that was not read (never `passing` by default). */
  ci: z.enum(CI_STATES).optional(),
  /** The last GOOD look at this part. */
  lookedAt: z.iso.datetime(),
  /** When the newest commit's two check pages were last read (they are read at most once a minute while it runs). */
  checksAt: z.iso.datetime().optional(),
  /** Why the latest look did not answer; the commits above are then the last good ones. A code of ours. */
  problem: z.string().max(60).optional(),
});
export type WatchedMain = z.infer<typeof WatchedMainSchema>;

export const WatchedReleaseSchema = z.strictObject({
  /** Absent with `lookedAt` present = looked, and the repository has no release. (The whole part absent = never read.) */
  tag: z.string().max(255).optional(),
  at: z.iso.datetime().optional(),
  url: WatchUrl.optional(),
  lookedAt: z.iso.datetime(),
  problem: z.string().max(60).optional(),
});
export type WatchedRelease = z.infer<typeof WatchedReleaseSchema>;

export const WatchedRepoSchema = z.strictObject({
  repo: RepoRefSchema,
  /** A `github-…` id: the account whose eyes these are. */
  account: z.string().regex(/^[a-z]{2,20}-[A-Za-z0-9_]{1,20}$/u),
  login: z.string().min(1).max(100),
  pulls: z.array(WatchedPullSchema).max(100),
  checkedAt: z.iso.datetime(),
  /** Why the last read of this repo did not answer, when it did not. A code of ours, never GitHub's text. */
  problem: z.string().max(60).optional(),
  /** Workflow runs queued or running in this repository right now, with or without an open PR (a branch push starts CI first). */
  activeRuns: z.number().int().nonnegative().max(1000).optional(),
  /** The newest runs of any branch (up to 30), from the same read as `activeRuns`. Absent in a watch stored before this part. */
  runs: z.array(WatchedRunSchema).max(30).optional(),
  /** When `runs` was last read well, and why the latest read did not answer (a code of ours; `runs` then stays as it was). */
  runsAt: z.iso.datetime().optional(),
  runsProblem: z.string().max(60).optional(),
  /** GitHub sent a FULL page of runs (30): the oldest commit in `runs` may have lost workflows over the edge. */
  runsFull: z.boolean().optional(),
  /** More open PRs than the `pulls` held (a look reads the newest 30): the Link header said there is a next page. */
  morePulls: z.boolean().optional(),
  /** The daemon kept only this repository's newest PRs (or fewer) to fit a big project's snapshot in its byte budget; the screen says so. */
  bytesCut: z.boolean().optional(),
  main: WatchedMainSchema.optional(),
  release: WatchedReleaseSchema.optional(),
});
export type WatchedRepo = z.infer<typeof WatchedRepoSchema>;

/** The repositories one project's watch holds: Projects' own cap (`MAX_PROJECT_REPOS`) plus the ones from elsewhere, as one number this plugin owns. */
export const MAX_WATCHED_REPOS = 1000;

export const WatchSnapshotSchema = z.strictObject({
  repos: z.array(WatchedRepoSchema).max(MAX_WATCHED_REPOS),
});
export type WatchSnapshot = z.infer<typeof WatchSnapshotSchema>;

export const WATCH_STATE = defineState({
  name: 'watch',
  path: 'watch/*.json',
  store: 'json',
  format: 3,
  // Format 2 held at most 50 repositories and no `bytesCut`; both only widen, so the step passes the body on (docs/upgrade-step.md).
  // A format 1 file is one step too old (the Ferretry in between does that step), as the kernel's one-step rule says.
  upgrade: { from: 2, run: widenWatchLimits },
  // A snapshot is only what GitHub last said and is read again: a file the code cannot read (too old to upgrade, say a format 1 one from
  // a computer that skipped releases) never takes the whole plugin down. It reads as "never looked", and the store replaces it on the next write.
  onDamaged: { narrower: 'reads as never looked: the next look is a silent baseline and rewrites the file' },
  schema: WatchSnapshotSchema,
  // 8 MiB. The schema's own bounds (`max(MAX_WATCHED_REPOS)`, `max(100)` PRs) allow far more than this, so the DAEMON cuts a snapshot
  // to `SNAPSHOT_BUDGET_BYTES` (6 MiB, newest PRs kept, the repository says `morePulls`) BEFORE it writes: the store's refusal is the
  // last line, never the way a big project is told. A real watch is ~0.25 MB per 50 repositories (M, tests/unit/watch-size.test.ts).
  maxBytes: 8 * 1024 * 1024,
});

// ─── wake-up and what the status route answers ────────────────────────────────────────────────────────────────────

/**
 * A project's PRs or CI changed. A wake-up: read `GET /v1/pulls/watch` for the truth. When ONE repository changed it is
 * named (`repo`, as `owner/name`) with the PR numbers that moved (`numbers`, which may be empty: only a problem moved), so
 * a PR page re-reads only for its own PR. Without `repo` everything of the project may have moved.
 */
export const PullsChanged = defineEvent(
  'pulls.changed',
  z.strictObject({
    project: WatchProjectIdSchema,
    repo: z.string().max(200).optional(),
    numbers: z.array(z.number().int().positive()).max(100).optional(),
  }),
);

export const WatchedUnreadSchema = z.strictObject({
  repo: RepoRefSchema,
  /** Why the first look did not answer: a code of ours (`refusedWords` says it), never GitHub's text. */
  code: z.string().max(60),
});
export type WatchedUnread = z.infer<typeof WatchedUnreadSchema>;

export const WatchProjectViewSchema = z.strictObject({
  project: WatchProjectIdSchema,
  watch: z.boolean(),
  /**
   * Who decided `watch`: `default` (no stored choice: on with a linked account, off without one) or `you` (the owner
   * stopped or started it). With `watch: false`, `default` therefore reads "no GitHub account is linked".
   */
  watchedBy: z.enum(['default', 'you']),
  /** The effective choice per event (the defaults with the project's own on top). */
  notify: z.record(z.enum(WATCH_EVENTS), z.boolean()),
  repos: z.array(WatchedRepoSchema).max(MAX_WATCHED_REPOS),
  /** Polling is paused to stay inside GitHub's limit, until this instant (the screen says it with `budgetSentence`). */
  pausedUntil: z.iso.datetime().optional(),
  /** A repository with no connected account to read it as: the screen says "connect an account". */
  needsAccount: z.array(RepoRefSchema).max(MAX_WATCHED_REPOS),
  /**
   * Repositories with an account to read them that the watch has not read yet (a big project's first read takes time: the background
   * is paced to GitHub's limit). Absent when none: the list is whole. The screen says "read N of M, the rest follows".
   */
  waiting: z.number().int().positive().max(MAX_WATCHED_REPOS).optional(),
  /** Repositories whose first look failed (renamed, deleted, no access): not "still to come". Each is named with why (a code of ours), so the screen says which one and what to do. */
  unreadable: z.array(WatchedUnreadSchema).min(1).max(MAX_WATCHED_REPOS).optional(),
});
export type WatchProjectView = z.infer<typeof WatchProjectViewSchema>;

export const WatchOverviewSchema = z.strictObject({ projects: z.array(WatchProjectViewSchema).max(500) });
export type WatchOverview = z.infer<typeof WatchOverviewSchema>;

/** `PATCH /v1/pulls/watch/:project`: any of the two. A notify choice not named stays as it was. */
export const WatchPatchSchema = z.strictObject({
  watch: z.boolean().optional(),
  notify: NotifyChoicesSchema.optional(),
});
export type WatchPatch = z.infer<typeof WatchPatchSchema>;

/**
 * How often a watch looks at ONE repository, by what is going on in it. Seconds are what the cadence test reads.
 * `hot` is the level check (owner, 15 to 30 s): it runs only where a PR is open or CI is running, and every read is
 * conditional, so a repository where nothing moved costs GitHub `304`s, which are free.
 */
export const WATCH_CADENCE_MS = {
  /** A repository with an open PR or CI queued or running. */
  hot: 20_000,
  /** Some device has the PRs screen open (it read the status within `viewedWithinMs`). */
  viewed: 60_000,
  idle: 300_000,
  viewedWithinMs: 150_000,
} as const;
