/**
 * WHAT GITHUB SAYS OF A TASK'S PULL REQUESTS, written onto the task (`board-design.md` §3.1 items 4 and 7).
 *
 * GitHub owns a PR's state, its checks, its merge and the release it first shipped in. The task keeps a
 * labelled projection of them on each link (`polledAt`), and only the daemon's watcher writes it. One call
 * here is ONE write: the cache, the automatic links and the notes land together. A task's stage is moved by the Work
 * wiring from what this write cached (`work/github-moves.ts`), never by a lane trigger here.
 *
 * - **A PR closed unmerged** moves nothing: it adds a note and asks the watcher to nudge the task's ferret.
 *   CI going red moves nothing either; the task shows it, and its ferret is nudged once. Who that is — the
 *   assignee, else the nearest live lead — is decided where the message is sent (`notice-route.ts`).
 * - **`releasedIn` is immutable** once set: a later poll never rewrites the release a PR shipped in.
 */
import {
  type Task,
  type TaskId,
  formatTaskRef,
  type PrChangeKind,
  type PrChecks,
  type PrLink,
  prUrlParts,
  type ReleasedIn,
  linkedUnder,
  prCoversSpec,
} from '../../../contract/index.ts';
import { type TaskContext, requireStanding, withEvent } from './task-actions.ts';
import type { PrAlertReason } from './notice-route.ts';
import { chainOf, heldInNew } from '../work/triage-first.ts';
import { prHistory, provisionalPr, reassociation, samePr, staleRelink } from '../../../contract/pr-selection.ts';

/**
 * How often an unchanged OPEN PR's `polledAt` is rewritten. A poll that learns nothing new does not write the
 * task every minute; the label is refreshed at this pace so it never claims an older look than it is. A merged or
 * closed PR's label is not refreshed at all: only a fact can change for it (a reopen, a release), and that writes
 * anyway, while refreshing it rewrote every merged task awaiting a release (a PR into a non-release branch never
 * gets one) each time the label aged.
 */
export const PR_POLL_LABEL_REFRESH_MS = 10 * 60_000;

/** What GitHub said of one PR on this poll. `url` is the link's own spelling of it. */
export interface PrObservation {
  readonly url: string;
  readonly state: 'open' | 'closed' | 'merged';
  readonly draft: boolean;
  readonly checks: PrChecks;
  /** The head commit `checks` is the rollup of; absent when GitHub did not say, or said a different commit than the head. */
  readonly checksSha?: string | undefined;
  /** When the PR was opened; `null` or absent when GitHub did not say. */
  readonly createdAt?: string | null;
  /** The branch the PR was opened from; absent when GitHub did not say (the cached one stays). */
  readonly headRef?: string | undefined;
  /** The branch the PR merges into as of this poll; absent when GitHub did not say (the cached one stays). */
  readonly baseRef?: string | undefined;
  /** Whether that branch is the repository's default one; absent when GitHub did not say. */
  readonly intoDefault?: boolean | undefined;
  /** What the PR changed; absent when GitHub's file list could not say (the cached one, if any, stays). */
  readonly changes?: PrChangeKind | undefined;
  /** The PR's head commit as of this poll; absent when GitHub did not say. A kind is kept only for the same commit. */
  readonly headSha?: string | undefined;
  /** Set exactly when `state` is `merged`. */
  readonly mergedAt: string | null;
  readonly mergeSha: string | null;
}

/** One poll's worth of facts for one task. */
export interface PrUpdate {
  /** The task has a merge the watcher saw for the first time since it started: only such a one is worth a word to its ferret. */
  readonly newMerge?: true;
  /** PRs to link because a rule matched them, each with the rule's words. Already linked ones are skipped. */
  readonly link: readonly { readonly url: string; readonly because: string }[];
  readonly observed: readonly PrObservation[];
  /** The first release found containing a merged PR's merge commit. Ignored where one is already cached. */
  readonly releases: readonly { readonly url: string; readonly releasedIn: ReleasedIn }[];
}

/** A message the watcher queues about a task; WHO gets it is the sender's call (`notice-route.ts`). */
interface PrNudge {
  readonly reason: PrAlertReason;
  readonly message: string;
}

export interface PrUpdateOutcome {
  /** The task as written, or `null` when the poll changed nothing on it. */
  readonly task: Task | null;
  readonly nudges: readonly PrNudge[];
  /** Set by the Work wiring: the task is a make task at `work` merged and green, and its spec does not ask for the automatic build. */
  readonly declinedBuild?: true;
  /** Set by the service: the write moved something the clash queue judges (`queueMoved`), so the queue is owed a settle. */
  readonly queueMoved?: true;
}

/**
 * What the watcher's batch may do while it holds the board's dependency section (the one section every queue-dependent write
 * takes): write one task's update, and settle the queue. Nothing else on the board can interleave between the calls.
 */
export interface PrBatch {
  /** One task's update; `cacheOnly` caches what GitHub said and moves no stage (the build waits for a settled queue). It never settles by itself. */
  recordPullRequests(
    id: TaskId,
    update: PrUpdate,
    seen: number | undefined,
    cacheOnly: boolean,
  ): Promise<PrUpdateOutcome>;
  /** Settles the board's clash queue now (already inside the section). */
  settle(): Promise<void>;
}

/** A newly linked PR: nothing GitHub has said yet. */
const unpolled = (url: string): PrLink | null => {
  const parts = prUrlParts(url);
  return parts === null
    ? null
    : {
        url,
        number: parts.number,
        repo: parts.repo,
        state: 'unknown',
        draft: false,
        checks: 'none',
        mergedAt: null,
        mergeSha: null,
        releasedIn: null,
        polledAt: null,
      };
};

interface LinkChange {
  readonly link: PrLink;
  readonly closedUnmerged: boolean;
  readonly turnedRed: boolean;
  /** The PR merged on this poll. */
  readonly newlyMerged: boolean;
}

const factsDiffer = (before: PrLink, after: PrLink): boolean =>
  before.state !== after.state ||
  before.draft !== after.draft ||
  before.checks !== after.checks ||
  before.checksRevision !== after.checksRevision ||
  before.mergedAt !== after.mergedAt ||
  before.mergeSha !== after.mergeSha ||
  (before.createdAt ?? null) !== (after.createdAt ?? null) ||
  before.changes !== after.changes ||
  before.changesRevision !== after.changesRevision ||
  before.headRefName !== after.headRefName ||
  before.baseRefName !== after.baseRefName ||
  before.intoDefault !== after.intoDefault ||
  before.releasedIn !== after.releasedIn;

const withoutChanges = ({
  changes: _kind,
  changesRevision: _at,
  checksRevision: _checks,
  intoDefault: _into,
  ...rest
}: PrLink): PrLink => rest;

/** Whether the branch it merges into is the default one: the cached word stands only for the same branch. */
const intoDefaultOf = (pr: PrLink, observed: PrObservation): boolean | undefined =>
  observed.intoDefault ??
  (observed.baseRef === undefined || observed.baseRef === pr.baseRefName ? pr.intoDefault : undefined);

/** The commit a poll's observation stands on: the merge commit of a merged PR, else its head. */
const revisionOf = (observed: PrObservation): string | undefined =>
  observed.state === 'merged' ? (observed.mergeSha ?? undefined) : observed.headSha;

/**
 * What the link says of the PR's changes after a poll: the kind this poll read, at the commit it read it at. When the
 * poll could not read the files, the cached kind is kept ONLY for the very same commit (a push, a merge or a close
 * moves the commit, so the old kind no longer describes the PR); anything else is unknown, and unknown is treated as
 * code.
 */
const changesAfter = (
  pr: PrLink,
  observed: PrObservation,
): { readonly changes?: PrChangeKind; readonly changesRevision?: string } => {
  const revision = revisionOf(observed);
  if (observed.changes !== undefined) {
    return { changes: observed.changes, ...(revision === undefined ? {} : { changesRevision: revision }) };
  }
  if (pr.changes !== undefined && revision !== undefined && pr.changesRevision === revision) {
    return { changes: pr.changes, changesRevision: revision };
  }
  return {};
};

/** One link after this poll, and the changes it saw. */
const nextLink = (pr: PrLink, update: PrUpdate, now: string): LinkChange => {
  const observed = update.observed.find(entry => samePr(entry.url, pr.url));
  // Merged as of this poll: what GitHub just said, else what the cache already holds.
  const merged = (observed?.state ?? pr.state) === 'merged';
  const found = update.releases.find(entry => samePr(entry.url, pr.url))?.releasedIn;
  const releasedIn = merged ? (pr.releasedIn ?? found ?? null) : null;
  const into = observed === undefined ? undefined : intoDefaultOf(pr, observed);
  const facts: PrLink =
    observed === undefined
      ? { ...pr, releasedIn }
      : {
          // The cached kind is dropped here and put back only by `changesAfter`, for the same commit.
          ...withoutChanges(pr),
          state: observed.state,
          draft: observed.draft,
          checks: observed.checks,
          ...(observed.checksSha === undefined ? {} : { checksRevision: observed.checksSha }),
          ...(observed.createdAt === undefined && pr.createdAt === undefined
            ? {}
            : { createdAt: observed.createdAt ?? pr.createdAt ?? null }),
          ...changesAfter(pr, observed),
          ...(observed.headRef === undefined ? {} : { headRefName: observed.headRef }),
          ...(observed.baseRef === undefined ? {} : { baseRefName: observed.baseRef }),
          ...(into === undefined ? {} : { intoDefault: into }),
          mergedAt: merged ? observed.mergedAt : null,
          mergeSha: merged ? observed.mergeSha : null,
          releasedIn: merged ? releasedIn : null,
        };
  const stale = pr.polledAt === null || Date.parse(now) - Date.parse(pr.polledAt) >= PR_POLL_LABEL_REFRESH_MS;
  const changed = factsDiffer(pr, facts);
  const relabel = observed !== undefined && stale && facts.state === 'open';
  const link = changed || relabel ? { ...facts, polledAt: now } : pr;
  return {
    link,
    closedUnmerged: link.state === 'closed' && pr.state !== 'closed',
    turnedRed: link.state === 'open' && link.checks === 'failing' && pr.checks !== 'failing',
    newlyMerged: link.state === 'merged' && pr.state !== 'merged',
  };
};

/**
 * One poll applied to one task, by the daemon: the automatic links, the refreshed cache and the notes.
 * `task: null` when nothing changed.
 */
export const applyPrUpdate = (task: Task, update: PrUpdate, context: TaskContext): PrUpdateOutcome => {
  requireStanding('trigger', context.standing, task);
  const ref = formatTaskRef(task);
  let next = task;
  for (const candidate of update.link) {
    const again = reassociation(
      next,
      candidate.url,
      context.now,
      update.observed.find(entry => samePr(entry.url, candidate.url)),
    );
    if (again.kind === 'live') continue;
    if (again.kind === 'refused') continue;
    if (again.kind === 'move') {
      // The kept branch's open PR is linked again for the spec that stands; the older version's row stays as history.
      next = withEvent(next, { type: 'linked', field: 'pr', value: candidate.url }, context);
      next = withEvent(
        next,
        {
          type: 'note',
          text: `PR #${String(again.row.number)} linked again automatically for spec version ${String(next.work.spec?.version ?? 1)}: ${candidate.because}`,
        },
        context,
      );
      next = { ...next, links: { ...next.links, prs: [...prHistory(next), again.row] } };
      continue;
    }
    const link = unpolled(candidate.url);
    if (link === null) continue;
    next = withEvent(next, { type: 'linked', field: 'pr', value: candidate.url }, context);
    next = withEvent(
      next,
      { type: 'note', text: `PR #${link.number} linked automatically: ${candidate.because}` },
      context,
    );
    next = { ...next, links: { ...next.links, prs: [...prHistory(next), { ...link, ...linkedUnder(next.work) }] } };
  }
  const polled = prHistory(next).map(pr => nextLink(pr, update, context.now));
  // A row linked again for the spec that stands whose PR GitHub says merged BEFORE that link is the older version's merge: it is
  // dropped (the older row keeps the record), never counted as the revised spec's build.
  const allChanges = polled.filter(change => {
    // A row linked again for the revised spec must come from the branch the task keeps: a poll that names another branch removes it
    // (the older version's row stays as the record), so that PR's merge or checks never reach this spec's build.
    const kept = next.links.branch;
    if (
      change.link.reassociatedAt !== undefined &&
      change.link.headRefName !== undefined &&
      kept !== null &&
      change.link.headRefName !== kept
    ) {
      next = withEvent(
        next,
        {
          type: 'note',
          text: `PR #${String(change.link.number)} was opened from ${change.link.headRefName}, not the task's kept branch ${kept}: it is not linked again for spec version ${String(next.work?.spec?.version ?? 1)}`,
        },
        context,
      );
      return false;
    }
    if (!staleRelink(change.link)) return true;
    next = withEvent(
      next,
      {
        type: 'note',
        text: `PR #${String(change.link.number)} merged before it was linked again for spec version ${String(next.work.spec?.version ?? 1)}, so it cannot build the revised spec: link the PR that carries it`,
      },
      context,
    );
    return false;
  });
  const prs = allChanges.map(change => change.link);
  // Every row is kept fresh (it is the record), but only the PRs of the spec that stands nudge, trigger and move the task.
  const changes = allChanges.filter(change => prCoversSpec(change.link, next.work) && !provisionalPr(change.link));
  const linksChanged = prs.length !== prHistory(next).length || prs.some((pr, index) => pr !== prHistory(next)[index]);
  if (linksChanged) next = { ...next, links: { ...next.links, prs } };
  const nudges: PrNudge[] = [];
  for (const change of changes) {
    const name = `PR #${change.link.number}`;
    if (change.closedUnmerged) {
      next = withEvent(next, { type: 'note', text: `${name} was closed without merging` }, context);
      nudges.push({
        reason: 'closed-unmerged',
        message: `${ref} ${name} was closed without merging. Reopen it, link its replacement, or drop the task.`,
      });
    }
    // A task still in Triage (his ask nobody triaged, a task held under it, or one waiting for its spec and his yes): a merge moves
    // nothing there, so the ferret (or its lead) is told, never left in silence.
    const held = change.newlyMerged
      ? heldInNew(
          next,
          chainOf(next, id => context.index.get({ id })),
        )
      : undefined;
    if (held !== undefined) {
      nudges.push({
        reason: 'merged-held',
        message: `${ref} ${name} merged, but ${ref} ${next.work.stage === 'spec' ? 'has no plan yet' : 'is still in Triage'}, so nothing moves it. ${held.sentence}`,
      });
    }
    if (change.turnedRed) {
      nudges.push({
        reason: 'ci-failing',
        message: `${ref} ${name} CI is red. Fix it, or note on the task why it can stay red.`,
      });
    }
  }
  return { task: next === task ? null : next, nudges };
};
