/**
 * A PULL REQUEST SOMEBODY SHOULD HAVE TAKEN (docs/board.md "A pull request waits for nobody"). The Board keeps the clock and sends the messages; the Warden says
 * which step comes, because it knows WHY the ferret is silent: one that can not work now is not woken a second time, its lead hears at once. No model is asked.
 *
 * Pure.
 */
import type { BoardApi, PullNoticeDue, PullNoticeLeft, PullNoticesWay } from '@ferretry/plugin-board/contract';
import { type StuckRow, taskFerret } from './stuck-work.ts';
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

/** The ferret that holds the task each pull request hangs on (its assignee, else its owner). A pull request with no task, or a task the Board no longer has, has no entry. */
export const holdersOf = async (
  left: readonly PullNoticeLeft[],
  board: Pick<BoardApi, 'card'>,
): Promise<ReadonlyMap<string, string>> => {
  const tasks = [...new Set(left.flatMap(each => each.task ?? []))];
  const cards = await Promise.all(tasks.map(async task => [task, await board.card(task)] as const));
  return new Map(cards.flatMap(([task, card]) => (card === undefined ? [] : [[task, taskFerret(card)] as const])));
};

/** What is left for the owner, as rows of "Stuck work": each on the ferret that holds its task, else (no ferret named) on the machine. */
export const pullNoticeRows = (
  left: readonly PullNoticeLeft[],
  holders: ReadonlyMap<string, string> = new Map(),
): readonly StuckRow[] =>
  left.map(each => {
    const ferret = each.task === undefined ? undefined : holders.get(each.task);
    return {
      key: `pull-notice:${String(each.n)}`,
      title: each.title,
      name: each.name,
      line: each.line,
      since: each.since,
      ...(ferret === undefined ? {} : { ferret }),
    };
  });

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
