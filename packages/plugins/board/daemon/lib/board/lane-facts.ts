/**
 * WHERE PR FACTS PUT A TASK: the one owner of that decision (`board-design.md` §3.1).
 *
 * GitHub owns what a PR is; the lane a task sits in must never disagree with it. A move driven by an EVENT
 * (a PR just merged) can be missed — the daemon was off, the task was refiled after the merge, the PR was
 * linked late — so every place a fact can be stale (the watcher's poll, a refile, an import, a link) asks
 * {@link laneFromFacts} where the facts say the task belongs, instead of waiting for the event.
 *
 * - **Facts, not lanes.** The answer is read off the task's PRs, most advanced first: all merged and in a
 *   release → the lane `release.published` enters (Released · to test), and, in a set that still has one, the
 *   lane `release.running` enters once this machine runs that release (no shipped template has one); any
 *   merged with none open → `pr.merged`; any open → `pr.ready` (`pr.opened` while all are drafts). A lane
 *   set that lacks the lane a fact names falls back to the next fact down.
 * - **Forward only (&F6753).** A fact never moves a task backward, sideways, or out of a lane it has already reached: a
 *   task at or past the lane stays, and an open PR beside a merged one changes nothing (it once pulled a shipped task
 *   back to Review three times in two hours). A task in `shipped` or `verify` is moved only by the release facts
 *   (`release.published`, `release.running`), which go forward.
 * - **A send-back wins.** The latest reopen, or move BACK, by a person or a ferret (not the daemon) is newer than a fact
 *   unless the fact happened after it: a merge is dated by `mergedAt`, a release by its `at`, an open PR by
 *   `createdAt`. A fact with no date is older, and a merge from before the send-back is spent: a release counts only
 *   for PRs merged after it. So a task sent back stays there until a PR event NEWER than that move says otherwise. A
 *   FORWARD move (a manual one, a gate the owner passed, a removed lane's refile) masks nothing: a task never sits
 *   behind its own PR, however late the PR was linked.
 * - **Gates are for decisions, not facts.** A fact moves a task through an `ownerGate` lane, forward out of
 *   Plan/Design or back out of Released · to test. It never enters an owner-gated `closed` lane, nor any
 *   `closed` lane in a set with a `verify` lane: only the owner closes there.
 * - **No opinion** is `null`: the task is dropped or closed, has no PR to say anything, or is already where
 *   its facts put it.
 */
import { compareVersions } from './versions.ts';
import {
  type Task,
  categoryOf,
  isBackwardMove,
  type Lane,
  type LaneSet,
  type LaneTrigger,
  laneForTrigger,
  type PrLink,
  type Workflow,
} from '../../../contract/index.ts';

/** What the facts are: the task's PRs as cached, and the version this machine runs (`null` when unknown). */
export interface LaneFacts {
  readonly prs: readonly PrLink[];
  readonly runningVersion: string | null;
}

/** Where the facts put a task, and the words that say why. */
export interface FactMove {
  readonly lane: Lane;
  /** The trigger whose lane this is: `laneForTrigger(laneSet, workflow, trigger)` is `lane`. */
  readonly trigger: LaneTrigger;
  readonly reason: string;
}

/** The triggers a fact fires, as opposed to a person or a ferret deciding: their moves are never news. */
export const FACT_TRIGGERS: ReadonlySet<LaneTrigger> = new Set<LaneTrigger>([
  'pr.opened',
  'pr.ready',
  'ci.green',
  'pr.merged',
  'release.published',
  'release.running',
]);

interface Candidate {
  readonly trigger: LaneTrigger;
  readonly reason: string;
  /** When the fact happened; `null` when GitHub did not say, which counts as older than any move. */
  readonly atMs: number | null;
}

/** When the task was last sent back by a person or a ferret (a reopen, or a move to an earlier lane); forward moves never count. */
export const lastSentBackMs = (task: Task): number | null => {
  let latest: number | null = null;
  for (const event of task.history) {
    const back = event.type === 'reopened' || (event.type === 'moved' && event.backward && event.auto !== true);
    const at = Date.parse(event.at);
    if (back && !Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
};

/** Whether a PR merged before the task was sent back: that merge is spent, and says nothing of where it belongs now. */
export const mergedBefore = (mergedAt: string | null | undefined, sentBack: number | null): boolean => {
  if (sentBack === null || mergedAt === null || mergedAt === undefined) return false;
  const merged = Date.parse(mergedAt);
  return !Number.isNaN(merged) && merged <= sentBack;
};

/** The PRs that can still say where the task belongs: not closed unmerged, and not merged before it was sent back. */
const livePrs = (task: Task, prs: readonly PrLink[]): readonly PrLink[] => {
  const sentBack = lastSentBackMs(task);
  return prs.filter(pr => pr.state !== 'closed' && !(pr.state === 'merged' && mergedBefore(pr.mergedAt, sentBack)));
};

const named = (prs: readonly PrLink[]): string => `PR ${prs.map(pr => `#${String(pr.number)}`).join(', ')}`;

/** The newest time among the PRs' dates, or `null` when any of them has none (an undated fact is old). */
const latestMs = (dates: readonly (string | null | undefined)[]): number | null => {
  const times = dates.map(date => (date === null || date === undefined ? Number.NaN : Date.parse(date)));
  return times.length === 0 || times.some(Number.isNaN) ? null : Math.max(...times);
};

/** The facts as candidates, most advanced first. */
const candidatesOf = (live: readonly PrLink[], running: string | null): readonly Candidate[] => {
  const open = live.filter(pr => pr.state === 'open');
  const merged = live.filter(pr => pr.state === 'merged');
  if (open.length > 0) {
    const ready = open.filter(pr => !pr.draft);
    const atMs = latestMs(open.map(pr => pr.createdAt));
    const opened: Candidate = { trigger: 'pr.opened', reason: `${named(open)} open`, atMs };
    return ready.length > 0
      ? [{ trigger: 'pr.ready', reason: `${named(ready)} ready for review`, atMs }, opened]
      : [opened];
  }
  if (merged.length === 0) return [];
  const candidates: Candidate[] = [];
  const mergedMs = latestMs(merged.map(pr => pr.mergedAt));
  const releases = live.flatMap(pr => (pr.state === 'merged' && pr.releasedIn !== null ? [pr.releasedIn] : []));
  if (releases.length === live.length) {
    const first = releases[0];
    const releasedMs = latestMs(releases.map(release => release.at));
    if (running !== null && first !== undefined) {
      const runsAll = releases.every(release => (compareVersions(running, release.version) ?? -1) >= 0);
      if (runsAll) {
        candidates.push({
          trigger: 'release.running',
          reason: `this machine runs ${running}, which includes ${first.version}`,
          atMs: releasedMs,
        });
      }
    }
    if (first !== undefined) {
      candidates.push({
        trigger: 'release.published',
        reason: `${named(live)} released in ${releases.map(release => release.version).join(', ')}`,
        atMs: releasedMs,
      });
    }
  }
  candidates.push({ trigger: 'pr.merged', reason: `${named(merged)} merged`, atMs: mergedMs });
  return candidates;
};

/** Whether a fact may take a task into this lane: nothing the owner alone decides. */
const factMayEnter = (lane: Lane, laneSet: LaneSet): boolean =>
  lane.category !== 'closed' ||
  (lane.ownerGate !== true && !laneSet.lanes.some(candidate => candidate.category === 'verify'));

/**
 * The lane the task's PR facts put it in, or `null` for no opinion (see the file header). Pure and total:
 * a lane id the set does not know, or a workflow with no lane for the fact, is no opinion.
 */
export const laneFromFacts = (task: Task, laneSet: LaneSet, workflow: Workflow, facts: LaneFacts): FactMove | null => {
  if (task.dropped !== null) return null;
  const category = categoryOf(laneSet, task.laneId);
  if (!category.ok || category.value === 'closed') return null;
  const manual = lastSentBackMs(task);
  for (const candidate of candidatesOf(livePrs(task, facts.prs), facts.runningVersion)) {
    if (manual !== null && (candidate.atMs === null || candidate.atMs <= manual)) continue;
    const found = laneForTrigger(laneSet, workflow, candidate.trigger);
    if (!found.ok || found.value === null || !factMayEnter(found.value, laneSet)) continue;
    if (found.value.id === task.laneId) return null;
    const backward = isBackwardMove(laneSet, task.laneId, found.value.id);
    if (!backward.ok || backward.value) return null;
    return { lane: found.value, trigger: candidate.trigger, reason: candidate.reason };
  }
  return null;
};
