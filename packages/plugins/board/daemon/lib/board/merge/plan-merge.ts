/**
 * WHAT MERGING TASKS WRITES (`fy task merge F8 --into F2`, docs/board.md § Merging tasks), as one plan over the tasks as they are read: every task
 * that changes, a record for each old one, and a sentence for each thing that did not go along. Pure: nothing is read or stored here.
 *
 * - The old task ends as a dropped one and keeps everything it has. A yes to its plan or its design stays with it.
 * - Its parts go under the other task, what waited on it waits on the other one, and its links are there once.
 * - What a move could make untrue does not move: a wait the owner let go, a pull request that ended before, a wait that would close a circle.
 */
import {
  type BoardDependency,
  factsOf,
  formatTaskRef,
  isCardBlockEvent,
  linkedUnder,
  MAX_BOARD_LINKS_PER_FIELD,
  type PrLink,
  prHistory,
  prIdentity,
  type Task,
  type TaskActor,
  type TaskId,
  workLaneOfTask,
} from '../../../../contract/index.ts';
import { cycleCheck, requireEventPossible } from '../../work/blocks-service.ts';
import { freedEventOf } from '../../work/open.ts';
import { BoardError } from '../errors.ts';
import { blockedBy, dependencyStatus, taskCategory } from '../graph.ts';
import { withEvent } from '../task-actions.ts';
import { taskVisibility, withDefaultVisibility } from '../visibility.ts';
import { type MergeRecord, undoUntil } from './record.ts';
import { Working } from './working.ts';

export interface MergeInput {
  readonly cards: readonly Task[];
  readonly machineId: string;
  readonly from: readonly TaskId[];
  readonly into: TaskId;
  readonly why: string;
  readonly now: string;
  readonly actor: TaskActor;
  /** Of which old tasks the plans come to the owner by the word of their topic (or by no word at all). */
  readonly asks: ReadonlySet<TaskId>;
  /** The tasks that went into another one before: each can stand again, so its place and its waits go along as those of a living one do. */
  readonly joined: ReadonlySet<TaskId>;
  /** The ferrets that stand on a task now. */
  readonly on: (id: TaskId) => Pick<MergeRecord, 'on' | 'anchored'>;
  /** How the other task stood out of sight, when one that is in it already brought it into sight. */
  readonly hidden: MergeRecord['hidden'];
}

export interface MergePlan {
  readonly tasks: readonly Task[];
  readonly records: readonly MergeRecord[];
  readonly left: readonly string[];
}

type Step = Pick<MergeInput, 'into' | 'why' | 'now' | 'actor' | 'on'> & {
  readonly joined: ReadonlySet<TaskId>;
  readonly work: Working;
  readonly left: string[];
};

const ref = (id: TaskId): string => formatTaskRef({ id });
const list = (ids: readonly TaskId[]): string => ids.map(ref).join(', ');

/** Whether nobody works on it any more: it is dropped for good, or stands in a closed lane. */
const isOver = (task: Task, joined: ReadonlySet<TaskId>): boolean =>
  task.dropped === null ? taskCategory(task) === 'closed' : !joined.has(task.id);

const required = (work: Working, id: TaskId): Task => {
  const task = work.get(id);
  if (task === undefined) throw new BoardError('not-found', `there is no task ${ref(id)} on this machine`);
  return task;
};

/** The other task and everything it stands under. */
const upFrom = (work: Working, id: TaskId): ReadonlySet<TaskId> => {
  const seen = new Set<TaskId>();
  for (let at = work.get(id); at !== undefined && !seen.has(at.id); ) {
    seen.add(at.id);
    at = at.parent === null ? undefined : work.index.get(at.parent);
  }
  return seen;
};

/** The parts of the old task go under the other one. A part that holds the other one goes up to where the old one stood, or it would hold itself. */
const moveParts = (step: Step, old: Task): MergeRecord['parts'] => {
  const { work, into, now, actor, joined } = step;
  const above = upFrom(work, into);
  return work.index
    .children(old.id)
    .filter(part => part.dropped === null || joined.has(part.id))
    .map(({ id }) => {
      const part = required(work, id);
      const to = above.has(id) ? (old.parent?.id ?? null) : into;
      const top = to === null && part.work.topic === undefined ? old.work.topic : undefined;
      const moved = withEvent(
        part,
        {
          type: 'reparented',
          from: part.parent,
          to: to === null ? null : { id: to },
          reason: `${ref(old.id)} was joined into ${ref(into)}`,
        },
        { now, actor },
      );
      const sits: Task = {
        ...moved,
        parent: to === null ? null : { id: to },
        ...(top === undefined ? {} : { work: { ...moved.work, topic: top } }),
      };
      work.put(sits.visibility === undefined ? sits : withDefaultVisibility(sits));
      return { id, to, ...(top === undefined ? {} : { topic: true as const }) };
    });
};

/** The wait as it reads on the other task: an event that can never happen to that one becomes its end. */
const onOther = (wait: BoardDependency, target: Task): BoardDependency => {
  const { override: _word, freedAt: _freed, ...rest } = wait;
  const moved: BoardDependency = { ...rest, task: { id: target.id } };
  try {
    requireEventPossible(target, wait.until, wait.freedBy);
    return moved;
  } catch {
    return { ...moved, freedBy: 'done' };
  }
};

interface Waits {
  readonly waiter: TaskId;
  readonly was: BoardDependency;
  readonly status: ReturnType<typeof dependencyStatus>;
}

/** Who waits on the old task and how each wait stands, read while the old task still is what it was. */
const waitsOn = ({ work, joined }: Step, old: Task): readonly Waits[] =>
  work.index.dependents(old.id).flatMap(waiter => {
    if (isOver(waiter, joined)) return [];
    // The clash of two claims made this wait: a dropped task claims nothing, and the queue takes it away by itself.
    if (factsOf(waiter).claimWaits.some(wait => wait.id === old.id)) return [];
    const was = waiter.dependsOn.find(wait => work.index.isLocal(wait.task) && wait.task.id === old.id);
    return was === undefined ? [] : [{ waiter: waiter.id, was, status: dependencyStatus(was, work.index) }];
  });

const moveWaits = (step: Step, old: Task, waits: readonly Waits[]): MergeRecord['waits'] => {
  const { work, into, now, actor, left } = step;
  const reason = `${ref(old.id)} was joined into ${ref(into)}`;
  return waits.flatMap(({ waiter: id, was, status }): MergeRecord['waits'] => {
    const waiter = required(work, id);
    const place = waiter.dependsOn.indexOf(was);
    const others = waiter.dependsOn.filter(wait => wait !== was);
    if (was.override !== undefined) {
      left.push(
        `${ref(id)} was let go on without ${ref(old.id)} by the owner. That word is not taken along: ${ref(id)} does not wait on ${ref(into)}.`,
      );
      return [];
    }
    if (was.freedAt !== undefined) return [];
    if (status === 'freed') {
      // What it waited for has happened. A dropped task would hold it again, so the wait is written down as freed.
      const logged = withEvent(
        waiter,
        { type: 'unblocked', kind: was.until, reason: `it had happened before ${reason}`, on: { id: old.id } },
        { now, actor },
      );
      work.put({
        ...logged,
        dependsOn: waiter.dependsOn.map(wait => (wait === was ? { ...was, freedAt: now } : wait)),
      });
      return [{ id, did: 'kept', was, place }];
    }
    const off = withEvent(waiter, { type: 'unblocked', kind: was.until, reason, on: { id: old.id } }, { now, actor });
    const without: Task = { ...off, dependsOn: others };
    const there = others.find(wait => work.index.isLocal(wait.task) && wait.task.id === into);
    work.put(without);
    if (id === into) {
      left.push(`${ref(into)} waited on ${ref(old.id)}: it does not wait on itself, so that wait is gone.`);
      return [{ id, did: 'off', was, place }];
    }
    if (there !== undefined && (there.override !== undefined || there.freedAt === undefined)) {
      if (there.override !== undefined || there.until !== was.until || there.freedBy !== was.freedBy)
        left.push(
          `${ref(id)} waited on both ${ref(old.id)} (${was.until}) and ${ref(into)} (${there.until}${there.override === undefined ? '' : ', let go by the owner'}): only the second one stands.`,
        );
      return [{ id, did: 'off', was, place }];
    }
    const circle = cycleCheck(work.index)(id, { id: into });
    if (circle !== null) {
      left.push(`${ref(id)} does not wait on ${ref(into)}, that would close a circle: ${circle}.`);
      return [{ id, did: 'off', was, place }];
    }
    const moved = onOther(was, required(work, into));
    if (moved.freedBy !== was.freedBy)
      left.push(
        `${ref(id)} waited for ${ref(old.id)} to be ${freedEventOf(was.until, was.freedBy)}, which ${ref(into)} never will be: it waits until ${ref(into)} is done.`,
      );
    else if (!isCardBlockEvent(freedEventOf(was.until, was.freedBy)))
      left.push(`${ref(id)} waits on ${ref(into)} now until somebody frees it by hand, as it did on ${ref(old.id)}.`);
    work.put({
      ...withEvent(without, { type: 'depended', task: { id: into }, until: moved.until }, { now, actor }),
      dependsOn: waiter.dependsOn.flatMap(wait => (wait === was ? [moved] : wait === there ? [] : [wait])),
    });
    if (dependencyStatus(moved, work.index) === 'freed')
      left.push(
        `${ref(id)} waits for nothing here any more: what it waited for has happened to ${ref(into)}, so it may start.`,
      );
    return [{ id, did: 'moved', was, place, ...(there === undefined ? {} : { over: there }) }];
  });
};

type Links = Pick<MergeRecord, 'prs' | 'ended' | 'commits' | 'docs' | 'branch'>;

/** A pull request as the other task holds it: linked under the plan that stands there. Its state is GitHub's and stays. */
const linkedThere = (pr: PrLink, target: Task): PrLink => {
  const { specVersion: _version, reassociatedAt: _again, ...rest } = pr;
  return { ...rest, ...linkedUnder(target.work) };
};

const moveLinks = (step: Step, old: Task): Links => {
  const { work, into, now, actor, left } = step;
  let target = required(work, into);
  const held = new Set(prHistory(target).map(pr => prIdentity(pr.repo, pr.number)));
  const rows = [...new Map(prHistory(old).map(pr => [prIdentity(pr.repo, pr.number), pr])).entries()].filter(
    ([key]) => !held.has(key),
  );
  const prs: { url: string; specVersion?: number }[] = [];
  const ended: { url: string; number: number; state: 'merged' | 'closed' }[] = [];
  for (const [, pr] of rows) {
    // Merged or closed before: it says nothing about the plan it comes to, and there it could end work that nobody did.
    if (pr.state === 'merged' || pr.state === 'closed') {
      ended.push({ url: pr.url, number: pr.number, state: pr.state });
      continue;
    }
    if (prHistory(target).length >= MAX_BOARD_LINKS_PER_FIELD) {
      left.push(`${ref(into)} has no room for pull request ${pr.url}: it stays on ${ref(old.id)}.`);
      continue;
    }
    const row = linkedThere(pr, target);
    const logged = withEvent(target, { type: 'linked', field: 'pr', value: pr.url }, { now, actor });
    target = { ...logged, links: { ...target.links, prs: [...prHistory(target), row] } };
    prs.push({ url: pr.url, ...(row.specVersion === undefined ? {} : { specVersion: row.specVersion }) });
  }
  const taken = { commits: [] as string[], docs: [] as string[] };
  for (const [field, one] of [
    ['commits', 'commit'],
    ['docs', 'doc'],
  ] as const)
    for (const value of old.links[field]) {
      if (target.links[field].includes(value)) continue;
      if (target.links[field].length >= MAX_BOARD_LINKS_PER_FIELD) {
        left.push(`${ref(into)} has no room for ${one} ${value}: it stays on ${ref(old.id)}.`);
        continue;
      }
      const logged = withEvent(target, { type: 'linked', field: one, value }, { now, actor });
      target = { ...logged, links: { ...target.links, [field]: [...target.links[field], value] } };
      taken[field].push(value);
    }
  const name = old.links.branch;
  const carried = name !== null && target.links.branch === null;
  if (carried) {
    const logged = withEvent(target, { type: 'linked', field: 'branch', value: name }, { now, actor });
    target = { ...logged, links: { ...target.links, branch: name } };
  } else if (name !== null && name !== target.links.branch)
    left.push(
      `${ref(into)} keeps its own branch; ${name} of ${ref(old.id)} stands beside it, and a new pull request from it is linked to ${ref(into)} too.`,
    );
  if (target !== work.get(into)) work.put(target);
  return {
    prs,
    ended,
    ...taken,
    ...(name === null || (!carried && name === target.links.branch) ? {} : { branch: { name, carried } }),
  };
};

/** What stays with the old task, in sentences: nothing is left behind without a word. */
const tellWhatStays = ({ work, into, left }: Step, old: Task): void => {
  const target = required(work, into);
  const waits = blockedBy(old, work.index).map(each => each.id);
  if (old.dropped === null && waits.length > 0)
    left.push(`${ref(old.id)} itself waited on ${list(waits)}: ${ref(into)} does not, unless you add it.`);
  if (old.dropped === null && old.files.length > 0)
    left.push(
      `${ref(old.id)} had claimed ${String(old.files.length)} ${old.files.length === 1 ? 'file' : 'files'}: they are free now, and ${ref(into)} claims none of them by this.`,
    );
  if (old.work.spec?.approved !== undefined)
    left.push(`The yes to the plan of ${ref(old.id)} stays there: ${ref(into)} goes by its own plan.`);
  if (old.dropped === null && old.links.onMerge !== undefined)
    left.push(
      `What its lead said for the merge of ${ref(old.id)} stays there: say it for ${ref(into)} (fy task on-merge ${into} ${old.links.onMerge.to}).`,
    );
  if (taskCategory(target) === 'closed')
    left.push(
      `${ref(into)} is ${target.work.stage}, so nobody works on what came with ${ref(old.id)} until it goes on.`,
    );
};

const mergeOne = (step: Step, id: TaskId, asks: boolean, earlier: MergeRecord['hidden']): MergeRecord => {
  const { work, into, why, now, actor, on } = step;
  const old = required(work, id);
  if (id === into) throw new BoardError('invalid', `${ref(id)} cannot be joined into itself`);
  tellWhatStays(step, old);
  const waits = waitsOn(step, old);
  if (old.dropped === null) {
    const reason = `joined into ${ref(into)}: ${why}`;
    const { proof: _ended, ...rest } = old.work;
    const ended = { ...rest, stage: 'dropped' as const };
    work.put({
      ...withEvent(old, { type: 'dropped', reason }, { now, actor }),
      work: ended,
      laneId: workLaneOfTask({ work: ended, assignee: old.assignee }),
      dropped: { reason, at: now },
    });
  } else work.put(withEvent(old, { type: 'note', text: `joined into ${ref(into)}: ${why}` }, { now, actor }));
  const parts = moveParts(step, old);
  const moved = moveWaits(step, old, waits);
  const links = moveLinks(step, old);
  let target = withEvent(
    required(work, into),
    {
      type: 'note',
      text: `${ref(id)} "${old.title}" was joined into this task: ${why}. Its wish, brief and story: fy task show ${id} --itself`,
    },
    { now, actor },
  );
  // What everybody sees does not go out of sight in a task that nobody sees. A part of another task is seen on that one.
  const seen = old.dropped === null && target.parent === null && taskVisibility(old) === 'public';
  const hides = seen && taskVisibility(target) === 'private';
  const hidden = hides
    ? {
        ...(target.visibility === undefined ? {} : { visibility: target.visibility }),
        ...(target.visibilitySource === undefined ? {} : { source: target.visibilitySource }),
      }
    : seen
      ? earlier
      : undefined;
  if (hides) target = { ...target, visibility: 'public', visibilitySource: 'chosen' };
  work.put(target);
  return {
    format: 1,
    old: id,
    into,
    at: now,
    by: actor,
    why,
    until: undoUntil(now),
    droppedAt: old.dropped?.at ?? now,
    was:
      old.dropped === null
        ? { stage: old.work.stage, ...(old.work.resumeTo === undefined ? {} : { resumeTo: old.work.resumeTo }) }
        : null,
    parts: [...parts],
    waits: [...moved],
    ...links,
    ...(hidden === undefined ? {} : { hidden }),
    asks,
    ...on(id),
  };
};

export const planMerge = (input: MergeInput): MergePlan => {
  const work = new Working(input.cards, input.machineId);
  const target = required(work, input.into);
  if (target.dropped !== null)
    throw new BoardError(
      'invalid',
      `${ref(target.id)} was dropped, and what goes into it would be out of sight: bring it back first (fy task bring-back ${target.id}), or merge the other way round`,
    );
  const left: string[] = [];
  const from = [...new Set(input.from)];
  const step: Step = { ...input, joined: new Set([...input.joined, ...from]), work, left };
  let { hidden } = input;
  const records = from.map(id => {
    const record = mergeOne(step, id, input.asks.has(id), hidden);
    hidden ??= record.hidden;
    return record;
  });
  return { tasks: work.written(), records, left };
};
