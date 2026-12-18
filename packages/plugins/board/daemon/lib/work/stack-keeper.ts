/**
 * KEEPING THE STACK (Work wiring E23): writes the `stack-after` rows a spec's `Repos` section stands for, and tells a stacked
 * task's lead to retarget its PR once the task below merged. The rules are `stack.ts` and `contract/work/repos.ts`; this
 * file only reads the board and asks the service to write, as the daemon, through its ordinary `act` (so every row passes
 * the same checks a hand-written block does: the one-block-per-target rule, the cycle check, the history event).
 *
 * Two entries, both safe to repeat:
 * - {@link StackKeeper.reconcile}: one task, after its spec was saved (the spec save calls it; the sweep calls it too, so a row
 *   missing for any reason is written within a minute). A spec whose `Repos` section cannot be read changes nothing and says why.
 * - {@link StackKeeper.tick}: every open make task with a spec, then the retarget notes. Each failure is reported and the rest goes on.
 */
import {
  type Task,
  type TaskActionRequest,
  type TaskId,
  factsOf,
  formatTaskRef,
  parseRepos,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';
import type { BoardDiagnostics, BoardStore } from '../board/ports.ts';
import { openIndex } from '../board/working-index.ts';
import {
  STACK_EVENT,
  STACK_KIND,
  retargetBaseOf,
  stackChange,
  stackNote,
  stackTargets,
  type StackTarget,
} from './stack.ts';

export interface StackKeeperPorts {
  readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf' | 'get'>;
  readonly machineId: () => string;
  /** The board's ordinary action, as the daemon; `requestId` makes a retry one write. */
  readonly act: (id: TaskId, request: TaskActionRequest, requestId?: string) => Promise<unknown>;
  readonly diagnostics: BoardDiagnostics;
}

/** What one reconcile did to one task. */
export interface StackReport {
  readonly added: readonly TaskId[];
  readonly removed: readonly TaskId[];
  /** Why nothing could be settled for this task, in words for its lead (an unreadable `Repos` line, an ambiguous base, a cycle). */
  readonly problems: readonly string[];
}

const NOTHING: StackReport = { added: [], removed: [], problems: [] };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A task the keeper may write to: Work make work that is neither dropped nor done. */
const isLive = (task: Task): boolean =>
  task.work?.kind === 'make' && task.dropped === null && task.work.stage !== 'done';

export class StackKeeper {
  constructor(private readonly ports: StackKeeperPorts) {}

  /** The branch a lower task's own spec merges that repo into (`null`: the integration branch, or no spec text to read). */
  private async baseOfLower(lower: Task, repo: string): Promise<string | null> {
    const markdown = (await this.ports.store.get(lower.id))?.work?.spec?.markdown;
    const read = markdown === undefined ? undefined : parseRepos(markdown);
    return read?.ok === true ? (read.repos.find(line => line.repo === repo)?.base ?? null) : null;
  }

  /** Brings one task's `stack-after` rows in line with the `Repos` section of its spec. */
  async reconcile(id: TaskId, board?: BoardIndex): Promise<StackReport> {
    const task = await this.ports.store.get(id);
    const markdown = task?.work?.spec?.markdown;
    if (task === undefined || !isLive(task) || markdown === undefined) return NOTHING;
    const read = parseRepos(markdown);
    if (!read.ok) return { ...NOTHING, problems: [`${formatTaskRef(task)}: ${read.problem}`] };
    const index = board ?? (await openIndex(this.ports.store, this.ports.machineId()));
    const found = stackTargets(task, read.repos, index);
    if (!found.ok) return { ...NOTHING, problems: [found.problem] };
    const change = stackChange(task, found.targets, read.repos, index, factsOf(task).released);
    const removed: TaskId[] = [];
    const added: TaskId[] = [];
    const problems: string[] = [];
    for (const on of change.remove) {
      await this.ports
        .act(id, { action: 'unblock', kind: STACK_KIND, on, reason: 'the spec no longer names that base branch' })
        .then(
          () => removed.push(on.id),
          (error: unknown) =>
            problems.push(
              `${formatTaskRef(task)} could not drop its wait on ${formatTaskRef(on)}: ${messageOf(error)}`,
            ),
        );
    }
    for (const target of change.add) {
      await this.put(task, target).then(
        () => added.push(target.on.id),
        (error: unknown) =>
          problems.push(`${formatTaskRef(task)} could not wait on ${formatTaskRef(target.on)}: ${messageOf(error)}`),
      );
    }
    return { added, removed, problems };
  }

  private async put(task: Task, target: StackTarget): Promise<void> {
    const lower = await this.ports.store.get(target.on.id);
    const base = lower === undefined ? null : await this.baseOfLower(lower, target.repo);
    await this.ports.act(task.id, {
      action: 'block',
      kind: STACK_KIND,
      on: target.on,
      freedBy: STACK_EVENT,
      reason: stackNote(base),
    });
  }

  /**
   * Once the task below merged, the lead of each stacked task is told in a card note where to retarget its PR, and the spent wait
   * is freed (`unblock`, its history event kept). The note is one write per (task, lower task, merge): the request id names them,
   * and a freed row is not seen again, so a tick that runs again, or twice, writes it once.
   */
  async retargetNotes(board: BoardIndex): Promise<readonly TaskId[]> {
    const noted: TaskId[] = [];
    for (const task of board.cards.filter(isLive)) {
      for (const dependency of task.dependsOn) {
        const base = retargetBaseOf(dependency);
        const lower = board.get(dependency.task);
        const merged = lower?.links.prs.find(pr => pr.state === 'merged');
        if (base === null || lower === undefined || merged === undefined) continue;
        if (dependency.freedAt !== undefined || dependency.override !== undefined) continue;
        const open = task.links.prs.filter(pr => pr.state !== 'merged' && pr.state !== 'closed').map(pr => pr.url);
        const text = `Retarget ${open.length === 0 ? 'its PR' : open.join(', ')} onto ${base}: ${formatTaskRef(lower)} merged.`;
        const told = await this.ports
          .act(
            task.id,
            { action: 'note', text },
            `stack-retarget:${task.id}:${lower.id}:${merged.mergeSha ?? merged.url}`,
          )
          .then(
            () => true,
            (error: unknown) => {
              this.ports.diagnostics.warn(
                `board: could not note the retarget on ${formatTaskRef(task)}: ${messageOf(error)}`,
              );
              return false;
            },
          );
        if (!told) continue;
        noted.push(task.id);
        // The row has done its work: freeing it is what makes the note ONE write, whatever became of the request receipts.
        await this.ports
          .act(task.id, {
            action: 'unblock',
            kind: STACK_KIND,
            on: dependency.task,
            reason: `${formatTaskRef(lower)} merged`,
          })
          .catch((error: unknown) =>
            this.ports.diagnostics.warn(
              `board: could not free the stack wait of ${formatTaskRef(task)}: ${messageOf(error)}`,
            ),
          );
      }
    }
    return noted;
  }

  /** One sweep: every live make task with a spec is reconciled, then the retarget notes are written. */
  async tick(signal?: AbortSignal): Promise<void> {
    const index = await openIndex(this.ports.store, this.ports.machineId());
    for (const task of index.cards.filter(each => isLive(each) && each.work?.spec !== undefined)) {
      signal?.throwIfAborted();
      await this.reconcile(task.id, index).then(
        report => {
          for (const problem of report.problems) this.ports.diagnostics.warn(`board: stack: ${problem}`);
        },
        (error: unknown) => this.ports.diagnostics.warn(`board: stack: ${formatTaskRef(task)}: ${messageOf(error)}`),
      );
    }
    signal?.throwIfAborted();
    await this.retargetNotes(await openIndex(this.ports.store, this.ports.machineId()));
  }
}
