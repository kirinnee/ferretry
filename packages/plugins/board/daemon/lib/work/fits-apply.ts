/**
 * WHAT A YES ALSO DOES (`## Fits with the open work`): `joins &F12` makes the new task a part of &F12 (its child) and
 * `replaces &F9` closes &F9, each ONLY with a yes to the plan, the owner's or its lead's, and each after a look at the task as it is NOW.
 *
 * - `joins`: the task is reparented under &F12 and &F12 gets a note; &F12's plan and rounds are not touched. If &F12 is being built, the
 *   new part waits for it, so two ferrets never work in one place because of a join.
 * - `replaces`: &F9 is dropped with the reason, and what waited on &F9 waits on the new task instead. A task being built is NEVER replaced:
 *   a yes stops no ferret (the plan was refused for it when written, and the look again leaves it out when it started since).
 * - Between the writing and the yes a task may have finished, left the project or started: what no longer fits is NOT done and is told,
 *   the rest of the yes holds.
 *
 * Every write goes through the Board's own task actions, so each carries its own rules (standing, cycle, history), and each has a request id
 * made from the owner's answer, so a replay of the same yes writes nothing twice. A refusal of one write is a sentence, never an exception.
 */
import {
  type BoardProjectId,
  type Task,
  type TaskActionRequest,
  type TaskId,
  formatTaskRef,
} from '../../../contract/index.ts';
import type { FitsLine } from '../../../contract/work/fits.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardCaller } from '../board/authority.ts';
import type { BoardStore } from '../board/ports.ts';
import { partsUnder } from './fits-gate.ts';
import { isBeingBuilt, lookAgain } from './fits-judge.ts';

/** The one write the Board offers on a task: its own `act`, the same the CLI's verbs reach. */
export interface FitsHost {
  act(id: TaskId, request: TaskActionRequest, caller: BoardCaller, requestId?: string): Promise<unknown>;
}

export interface FitsApplied {
  /** What the yes did, one sentence each. */
  readonly done: readonly string[];
  /** What the yes did NOT do, and why, one sentence each. */
  readonly left: readonly string[];
}

/** Whose yes it is, for the stories of the tasks it changes. */
const whose = (caller: BoardCaller): string => (caller.kind === 'ferret' ? 'its lead' : 'the owner');

const NOTHING: FitsApplied = { done: [], left: [] };

const sayRefusal = (what: string, error: unknown): string =>
  `${what}: ${error instanceof BoardError ? error.message : 'the Board could not write it'}`;

export class FitsApply {
  constructor(
    private readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>,
    private readonly host: FitsHost,
  ) {}

  /** Applies the `joins` and `replaces` lines of a plan that got its yes. `key` makes every write replay-safe (the answer's id). */
  async apply(subject: Task, lines: readonly FitsLine[], caller: BoardCaller, key: string): Promise<FitsApplied> {
    const acted = lines.filter(line => line.kind === 'joins' || line.kind === 'replaces');
    if (acted.length === 0) return NOTHING;
    const ids = [...new Set(acted.flatMap(line => (line.task === undefined ? [] : [line.task])))] as TaskId[];
    const found = new Map<string, Task | undefined>((await this.store.many(ids)).map(task => [task.id, task] as const));
    const closing = [
      ...new Set(acted.flatMap(line => (line.kind === 'replaces' && line.task !== undefined ? [line.task] : []))),
    ];
    const parts =
      closing.length === 0 ? new Map<string, readonly Task[]>() : await partsUnder(this.store, closing as TaskId[]);
    const stills = lookAgain(acted, subject, found, id => parts.get(id) ?? []);
    const done: string[] = [];
    const left: string[] = [];
    for (const still of stills) {
      const target = still.line.task === undefined ? undefined : found.get(still.line.task);
      if (still.leftOut !== undefined || target === undefined) {
        left.push(
          still.leftOut ??
            `&${still.line.task ?? '?'} is gone: not ${still.line.kind === 'joins' ? 'joined' : 'replaced'}`,
        );
        continue;
      }
      const result =
        still.line.kind === 'joins'
          ? await this.join(subject, target, caller, key)
          : await this.replace(subject, target, caller, key);
      done.push(...result.done);
      left.push(...result.left);
    }
    if (done.length + left.length > 0) {
      const said = [
        done.length === 0
          ? ''
          : `${caller.kind === 'ferret' ? "the lead's" : "the owner's"} yes also: ${done.join('; ')}`,
        left.length === 0 ? '' : `not done: ${left.join('; ')}`,
      ]
        .filter(part => part !== '')
        .join('. ');
      await this.act(subject.id, { action: 'note', text: said.slice(0, 2000) }, caller, `${key}:note`).catch(
        () => undefined,
      );
    }
    return { done, left };
  }

  private async act(id: TaskId, request: TaskActionRequest, caller: BoardCaller, requestId: string): Promise<void> {
    await this.host.act(id, request, caller, requestId);
  }

  private async join(subject: Task, parent: Task, caller: BoardCaller, key: string): Promise<FitsApplied> {
    const me = formatTaskRef(subject);
    const them = formatTaskRef(parent);
    const done: string[] = [];
    const left: string[] = [];
    try {
      await this.act(
        subject.id,
        {
          action: 'reparent',
          parent: { id: parent.id },
          reason: `joins ${them}: ${whose(caller)} said yes to its plan`,
        },
        caller,
        `${key}:join:${parent.id}`,
      );
      done.push(`${me} is now a part of ${them}`);
    } catch (error) {
      return { done, left: [sayRefusal(`${me} could not become a part of ${them}`, error)] };
    }
    // Two ferrets never work in one place because of a join: a part of a task being built waits for it.
    const alreadyWaits = subject.dependsOn.some(
      dependency => dependency.task.id === parent.id && dependency.freedAt === undefined,
    );
    if (isBeingBuilt(parent) && alreadyWaits) done.push(`${me} waits for ${them}, which is being built`);
    else if (isBeingBuilt(parent)) {
      try {
        await this.act(
          subject.id,
          { action: 'depend', task: { id: parent.id }, until: 'shipped' },
          caller,
          `${key}:join-wait:${parent.id}`,
        );
        done.push(`${me} waits for ${them}, which is being built`);
      } catch (error) {
        left.push(sayRefusal(`${me} could not wait for ${them}`, error));
      }
    }
    await this.act(
      parent.id,
      {
        action: 'note',
        text: `${me} joined this task as a part (${whose(caller)} said yes to its plan); this task's plan and rounds are as they were`,
      },
      caller,
      `${key}:join-note:${parent.id}`,
    ).catch(() => undefined);
    return { done, left };
  }

  private async replace(subject: Task, old: Task, caller: BoardCaller, key: string): Promise<FitsApplied> {
    const me = formatTaskRef(subject);
    const them = formatTaskRef(old);
    const done: string[] = [];
    const left: string[] = [];
    // The new task's own wait on the old one goes first: a closed task would hold it back for ever (and the redirect below would ask it to
    // wait for itself).
    if (subject.dependsOn.some(dependency => dependency.task.id === old.id && dependency.freedAt === undefined)) {
      try {
        await this.act(
          subject.id,
          { action: 'undepend', task: { id: old.id }, reason: `${me} replaces ${them}: it needs no wait for it` },
          caller,
          `${key}:own-undepend:${old.id}`,
        );
      } catch (error) {
        return { done, left: [sayRefusal(`${me} still waits for ${them}, so it was not closed`, error)] };
      }
    }
    try {
      await this.act(
        old.id,
        { action: 'drop', reason: `replaced by ${me}: ${whose(caller)} said yes to its plan` },
        caller,
        `${key}:replace:${old.id}`,
      );
      done.push(`${them} is closed: ${me} replaces it`);
    } catch (error) {
      return { done, left: [sayRefusal(`${them} could not be closed`, error)] };
    }
    // What waited on the old task waits on the new one, so nothing stands behind a task that will never be built.
    for (const waiter of await this.waitersOf(old.id, subject.projectId)) {
      if (waiter.id === subject.id) continue;
      const entry = waiter.dependsOn.find(
        dependency => dependency.task.id === old.id && dependency.freedAt === undefined,
      );
      if (entry === undefined) continue;
      try {
        await this.act(
          waiter.id,
          { action: 'depend', task: { id: subject.id }, until: entry.until },
          caller,
          `${key}:redirect:${waiter.id}`,
        );
        await this.act(
          waiter.id,
          { action: 'undepend', task: { id: old.id }, reason: `${them} was replaced by ${me}` },
          caller,
          `${key}:undepend:${waiter.id}`,
        );
        done.push(`${formatTaskRef(waiter)} now waits for ${me}, not for ${them}`);
      } catch (error) {
        left.push(sayRefusal(`${formatTaskRef(waiter)} still waits for ${them}`, error));
      }
    }
    return { done, left };
  }

  private async waitersOf(id: TaskId, project: BoardProjectId): Promise<readonly Task[]> {
    const open = (await this.store.read('open')).cards;
    return open.filter(
      task =>
        task.projectId === project &&
        task.dropped === null &&
        task.dependsOn.some(dependency => dependency.task.id === id && dependency.freedAt === undefined),
    );
  }
}
