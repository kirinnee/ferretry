/**
 * SETTLING THE BOARD'S CLASH QUEUE (docs/design/clash-queue.md). One write can change which merges wait on which anywhere on the
 * board, so after every write that moved what the queue judges, every task that claims is settled again (`settleClashes`),
 * each by its own daemon write, until none changes. The loop lives here, beside the queue; the service only hands in its ports.
 *
 * Two rules keep it honest:
 * - WHEN: from what the write CHANGED (`claimsMoved`), never from a list of action names. A drop, a reopen, a reparent, a
 *   move to a closed lane, a PR link, a claim, a dependency: whichever write moved a live claim or a unit's rank.
 * - WHAT: the board the merge gate reads (`openWorking`: the open tasks, the closed children of any task read, and what they
 *   name), through ONE shared read (`openIndex`), for the scan and for the re-judge inside each write. The settle can
 *   never see a narrower board than the gate, so a wait the gate holds is never retired or missed because its helper closed.
 */
import { factsOf, endedUnbuilt, type BoardProjectId, type Task, type TaskId } from '../../../contract/index.ts';
import { settleClashes } from './clash-queue.ts';
import type { LaneSets } from './graph.ts';
import type { BoardStore } from './ports.ts';
import { openIndex } from './working-index.ts';

/** How many writes one settle may make; each writes one task and adds at most its clash waits, so the bound only guards a rule that never ends. */
export const MAX_SETTLE_ROUNDS = 1000;

/** What a task is judged by in the queue: its claims, whether it is live, where it hangs, what it waits on, what it ships, and whether it shipped. */
const judged = (task: Task): string =>
  JSON.stringify([
    task.files,
    task.dropped,
    task.parent,
    task.dependsOn,
    task.links.prs,
    task.laneId,
    task.work?.stage,
    task.work?.milestones,
    endedUnbuilt(task),
  ]);

/** Whether a write moved anything the clash queue judges: the live claims of the task or the rank of its unit. */
export const claimsMoved = (before: Task, after: Task): boolean => before !== after && judged(before) !== judged(after);

/** What the settler needs: the store to read the gate's board, and the service's own write. */
export interface SettlerPorts {
  readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>;
  readonly machineId: string;
  readonly laneSetsOf: (projects: readonly BoardProjectId[]) => Promise<LaneSets>;
  readonly now: () => string;
  /**
   * The one write of a task, inside the dependency section: `decide` gets the stored task (`undefined` when it vanished) and
   * answers the task to store, or `null` to leave it. Answers the task as written, or `null`.
   */
  readonly write: (id: TaskId, decide: (current: Task | undefined) => Promise<Task | null>) => Promise<Task | null>;
  /** Tells the board a daemon write landed (the changes feed, the gate item). */
  readonly written: (task: Task) => Promise<void>;
}

/** Whether a task has anything to settle: claims, or claim waits the claims may no longer ask for. */
const claims = (task: Task): boolean =>
  task.dropped === null && (task.files.length > 0 || factsOf(task).claimWaits.length > 0);

/**
 * Settles every task on the board the gate reads, one daemon write at a time, the board read again after each one so a wait
 * written for one is seen by the next. Ends when no task changes (the written task too: a neighbour's wait taken out may free
 * it). Runs inside the board-wide dependency section.
 */
export const settleBoard = async (ports: SettlerPorts): Promise<void> => {
  // A task the re-judge found settled although the scan did not (a write raced it): left out until something lands.
  const skipped = new Set<TaskId>();
  for (let rounds = 0; rounds < MAX_SETTLE_ROUNDS; rounds += 1) {
    const index = await openIndex(ports.store, ports.machineId);
    const laneSets = await ports.laneSetsOf(index.cards.map(card => card.projectId));
    const now = ports.now();
    const unsettled = index.cards.find(
      card => !skipped.has(card.id) && claims(card) && settleClashes(card, { index, laneSets, now }) !== card,
    );
    if (unsettled === undefined) return;
    const id = unsettled.id;
    const settled = await ports.write(id, async current => {
      if (current === undefined) return null;
      const fresh = await openIndex(ports.store, ports.machineId);
      const next = settleClashes(current, { index: fresh, laneSets, now: ports.now() });
      return next === current ? null : next;
    });
    if (settled === null) {
      skipped.add(id);
      continue;
    }
    skipped.clear();
    await ports.written(settled);
  }
};
