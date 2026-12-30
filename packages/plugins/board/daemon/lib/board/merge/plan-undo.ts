/**
 * TAKING A MERGE BACK (`fy task merge --undo F8`): the old task stands where it stood, with its own plan, its own yes and what was moved. Only what is
 * still as the merge left it goes back; whatever somebody changed since is the newer word and stays, and a sentence says so. What came to the
 * other task after the merge stays there. Pure, like the merge itself.
 */
import {
  type BoardDependency,
  formatTaskRef,
  type PrLink,
  prHistory,
  samePr,
  type Task,
  type TaskActor,
  type TaskId,
  workLaneOfTask,
} from '../../../../contract/index.ts';
import { cycleCheck } from '../../work/blocks-service.ts';
import { BoardError } from '../errors.ts';
import { parentLoop, taskCategory } from '../graph.ts';
import { withEvent } from '../task-actions.ts';
import { withDefaultVisibility } from '../visibility.ts';
import { withoutOwnTopic } from '../../work/task-rules.ts';
import type { MergeRecord } from './record.ts';
import { Working } from './working.ts';

export interface UndoInput {
  readonly cards: readonly Task[];
  readonly machineId: string;
  readonly record: MergeRecord;
  readonly why: string | undefined;
  readonly now: string;
  readonly actor: TaskActor;
  /** Whether another task that everybody sees is still in the same one. */
  readonly others: boolean;
}

export interface UndoPlan {
  readonly tasks: readonly Task[];
  readonly left: readonly string[];
}

type Step = UndoInput & { readonly work: Working; readonly left: string[] };

const ref = (id: TaskId): string => formatTaskRef({ id });

const standUp = ({ work, record, why, now, actor, left }: Step, old: Task): void => {
  const reason = why ?? `the join into ${ref(record.into)} was taken back`;
  if (record.was === null) {
    left.push(
      `${ref(record.old)} was dropped before the join, and stays dropped: the owner brings it back (fy task bring-back ${record.old}).`,
    );
    work.put(
      withEvent(old, { type: 'note', text: `${reason}. It was dropped before that, and stays so` }, { now, actor }),
    );
    return;
  }
  const { resumeTo: _wherever, ...rest } = old.work;
  const stands = { ...rest, stage: record.was.stage };
  const back = record.was.resumeTo === undefined ? stands : { ...stands, resumeTo: record.was.resumeTo };
  const laneId = workLaneOfTask({ work: back, assignee: old.assignee });
  work.put({
    ...withEvent(old, { type: 'staged', from: 'dropped', to: record.was.stage, reason, lane: laneId }, { now, actor }),
    work: back,
    laneId,
    dropped: null,
  });
};

const partsBack = ({ work, record, now, actor, left }: Step): void => {
  const { old, into } = record;
  for (const { id, to, topic } of record.parts) {
    const part = work.get(id);
    if (part === undefined) continue;
    if ((part.parent?.id ?? null) !== to) {
      left.push(`${ref(id)} was put elsewhere since: it stays there.`);
      continue;
    }
    // At the top it holds a topic of its own. One that somebody gave it since would be lost under another task.
    const mine = topic === true ? work.get(old)?.work.topic : undefined;
    if (to === null && part.work.topic?.id !== mine?.id) {
      left.push(
        `${ref(id)} was put on another topic since: it stays at the top, and does not go under ${ref(old)} again.`,
      );
      continue;
    }
    if (parentLoop(work.index, id, { id: old })) {
      left.push(`${ref(id)} holds ${ref(old)} now, so it cannot go under it again: it stays where it is.`);
      continue;
    }
    const moved = withEvent(
      part,
      {
        type: 'reparented',
        from: part.parent,
        to: { id: old },
        reason: `the join of ${ref(old)} into ${ref(into)} was taken back`,
      },
      { now, actor },
    );
    const sits = withoutOwnTopic({ ...moved, parent: { id: old } });
    work.put(sits.visibility === undefined ? sits : withDefaultVisibility(sits));
  }
};

const sameWait = (left: BoardDependency, right: BoardDependency): boolean =>
  left.until === right.until && left.override === undefined && left.freedAt === undefined;

const waitsBack = (step: Step): void => {
  const { work, record, now, actor, left } = step;
  const { old, into } = record;
  const reason = `the join of ${ref(old)} into ${ref(into)} was taken back`;
  for (const { id, did, was, over, place: before } of record.waits) {
    const waiter = work.get(id);
    if (waiter === undefined || (waiter.dropped === null && taskCategory(waiter) === 'closed')) continue;
    const on = (target: TaskId) =>
      waiter.dependsOn.find(wait => work.index.isLocal(wait.task) && wait.task.id === target);
    const there = on(old);
    if (did === 'kept') {
      if (there?.freedAt !== record.at) continue;
      work.put({
        ...withEvent(
          waiter,
          { type: 'note', text: `${reason}: its wait on ${ref(old)} reads as before` },
          { now, actor },
        ),
        dependsOn: waiter.dependsOn.map(wait => (wait === there ? was : wait)),
      });
      continue;
    }
    // Somebody made it wait on the old one again by hand.
    if (there !== undefined) continue;
    const moved = did === 'moved' ? on(into) : undefined;
    if (did === 'moved' && (moved === undefined || !sameWait(moved, was))) {
      left.push(`The wait of ${ref(id)} was changed since: it stays as it is.`);
      continue;
    }
    const others = waiter.dependsOn.filter(wait => wait !== moved);
    const bare: Task = { ...waiter, dependsOn: over === undefined ? others : [...others, over] };
    work.put(bare);
    const circle = cycleCheck(work.index)(id, { id: old });
    if (circle !== null) {
      work.put(waiter);
      left.push(`${ref(id)} does not wait on ${ref(old)} again, that would close a circle now: ${circle}.`);
      continue;
    }
    const place = moved === undefined ? before : waiter.dependsOn.indexOf(moved);
    const dependsOn = [
      ...waiter.dependsOn.slice(0, place),
      was,
      ...(over === undefined ? [] : [over]),
      ...waiter.dependsOn.slice(place + (moved === undefined ? 0 : 1)),
    ];
    const off =
      moved === undefined
        ? waiter
        : withEvent(waiter, { type: 'unblocked', kind: moved.until, reason, on: { id: into } }, { now, actor });
    work.put({
      ...withEvent(off, { type: 'depended', task: { id: old }, until: was.until }, { now, actor }),
      dependsOn,
    });
  }
};

/** What GitHub said of the pull request since, on the row the old task kept. */
const refreshed = (row: PrLink, seen: PrLink): PrLink => {
  const { specVersion: _there, reassociatedAt: _again, ...facts } = seen;
  return {
    ...facts,
    url: row.url,
    ...(row.specVersion === undefined ? {} : { specVersion: row.specVersion }),
    ...(row.reassociatedAt === undefined ? {} : { reassociatedAt: row.reassociatedAt }),
  };
};

const linksBack = ({ work, record, left }: Step): void => {
  const target = work.get(record.into);
  const old = work.get(record.old);
  if (target === undefined || old === undefined) return;
  let rows = [...prHistory(target)];
  let own = [...prHistory(old)];
  for (const { url, specVersion } of record.prs) {
    const held = rows.filter(pr => samePr(pr.url, url));
    const [seen] = held;
    if (seen === undefined) continue;
    own = own.map(pr => (samePr(pr.url, url) ? refreshed(pr, seen) : pr));
    if (held.length > 1 || seen.specVersion !== specVersion) {
      left.push(`Pull request ${url} was linked to ${ref(record.into)} again since: it stays there too.`);
      continue;
    }
    // It merged while it was the other task's: what it did there has happened.
    if (seen.state === 'merged') {
      const { stage } = target.work;
      const by = stage === 'built' || stage === 'done' ? `, and ${ref(record.into)} is ${stage} with it` : '';
      left.push(`Pull request ${url} merged since: it stands on both tasks${by}.`);
      continue;
    }
    rows = rows.filter(pr => pr !== seen);
  }
  const { branch } = record;
  const without = (all: readonly string[], took: readonly string[]) => all.filter(each => !took.includes(each));
  work.put({
    ...target,
    links: {
      prs: rows,
      branch: branch?.carried === true && target.links.branch === branch.name ? null : target.links.branch,
      commits: without(target.links.commits, record.commits),
      docs: without(target.links.docs, record.docs),
    },
  });
  if (own.some((pr, at) => pr !== prHistory(old)[at])) work.put({ ...old, links: { ...old.links, prs: own } });
};

const lastLine = ({ work, record, why, now, actor, others, left }: Step): void => {
  const target = work.get(record.into);
  if (target === undefined) return;
  const { hidden } = record;
  const { visibility: _now, visibilitySource: _by, ...rest } = target;
  // One that went out of sight by somebody's hand since stays so, and what else came to it is not taken out of sight with it.
  const stays = hidden === undefined || target.visibility !== 'public';
  if (!stays && others)
    left.push(
      `${ref(record.into)} was private before the join: it stays public while another public task is still in it.`,
    );
  const again: Task =
    stays || others
      ? target
      : {
          ...rest,
          ...(hidden.visibility === undefined ? {} : { visibility: hidden.visibility }),
          ...(hidden.source === undefined ? {} : { visibilitySource: hidden.source }),
        };
  work.put(
    withEvent(
      again,
      {
        type: 'note',
        text: `${ref(record.old)} stands by itself again, the join was taken back${why === undefined ? '' : `: ${why}`}. What came after it stays here`,
      },
      { now, actor },
    ),
  );
};

export const planUndo = (input: UndoInput): UndoPlan => {
  const work = new Working(input.cards, input.machineId);
  const old = work.get(input.record.old);
  if (old === undefined) throw new BoardError('not-found', `there is no task ${ref(input.record.old)} on this machine`);
  const left: string[] = [];
  const step: Step = { ...input, work, left };
  standUp(step, old);
  partsBack(step);
  waitsBack(step);
  linksBack(step);
  lastLine(step);
  return { tasks: work.written(), left };
};
