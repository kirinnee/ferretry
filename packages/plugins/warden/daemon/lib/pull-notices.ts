/**
 * A PULL REQUEST SOMEBODY SHOULD HAVE TAKEN (docs/board.md "A pull request waits for nobody"). The Board keeps the clock and sends the messages; the Warden says
 * which step comes, because it knows WHY the ferret is silent: one that can not work now is not woken a second time, its lead hears at once. No model is asked.
 *
 * Pure.
 */
import type { PullNoticeDue, PullNoticeLeft, PullNoticesWay } from '@ferretry/plugin-board/contract';
import type { StuckRow } from './stuck-work.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** Whether a message would help nobody: its account is spent or signed out, or it stands before a question. */
const cannotWork = ({ state }: WardenSessionView): boolean =>
  state.status === 'rate_limited' ||
  state.status === 'login_ended' ||
  (state.turnState === 'needs-input' && !isTerminalStatus(state.status));

/** The step for one notice. `mayNudge`: whether the owner lets the Warden write to a ferret by itself; when not, the owner is the lead. */
export const pullNoticeStep = (
  due: PullNoticeDue,
  view: WardenSessionView | undefined,
  mayNudge: boolean,
): PullNoticeDue['next'] => {
  if (!mayNudge) return 'owner';
  return due.next === 'again' && view !== undefined && cannotWork(view) ? 'lead' : due.next;
};

/** What is left for the owner, as rows of the one item "Stuck work". */
export const pullNoticeRows = (left: readonly PullNoticeLeft[]): readonly StuckRow[] =>
  left.map(each => ({
    key: `pull-notice:${String(each.n)}`,
    line: `${each.line} Whoever leads it was told and did not take it.`,
    since: each.since,
  }));

export interface PullNoticesLookPorts {
  /** The Board's way up; absent while the Board is off, or is one that has none. */
  readonly way: () => PullNoticesWay | undefined;
  readonly fleet: () => Promise<readonly WardenSessionView[]>;
  readonly enabled: () => Promise<boolean>;
  readonly mayNudge: () => Promise<boolean>;
  readonly offline: () => Promise<boolean>;
  readonly log: (type: string, data: Readonly<Record<string, string | number>>) => void;
}

/** One look. A Warden that is off does not ask, and the Board goes on alone; while the internet is down it asks and takes no step. */
export const lookAtPullNotices = async (ports: PullNoticesLookPorts): Promise<void> => {
  try {
    const way = ports.way();
    if (way === undefined || !(await ports.enabled())) return;
    const due = await way.due();
    if (due.length === 0 || (await ports.offline())) return;
    const [fleet, mayNudge] = await Promise.all([ports.fleet(), ports.mayNudge()]);
    const views = new Map(fleet.map(view => [view.config.id as string, view]));
    const steps = due.map(each => ({ n: each.n, next: pullNoticeStep(each, views.get(each.ferret), mayNudge) }));
    await way.go(steps);
    for (const next of ['again', 'lead', 'owner'] as const) {
      const notices = steps.filter(each => each.next === next).length;
      if (notices > 0) ports.log('warden.pull_notices_step', { next, notices });
    }
  } catch (error) {
    ports.log('warden.pull_notices_failed', { reason: error instanceof Error ? error.message : 'it was refused' });
  }
};
