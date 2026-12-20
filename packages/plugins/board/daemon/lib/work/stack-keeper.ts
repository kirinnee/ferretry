/**
 * KEEPING THE STACK (Work wiring E23): writes the `stack-after` rows a spec's `Repos` section stands for, and tells a stacked
 * task's lead to retarget its PR once the task below merged. The rules are `stack.ts` and `contract/work/repos.ts`; this
 * file only reads the board and asks the service to write, as the daemon, through its ordinary `act` (so every row passes
 * the same checks a hand-written block does: the one-block-per-target rule, the cycle check, the history event).
 *
 * Two entries, both safe to repeat:
 * - {@link StackKeeper.reconcile}: one task. The sweep calls it every tick and `BoardService.mergeGate` calls it for the PR's merge unit before it
 *   answers (no spec save path exists yet: E3 builds it and calls this), so a row is written, and an unreadable `Repos` line is warned
 *   about, no later than the next tick or gate read, and nothing is refused at the save. A spec whose `Repos` section cannot be read changes
 *   nothing and says why.
 * - {@link StackKeeper.tick}: every open make task with a spec, then the retarget notes. Each failure is reported and the rest goes
 *   on, and a problem is warned about ONCE per (task, problem) until it changes, not on every tick it stands.
 */
import {
  currentPrs,
  type Task,
  type TaskActionRequest,
  type TaskId,
  factsOf,
  formatTaskRef,
  parseRepos,
  type RepoLine,
} from '../../../contract/index.ts';
import type { BoardIndex } from '../board/graph.ts';
import type { BoardDiagnostics, BoardStore } from '../board/ports.ts';
import { openIndex } from '../board/working-index.ts';
import {
  STACK_EVENT,
  STACK_KIND,
  STACK_ROW_NOTE,
  ownedStackRows,
  retargetBase,
  stackChange,
  stackedOn,
  worksOn,
  type StackedOn,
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

/** What a ferret's brief says of where its change merges: the spec's repo lines and each task it must wait for. */
export interface MergeTarget {
  readonly repos: readonly RepoLine[];
  readonly stacked: readonly StackedOn[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A task the keeper may write to: Work make work that is neither dropped nor done. */
const isLive = (task: Task): boolean =>
  task.work?.kind === 'make' && task.dropped === null && task.work.stage !== 'done';

const sameRepo = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

export class StackKeeper {
  /** What each task was last warned about (its problems, joined): a problem that stands is said once, and again only when it changes. */
  private readonly warned = new Map<TaskId, string>();

  constructor(private readonly ports: StackKeeperPorts) {}

  /** The repo lines of a task's spec; none for a spec that is missing or cannot be read. */
  private reposOf(task: Task): readonly RepoLine[] {
    const markdown = task.work?.spec?.markdown;
    const read = markdown === undefined ? undefined : parseRepos(markdown);
    return read?.ok === true ? read.repos : [];
  }

  /** The branch a lower task's own CURRENT spec merges that repo into (`null`: the integration branch, or no spec text to read). */
  private async baseOfLower(lower: Task, repo: string | null): Promise<string | null> {
    const stored = await this.ports.store.get(lower.id);
    const lines = this.reposOf(stored ?? lower);
    return lines.find(line => repo === null || sameRepo(line.repo, repo))?.base ?? null;
  }

  /** Brings one task's `stack-after` rows in line with the `Repos` section of its spec. */
  async reconcile(id: TaskId, board?: BoardIndex): Promise<StackReport> {
    const task = await this.ports.store.get(id);
    const markdown = task?.work?.spec?.markdown;
    if (task === undefined || !isLive(task) || markdown === undefined) return NOTHING;
    const index = board ?? (await openIndex(this.ports.store, this.ports.machineId()));
    const found = stackedOn(task, index);
    if (!found.ok) return { ...NOTHING, problems: [found.problem] };
    const change = stackChange(task, found, index, factsOf(task).released);
    const removed: TaskId[] = [];
    const added: TaskId[] = [];
    const problems: string[] = change.shadowed.map(
      ({ target, kind }) =>
        `${formatTaskRef(task)} is stacked on ${formatTaskRef(target.on)} (${target.repo} into ${target.branch}) but already waits on it for ${kind}, and a task holds one wait per target: free that wait and the stack wait is written; until then only it holds the PR`,
    );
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
    // A wait a person wrote whose event already happened holds nothing: free it so the row can take its place.
    const freed = new Set<TaskId>();
    for (const { on, kind } of change.spent) {
      await this.ports
        .act(id, { action: 'unblock', kind, on, reason: 'its event happened: the stack wait replaces it' })
        .then(
          () => freed.add(on.id),
          (error: unknown) =>
            problems.push(
              `${formatTaskRef(task)} could not free its ${kind} wait on ${formatTaskRef(on)}: ${messageOf(error)}`,
            ),
        );
    }
    for (const target of change.add.filter(
      each => !change.spent.some(wait => wait.on.id === each.on.id) || freed.has(each.on.id),
    )) {
      await this.ports
        .act(task.id, {
          action: 'block',
          kind: STACK_KIND,
          on: target.on,
          freedBy: STACK_EVENT,
          reason: STACK_ROW_NOTE,
        })
        .then(
          () => added.push(target.on.id),
          (error: unknown) =>
            problems.push(`${formatTaskRef(task)} could not wait on ${formatTaskRef(target.on)}: ${messageOf(error)}`),
        );
    }
    return { added, removed, problems };
  }

  /**
   * Where a task's change merges and what must merge first, for its brief: the spec's repo lines, and for each stack wait that
   * still stands the task below with where this PR goes once that one merged (read now, from the task below, never from the row).
   */
  async mergeTarget(id: TaskId): Promise<MergeTarget> {
    const task = await this.ports.store.get(id);
    if (task === undefined) return { repos: [], stacked: [] };
    const repos = this.reposOf(task);
    const stacked: StackedOn[] = [];
    for (const row of ownedStackRows(task)) {
      const lower = await this.ports.store.get(row.task.id);
      if (lower === undefined) continue;
      const line = repos.find(each => each.base !== null && worksOn(lower, each.repo, each.base));
      const repo = line?.repo ?? null;
      stacked.push({ task: row.task, retarget: retargetBase(lower, repo, await this.baseOfLower(lower, repo)) });
    }
    return { repos, stacked };
  }

  /**
   * Once the task below merged, the lead of each stacked task is told in a card note where to retarget its PR, and the spent wait
   * is freed (`unblock`, its history event kept). The base is decided NOW, from the merged PR's real base (else the task below's
   * current spec): the row holds no base, because the base of the task below moves as a stack merges. The note is one write per
   * (task, lower task, merge): the request id names them, and a freed row is not seen again, so a tick that runs again, or twice,
   * writes it once.
   */
  async retargetNotes(board: BoardIndex): Promise<readonly TaskId[]> {
    const noted: TaskId[] = [];
    for (const task of board.cards.filter(isLive)) {
      for (const dependency of ownedStackRows(task)) {
        const lower = board.get(dependency.task);
        const merged = lower === undefined ? undefined : currentPrs(lower).find(pr => pr.state === 'merged');
        if (lower === undefined || merged === undefined) continue;
        const base = retargetBase(lower, merged.repo, await this.baseOfLower(lower, merged.repo));
        const open = currentPrs(task)
          .filter(pr => pr.state !== 'merged' && pr.state !== 'closed')
          .map(pr => pr.url);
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

  /** Says a task's problems once: again only when they changed, and never again once they are gone. */
  private say(id: TaskId, problems: readonly string[]): void {
    const key = problems.join('\n');
    if (problems.length === 0) this.warned.delete(id);
    else if (this.warned.get(id) !== key) {
      this.warned.set(id, key);
      for (const problem of problems) this.ports.diagnostics.warn(`board: stack: ${problem}`);
    }
  }

  /** One sweep: every live make task with a spec is reconciled, then the retarget notes are written. */
  async tick(signal?: AbortSignal): Promise<void> {
    const index = await openIndex(this.ports.store, this.ports.machineId());
    const seen = new Set<TaskId>();
    for (const task of index.cards.filter(each => isLive(each) && each.work?.spec !== undefined)) {
      signal?.throwIfAborted();
      seen.add(task.id);
      this.say(
        task.id,
        await this.reconcile(task.id, index).then(
          report => report.problems,
          (error: unknown) => [`${formatTaskRef(task)}: ${messageOf(error)}`],
        ),
      );
    }
    for (const id of this.warned.keys()) if (!seen.has(id)) this.warned.delete(id);
    signal?.throwIfAborted();
    await this.retargetNotes(await openIndex(this.ports.store, this.ports.machineId()));
  }
}
