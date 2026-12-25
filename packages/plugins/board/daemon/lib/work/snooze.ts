/**
 * WHETHER A SNOOZED TASK WAKES, judged from facts. Pure: the caller hands over the instant and what is known of the pull requests,
 * tasks and releases its ends name. The first end that came wakes it. An end that can never come (a pull request closed unmerged, a
 * task that was dropped or is gone) is DEAD; when every end is dead the task stays asleep and somebody is asked, because starting
 * costs money and nobody said yes to starting on a wait that failed. What cannot be read right now is neither: it waits.
 */
import { type SnoozeEnd, type WorkSnooze, snoozeEndWords } from '../../../contract/index.ts';
import { compareVersions } from '../board/versions.ts';

export interface SnoozeFacts {
  readonly now: string;
  /** What GitHub last said of a pull request; `undefined` when it has not answered yet. */
  readonly pr: (repo: string, number: number) => 'open' | 'merged' | 'closed' | undefined;
  /** Where a task of this machine stands: `ended` when it was dropped, failed, superseded or is gone. */
  readonly task: (id: string) => 'open' | 'done' | 'ended';
  /** The published releases of a repository (none named: the project's own) as last read; `undefined` when none was read yet. */
  readonly releases: (
    repo: string | undefined,
  ) => readonly { readonly version: string; readonly publishedAt: string }[] | undefined;
}

type EndState = 'waiting' | 'came' | 'dead';

export type SnoozeVerdict =
  | { readonly kind: 'asleep'; readonly states: readonly EndState[] }
  | { readonly kind: 'woke'; readonly end: SnoozeEnd; readonly reason: string }
  | { readonly kind: 'never'; readonly states: readonly EndState[]; readonly reasons: readonly string[] };

const releaseCame = (end: Extract<SnoozeEnd, { kind: 'release' }>, since: string, facts: SnoozeFacts): boolean =>
  (facts.releases(end.repo) ?? []).some(release => {
    if (end.version === undefined) return Date.parse(release.publishedAt) > Date.parse(since);
    const order = compareVersions(release.version, end.version);
    // A higher version counts as well: the one that was named may have been skipped.
    return order === 0 || order === 1;
  });

const stateOf = (end: SnoozeEnd, since: string, facts: SnoozeFacts): EndState => {
  switch (end.kind) {
    case 'time':
      return Date.parse(end.at) <= Date.parse(facts.now) ? 'came' : 'waiting';
    case 'merged': {
      const pr = facts.pr(end.repo, end.number);
      return pr === 'merged' ? 'came' : pr === 'closed' ? 'dead' : 'waiting';
    }
    case 'done': {
      const task = facts.task(end.task);
      return task === 'done' ? 'came' : task === 'ended' ? 'dead' : 'waiting';
    }
    case 'release':
      return releaseCame(end, since, facts) ? 'came' : 'waiting';
  }
};

/** What happened, for the history and for the ferret: "pull request 41 is merged". */
const cameWords = (end: SnoozeEnd): string => (end.kind === 'time' ? 'its time has come' : snoozeEndWords(end));

const deadWords = (end: SnoozeEnd): string => {
  if (end.kind === 'merged') return `pull request ${String(end.number)} was closed without a merge`;
  if (end.kind === 'done') return `&${end.task} ended without being done`;
  return `${snoozeEndWords(end)} can never come`;
};

export const judgeSnooze = (snooze: Pick<WorkSnooze, 'since' | 'ends'>, facts: SnoozeFacts): SnoozeVerdict => {
  const states = snooze.ends.map(end => stateOf(end, snooze.since, facts));
  const came = snooze.ends[states.indexOf('came')];
  if (came !== undefined) return { kind: 'woke', end: came, reason: cameWords(came) };
  if (states.every(state => state === 'dead')) return { kind: 'never', states, reasons: snooze.ends.map(deadWords) };
  return { kind: 'asleep', states };
};
