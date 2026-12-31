/**
 * THE CARD RULES: what each request does to one task, as pure functions of the task, the request and the
 * facts the service gathered first (the board graph, the caller's standing).
 *
 * Every rule that refuses throws a {@link BoardError} whose message says what to do instead. The rules
 * that matter most, from `board-design.md`:
 *
 * - **Authority** (§2.5) is checked first, by {@link requireStanding}.
 * - **Dependencies** (§2.7): a task with unfinished blockers cannot move to a later CATEGORY; only the
 *   owner overrides a dependency, and the override is recorded. Cycles are refused.
 */
import {
  type TaskActor,
  taskRevision,
  type BoardClarification,
  type BoardEditableField,
  type Progress,
  BoardEditableFieldSchema,
  type TaskVisibility,
  type BoardProjectId,
  type Task,
  type TaskActionRequest,
  type TaskCreateRequest,
  type TaskEvent,
  type TaskId,
  EXTERNAL_WAIT_KIND,
  formatTaskRef,
  isShipWait,
  isStoredUntil,
  kindOfUntil,
  openNonCardBlocks,
  UNREAD_KIND,
  unreadOf,
  applyEvent,
  factsFromHistory,
  factsOf,
  HAVE_IT,
  type PrLink,
  prUrlParts,
  type TaskRef,
  linkedUnder,
  type WorkBlock,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { type QuickChange, quickStart, quickStartRefusal } from '../work/quick-path.ts';
import { triageFirstHold } from '../work/triage-first.ts';
import { broughtBack } from '../work/bring-back.ts';
import { stageDropped, withoutOwnTopic } from '../work/task-rules.ts';
import {
  type BoardCaller,
  type BoardOperation,
  type BoardStanding,
  claimRefusalMessage,
  effectiveAssignee,
  mayDo,
  OPERATION_STANDINGS,
  refusalMessage,
} from './authority.ts';
import { queueHolds, settleClashes } from './clash-queue.ts';
import { writesDependencyGraph } from './working-index.ts';
import { BoardError } from './errors.ts';
import { addsNothing } from './have-it.ts';
import { type BoardIndex, blockedBy, parentLoop } from './graph.ts';
import {
  blockCycle,
  freeDependency,
  freeWorldBlock,
  putExternalWait,
  putWorldBlock,
  requireEventPossible,
  waitsOnExternal,
} from '../work/blocks-service.ts';
import { taskVisibility, visibilityChosen, visibilityVerdict, withDefaultVisibility } from './visibility.ts';
import { prHistory, reassociation } from '../../../contract/pr-selection.ts';

/** The facts every rule may consult, gathered by the service before it calls one. */
export interface TaskContext {
  readonly now: string;
  /** Who acts, as the task records them: an owner on the admin token says so in its `via`. */
  readonly actor: TaskActor;
  readonly standing: BoardStanding;
  /** True when the caller is the task's assignee and the new assignee is its own descendant (`mayHandDown`). */
  readonly handsDown?: boolean;
  /** The lead of the caller's own that holds the task, when the caller may CLAIM it (`claimableFrom`). */
  readonly claimedFrom?: string;
  /** The ended owner ferret a live lead may ADOPT the task from (the service judged the orphan: `orphanedOwnerOf`). */
  readonly adoptedFrom?: string;
  readonly index: BoardIndex;
  /** Whether the ferret that acts has a lead: a sentence never tells it to triage. */
  readonly helper?: boolean;
}

/** What a rule decided. `task: null` changes nothing on the task. */
export interface TaskOutcome {
  readonly task: Task | null;
}

type NewEvent = TaskEvent extends infer E ? (E extends TaskEvent ? Omit<E, 'seq' | 'at' | 'actor'> : never) : never;

/** The task with one more history event: next seq, this instant, this actor. */
export const withEvent = (task: Task, event: NewEvent, context: Pick<TaskContext, 'now' | 'actor'>): Task => {
  const next = {
    ...event,
    seq: (task.history.at(-1)?.seq ?? 0) + 1,
    at: context.now,
    actor: context.actor,
  } as TaskEvent;
  return { ...task, history: [...task.history, next], facts: applyEvent(factsOf(task), next) };
};

/**
 * THE dependency admission of a task a ferret starts on (every path that hands a task to a ferret asks it, inside its write): a task
 * nobody triaged and that waits on a dependency is refused with the stage rules' own `blocked-by` sentence and nothing is written; one
 * that is no part of a triaged task is held for its triage; a part takes its quick start (`null` when it is not untriaged). It reads the same index every stage rule reads.
 * A LEAD is refused by neither: the ferret gets the task, and the task stays in Triage (`null`).
 */
export const admitQuickStart = (
  task: Task,
  context: Pick<TaskContext, 'now' | 'index' | 'actor' | 'helper'>,
): QuickChange | null => {
  const waiting = blockedBy(task, context.index).map(ref => ({ ref }));
  const refused = quickStartRefusal(task, context.now, waiting);
  if (refused !== null) {
    if (context.actor.kind === 'ferret' && context.helper !== true) return null;
    throw new BoardError(refused.code, refused.message);
  }
  // The dependency first, then the hold: a task nobody triaged is triaged first (a helper is refused, everybody else's start goes on and the task waits).
  const { held, part } = triageFirstHold(task, context);
  return held ? null : quickStart(task, context.now, waiting, part);
};

export const requireStanding = (
  operation: BoardOperation,
  standing: BoardStanding,
  task: Pick<Task, 'id' | 'owner' | 'assignee'>,
): void => {
  if (!mayDo(operation, standing)) {
    throw new BoardError('forbidden', refusalMessage(operation, task), OPERATION_STANDINGS[operation]);
  }
};

/** The refusal for a reassign: an assignee is told the one reassign it has, handing the task down. */
const requireAssign = (standing: BoardStanding, task: Pick<Task, 'id' | 'owner' | 'assignee'>): void => {
  if (mayDo('assign', standing)) return;
  const message =
    standing === 'assignee'
      ? `${refusalMessage('assign', task)}; its assignee may only hand it down to one of its own helpers`
      : refusalMessage('assign', task);
  throw new BoardError('forbidden', message, OPERATION_STANDINGS.assign);
};

const requireOpen = (task: Task, doing: string): void => {
  if (task.dropped !== null) {
    throw new BoardError('invalid', `${formatTaskRef(task)} is dropped; a dropped task cannot be ${doing}ed`);
  }
};

// ---------------------------------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------------------------------

/** A dependency target on this machine, or the refusal that says why it cannot be one. */
export const requireLocalTask = (index: BoardIndex, ref: TaskRef, role: string): Task => {
  if (!index.isLocal(ref)) {
    throw new BoardError(
      'invalid',
      `${formatTaskRef(ref)} is on another machine; a ${role} must be a task on this machine for now`,
    );
  }
  const found = index.get(ref);
  if (found === undefined) throw new BoardError('not-found', `there is no task ${formatTaskRef(ref)} on this machine`);
  return found;
};

const sameRef = (left: TaskRef, right: TaskRef): boolean => left.id === right.id;

const depend = (
  boardTask: Task,
  action: Extract<TaskActionRequest, { action: 'depend' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('depend', context.standing, boardTask);
  if (action.override !== undefined) requireStanding('override', context.standing, boardTask);
  const ref = formatTaskRef(boardTask);
  const blocker = requireLocalTask(context.index, action.task, 'dependency');
  if (blocker.id === boardTask.id) throw new BoardError('invalid', `${ref} cannot depend on itself`);
  requireEventPossible(blocker, action.until, action.freedBy);
  const override =
    action.override === undefined
      ? undefined
      : { by: 'owner' as const, reason: action.override.reason, at: context.now };
  const task = { id: blocker.id };
  if (action.nudgeAt !== undefined && Date.parse(action.nudgeAt) <= Date.parse(context.now))
    throw new BoardError('invalid', `the nudge date ${action.nudgeAt} is not in the future`);
  // ONE block per (task, target). An entry an older build marked freed is history, so it is no wait here.
  const existing = boardTask.dependsOn.find(
    dependency => sameRef(dependency.task, task) && dependency.freedAt === undefined,
  );
  // The daemon's claim-time wait is a placeholder for the live clash order, and `unblock` cannot free it: a block of a kind
  // (a stack wait, a person's `build-after`) written on its target REPLACES it. `depended` then takes the target out of the
  // claim waits (`applyEvent`), and the gate derives the clash order live, so no clash is lost by the swap.
  const replacesClaimWait =
    existing !== undefined &&
    !isStoredUntil(action.until) &&
    factsOf(boardTask).claimWaits.some(wait => sameRef(wait, task));
  if (existing !== undefined && !replacesClaimWait) {
    const sameKind = kindOfUntil(existing.until) === kindOfUntil(action.until);
    if (sameKind && override === undefined) {
      throw new BoardError('invalid', `${ref} already depends on ${formatTaskRef(task)}`);
    }
    // The older spelling could always swap `shipped` for `released`; any other second kind is refused and the wait stays.
    if (!sameKind && !(isStoredUntil(existing.until) && isStoredUntil(action.until))) {
      throw new BoardError(
        'invalid',
        `${ref} already waits on ${formatTaskRef(task)} (${kindOfUntil(existing.until)}): unblock it first`,
      );
    }
  }
  if (override === undefined) {
    // The one cycle rule (`blockCycle` over `effectiveBlocks`): both spellings, recorded Work holds included.
    const cycle = blockCycle(context.index, boardTask.id, task);
    if (cycle !== null) throw new BoardError('cycle', `that dependency would close a cycle: ${cycle}`);
  }
  const kept = override ?? existing?.override;
  const entry = {
    task,
    until: action.until,
    ...(action.freedBy === undefined ? {} : { freedBy: action.freedBy }),
    ...(isStoredUntil(action.until) ? {} : { since: existing?.since ?? context.now }),
    ...(action.note === undefined ? {} : { note: action.note }),
    ...(action.nudgeAt === undefined ? {} : { nudgeAt: action.nudgeAt }),
    ...(kept === undefined ? {} : { override: kept }),
  };
  const dependsOn =
    existing === undefined
      ? [...boardTask.dependsOn.filter(dependency => !sameRef(dependency.task, task)), entry]
      : boardTask.dependsOn.map(dependency => (dependency === existing ? entry : dependency));
  return {
    task: {
      ...withEvent(
        boardTask,
        { type: 'depended', task, until: action.until, ...(override === undefined ? {} : { override }) },
        context,
      ),
      dependsOn,
    },
  };
};

/** What the owner has not read is put there by the program and ends when he read it: a ferret that could end it would put his result away for him. */
export const unreadRefusal = (task: Task): string =>
  `${UNREAD_KIND} on ${formatTaskRef(task)} ends when the owner has read it: tell the owner on an item that names ${formatTaskRef(task)}, and it ends by itself`;
const requireNotFerrets = (task: Task, kind: string, context: Pick<TaskContext, 'actor'>): void => {
  if (kind === UNREAD_KIND && context.actor.kind === 'ferret') throw new BoardError('forbidden', unreadRefusal(task));
};

/** A block of a kind (Work): on a task it is a dependency of that kind; on the world it is a note in `worldBlocks`. */
const blockOfKind = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'block' }> & { readonly kind: string },
  context: TaskContext,
): TaskOutcome => {
  requireNotFerrets(task, action.kind, context);
  if (action.on !== undefined) {
    return depend(
      task,
      {
        action: 'depend',
        task: action.on,
        until: action.kind,
        ...(action.freedBy === undefined ? {} : { freedBy: action.freedBy }),
        note: action.reason,
        ...(action.nudgeAt === undefined ? {} : { nudgeAt: action.nudgeAt }),
      },
      context,
    );
  }
  const write = putWorldBlock(
    task,
    { kind: action.kind, note: action.reason, freedBy: action.freedBy, nudgeAt: action.nudgeAt },
    context.now,
  );
  return { task: { ...withEvent(task, write.event, context), worldBlocks: [...write.worldBlocks] } };
};

/** Frees the open block of a kind: on `on` when it names a task (the dependency keeps its place), else on the world. */
const unblockOfKind = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'unblock' }> & { readonly kind: string },
  context: TaskContext,
): TaskOutcome => {
  requireNotFerrets(task, action.kind, context);
  if (action.on !== undefined) {
    const dependsOn = freeDependency(task, action.kind, action.on, context.index.machineId);
    // The clash order is waived only by a ship wait freed while the queue holds the task behind that target NOW (the claims
    // clash and the other unit goes first, read from the board the gate reads): any other kind, or no clash yet, never waives
    // a clash that was not there to waive. A wait freed without waiving the clash comes back as the claim wait (`settleClashes`).
    const target = context.index.isLocal(action.on) ? context.index.get(action.on) : undefined;
    const waives =
      isShipWait(action.kind) &&
      target !== undefined &&
      queueHolds({ ...task, dependsOn: [...dependsOn] }, target, context);
    return {
      task: {
        ...withEvent(
          task,
          {
            type: 'unblocked',
            kind: kindOfUntil(action.kind),
            reason: action.reason ?? null,
            on: action.on,
            ...(waives ? { waives: true as const } : {}),
          },
          context,
        ),
        dependsOn: [...dependsOn],
      },
    };
  }
  const write = freeWorldBlock(task, action.kind, action.reason);
  return {
    task: {
      ...withEvent(task, write.event, context),
      worldBlocks: [...write.worldBlocks],
      ...(write.clearsExternal ? { blocked: null } : {}),
    },
  };
};

const undepend = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'undepend' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('undepend', context.standing, task);
  if (!task.dependsOn.some(dependency => sameRef(dependency.task, action.task))) {
    throw new BoardError('invalid', `${formatTaskRef(task)} does not depend on ${formatTaskRef(action.task)}`);
  }
  return {
    task: {
      ...withEvent(task, { type: 'undepended', task: action.task, reason: action.reason }, context),
      dependsOn: task.dependsOn.filter(dependency => !sameRef(dependency.task, action.task)),
    },
  };
};

// ---------------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------------

/**
 * How far along a cached look at a PR is. Merged and released never go back, so a look that knows them outranks a
 * fresher one that does not: a shipped PR's label is no longer refreshed, so an older look can hold the release.
 */
const progressOf = (pr: PrLink): number => (pr.releasedIn !== null ? 2 : pr.state === 'merged' ? 1 : 0);

/** What another task already caches of the same PR (the furthest look, then the freshest), under this link's own spelling. */
export const cachedElsewhere = (url: string, index: BoardIndex): PrLink | null => {
  const parts = prUrlParts(url);
  if (parts === null) return null;
  let freshest: PrLink | null = null;
  for (const other of index.cards) {
    for (const pr of prHistory(other)) {
      if (pr.state === 'unknown' || pr.polledAt === null) continue;
      if (pr.number !== parts.number || pr.repo.toLowerCase() !== parts.repo.toLowerCase()) continue;
      const ahead = freshest === null ? 1 : progressOf(pr) - progressOf(freshest);
      if (freshest === null || ahead > 0 || (ahead === 0 && (freshest.polledAt ?? '') < pr.polledAt)) freshest = pr;
    }
  }
  return freshest === null ? null : { ...freshest, url, repo: parts.repo };
};

/** A newly linked PR: what another task already caches of it, else the URL and nothing GitHub has said yet. */
const unpolledPr = (url: string, index: BoardIndex): PrLink => {
  const parts = prUrlParts(url);
  if (parts === null) throw new BoardError('invalid', `${url} is not a GitHub pull request URL`);
  const cached = cachedElsewhere(url, index);
  if (cached !== null) return cached;
  return {
    url,
    number: parts.number,
    repo: parts.repo,
    state: 'unknown',
    draft: false,
    checks: 'none',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: null,
  };
};

const link = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'link' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('link', context.standing, task);
  const ref = formatTaskRef(task);
  const already = (value: string): never => {
    throw new BoardError('invalid', `${ref} already links ${value}`);
  };
  const { links } = task;
  if (action.pr !== undefined) {
    const again = reassociation(task, action.pr, context.now);
    if (again.kind === 'live') already(action.pr);
    if (again.kind === 'refused')
      throw new BoardError(
        'invalid',
        `${ref} links ${action.pr} under an older spec version and cannot keep it: ${again.reason}`,
      );
    // An older version's PR on the kept branch is linked again for the version that stands; the old row stays as history.
    const row =
      again.kind === 'move' ? again.row : { ...unpolledPr(action.pr, context.index), ...linkedUnder(task.work) };
    const logged = withEvent(task, { type: 'linked', field: 'pr', value: action.pr }, context);
    const linked: Task = {
      ...(again.kind === 'move'
        ? withEvent(
            logged,
            {
              type: 'note',
              text: `PR #${String(row.number)} is linked again for spec version ${String(task.work?.spec?.version ?? 1)}: its kept branch carries the revised spec`,
            },
            context,
          )
        : logged),
      links: { ...links, prs: [...prHistory(task), row] },
    };
    return { task: linked };
  }
  if (action.branch !== undefined) {
    if (links.branch === action.branch) already(action.branch);
    return {
      task: {
        ...withEvent(task, { type: 'linked', field: 'branch', value: action.branch }, context),
        links: { ...links, branch: action.branch },
      },
    };
  }
  if (action.commit !== undefined) {
    if (links.commits.includes(action.commit)) already(action.commit);
    return {
      task: {
        ...withEvent(task, { type: 'linked', field: 'commit', value: action.commit }, context),
        links: { ...links, commits: [...links.commits, action.commit] },
      },
    };
  }
  const doc = action.doc as string;
  if (links.docs.includes(doc)) already(doc);
  return {
    task: {
      ...withEvent(task, { type: 'linked', field: 'doc', value: doc }, context),
      links: { ...links, docs: [...links.docs, doc] },
    },
  };
};

// ---------------------------------------------------------------------------------------------------
// Re-plan and the rest
// ---------------------------------------------------------------------------------------------------

/** The fields only the owner side may rewrite: they change what the work IS. */
const PLAN_FIELDS: readonly BoardEditableField[] = ['title', 'brief'];

/** A task's status with the parts an edit names replaced, inside the task's own write (docs/board.md § The task's Status). */
const mergedProgress = (task: Task, parts: Partial<Progress> | undefined): Progress | undefined =>
  parts === undefined
    ? undefined
    : {
        now: parts.now ?? task.progress?.now ?? '',
        doneSoFar: parts.doneSoFar ?? task.progress?.doneSoFar ?? '',
        next: parts.next ?? task.progress?.next ?? '',
      };

const edit = (
  task: Task,
  request: Extract<TaskActionRequest, { action: 'edit' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('edit', context.standing, task);
  const action = { ...request, progress: mergedProgress(task, request.progress) };
  // READ BEFORE WRITE (`fy task patch`): the writer read the task at `revision`; a change since would be overwritten unseen.
  if (action.revision !== undefined && taskRevision(task) !== action.revision) {
    throw new BoardError(
      'version-conflict',
      `${formatTaskRef(task)} changed since you read it: read it again (task show ${task.id} --yaml), update every part that is out of date, and patch it back`,
    );
  }
  const changed = BoardEditableFieldSchema.options.filter(
    field => action[field] !== undefined && JSON.stringify(action[field]) !== JSON.stringify(task[field]),
  );
  if (changed.some(field => PLAN_FIELDS.includes(field))) requireStanding('replan', context.standing, task);
  const visibility =
    action.visibility === undefined || alreadyChosen(task, action.visibility) ? undefined : action.visibility;
  if (changed.length === 0 && visibility === undefined) {
    throw new BoardError('invalid', `that edit changes nothing on ${formatTaskRef(task)}`);
  }
  let next = task;
  for (const field of changed)
    next = { ...withEvent(next, { type: 'field-edited', field }, context), [field]: action[field] };
  return { task: visibility === undefined ? next : visibilityChanged(next, task, visibility, undefined, context) };
};

/**
 * Whether `to` is already the task's recorded choice. The same value as the derived default is still a change when
 * nobody chose it: recording the choice is what keeps a later repair of the default from undoing it.
 */
const alreadyChosen = (task: Task, to: TaskVisibility): boolean =>
  visibilityChosen(task) && taskVisibility(task) === to;

/**
 * Makes a task public or private ({@link visibilityVerdict} says who may). The change is stored on the task and
 * written to its history as a note, which every app already reads.
 */
const setVisibility = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'visibility' }>,
  context: TaskContext,
): TaskOutcome => {
  if (alreadyChosen(task, action.visibility)) {
    throw new BoardError('invalid', `${formatTaskRef(task)} is already ${action.visibility}`);
  }
  return { task: visibilityChanged(task, task, action.visibility, action.reason, context) };
};

/**
 * `task` (which may already carry other edits) made `to`, if the caller's standing on `original` allows it. The choice
 * is stored as chosen, so no later repair of the derived default can undo it.
 */
const visibilityChanged = (
  task: Task,
  original: Task,
  to: TaskVisibility,
  reason: string | undefined,
  context: TaskContext,
): Task => {
  const refusal = visibilityVerdict(original, to, context.standing);
  if (refusal !== null) {
    throw new BoardError('forbidden', `${formatTaskRef(original)}: ${refusal.message}`, refusal.allowed);
  }
  const why = reason === undefined ? '' : `: ${reason}`;
  const was = taskVisibility(original);
  const change = was === to ? `${to} (chosen)` : `${was} → ${to}`;
  return {
    ...withEvent(task, { type: 'note', text: `visibility: ${change}${why}` }, context),
    visibility: to,
    visibilitySource: 'chosen',
  };
};

const file = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'file' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('file', context.standing, task);
  const ref = formatTaskRef(task);
  const held = task.files.includes(action.path);
  if (action.release === true) {
    if (!held) throw new BoardError('invalid', `${ref} has not claimed ${action.path}`);
    return {
      task: {
        ...withEvent(task, { type: 'file-released', path: action.path, reason: action.reason ?? null }, context),
        files: task.files.filter(path => path !== action.path),
      },
    };
  }
  if (held) throw new BoardError('invalid', `${ref} already claims ${action.path}`);
  // A claim that clashes with an open task's queues this one behind it: `applyAction` settles it (docs/design/clash-queue.md).
  return {
    task: {
      ...withEvent(task, { type: 'file-claimed', path: action.path }, context),
      files: [...task.files, action.path],
    },
  };
};

/** Moves a task to another project's board. Its stage, and so its lane, are untouched: a refile changes the board only. */
const refile = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'refile' }>,
  context: TaskContext,
): TaskOutcome => {
  requireStanding('refile', context.standing, task);
  const ref = formatTaskRef(task);
  if (action.projectId === task.projectId) throw new BoardError('invalid', `${ref} is already on that board`);
  const fromProject: BoardProjectId = task.projectId;
  return {
    task: {
      ...withEvent(
        task,
        {
          type: 'refiled',
          fromProject,
          toProject: action.projectId,
          toLane: task.laneId,
          reason: action.reason ?? null,
        },
        context,
      ),
      projectId: action.projectId,
    },
  };
};

const sameParent = (left: TaskRef | null, right: TaskRef | null): boolean =>
  left === null || right === null ? left === right : sameRef(left, right);

/**
 * Moves a task under another task, or to the top level. The task's owner, its leads and the owner (human)
 * may; the new parent must also be a task the caller may add a child under (`parentStanding`), so a task
 * never lands on a tree its caller cannot write.
 */
const reparent = (
  task: Task,
  action: Extract<TaskActionRequest, { action: 'reparent' }>,
  context: TaskContext,
  parentStanding: BoardStanding | null,
): TaskOutcome => {
  requireStanding('reparent', context.standing, task);
  const ref = formatTaskRef(task);
  let to: TaskRef | null = null;
  if (action.parent !== null) {
    const parent = requireLocalTask(context.index, action.parent, 'parent');
    requireStanding('adopt', parentStanding ?? 'reader', parent);
    if (parentLoop(context.index, task.id, { id: parent.id })) {
      throw new BoardError(
        'cycle',
        `${ref} cannot sit under ${formatTaskRef(parent)}: that task is ${ref} or inside it`,
      );
    }
    to = { id: parent.id };
  }
  if (sameParent(task.parent, to)) {
    throw new BoardError(
      'invalid',
      `${ref} is already ${to === null ? 'at the top level' : `under ${formatTaskRef(to)}`}`,
    );
  }
  const sitting = { ...task, parent: to };
  const moved = task.visibility === undefined ? sitting : withDefaultVisibility(sitting);
  const was = taskVisibility(task);
  const now = taskVisibility(moved);
  // Where a task sits is part of what decides who can see it: a task never becomes a public sub-card, and a
  // person's task is never hidden, by a caller the visibility rules would stop doing either directly.
  const refusal =
    now === 'public' && task.parent === null && to !== null
      ? visibilityVerdict(moved, 'public', context.standing)
      : was === 'public' && now === 'private'
        ? visibilityVerdict(moved, 'private', context.standing)
        : null;
  if (refusal !== null) {
    throw new BoardError('forbidden', `${ref}: ${refusal.message}, and moving it there would do that`, refusal.allowed);
  }
  return {
    task: withoutOwnTopic({
      ...withEvent(moved, { type: 'reparented', from: task.parent, to, reason: action.reason ?? null }, context),
      parent: to,
    }),
  };
};

/**
 * Applies one action request to one task. `focus` changes nothing on the task (the service records it
 * on the session), so it answers `task: null` once its authority is proved. `refile` needs the target
 * board's lanes, which the service reads first. `reparent` needs the caller's standing on the NEW parent.
 */
export const applyAction = (
  task: Task,
  action: TaskActionRequest,
  context: TaskContext,
  parentStanding: BoardStanding | null = null,
): TaskOutcome => {
  const outcome = applyOne(task, action, context, parentStanding);
  // ONE invariant, enforced here for every write that touches a task's waits or claims (`writesDependencyGraph`): the clash queue
  // runs again for the task, so every wait the merge gate holds is a stored row. The service settles the tasks it reaches.
  return outcome.task === null || !writesDependencyGraph(action)
    ? outcome
    : { ...outcome, task: settleClashes(outcome.task, context) };
};

const applyOne = (
  task: Task,
  action: TaskActionRequest,
  context: TaskContext,
  parentStanding: BoardStanding | null,
): TaskOutcome => {
  const ref = formatTaskRef(task);
  switch (action.action) {
    case 'focus':
      requireStanding('focus', context.standing, task);
      return { task: null };
    case 'block':
      requireStanding('block', context.standing, task);
      requireOpen(task, 'block');
      if (action.kind !== undefined) return blockOfKind(task, { ...action, kind: action.kind }, context);
      return {
        task: {
          ...withEvent(task, { type: 'blocked', reason: action.reason }, context),
          ...putExternalWait(task, action.reason, context.now),
        },
      };
    case 'unblock':
      requireStanding('unblock', context.standing, task);
      if (action.kind !== undefined) return unblockOfKind(task, { ...action, kind: action.kind }, context);
      if (!waitsOnExternal(task)) {
        const kinds = [...new Set(openNonCardBlocks(task).map(block => `--kind ${block.kind}`))];
        throw new BoardError(
          'invalid',
          kinds.length === 0
            ? `${ref} is not blocked`
            : `${ref} is blocked by something else: say which (${kinds.join(' or ')})`,
        );
      }
      return {
        task: {
          ...withEvent(task, { type: 'unblocked', reason: action.reason ?? null }, context),
          blocked: null,
          ...(task.worldBlocks === undefined
            ? {}
            : { worldBlocks: task.worldBlocks.filter(block => block.kind !== EXTERNAL_WAIT_KIND) }),
        },
      };
    case 'depend':
      return depend(task, action, context);
    case 'undepend':
      return undepend(task, action, context);
    case 'drop':
      requireStanding('drop', context.standing, task);
      requireOpen(task, 'drop');
      if (unreadOf(task) !== undefined) requireNotFerrets(task, UNREAD_KIND, context);
      return {
        task: stageDropped({
          ...withEvent(task, { type: 'dropped', reason: action.reason }, context),
          dropped: { reason: action.reason, at: context.now },
        }),
      };
    case 'bring-back': {
      requireStanding('bring-back', context.standing, task);
      const back = broughtBack(task, action.reason, context.index);
      return { task: withEvent(back.task, back.move, context) };
    }
    case 'clarify': {
      requireStanding('clarify', context.standing, task);
      const clarification: BoardClarification = {
        text: action.text,
        source: action.source,
        at: context.now,
        by: context.actor,
      };
      return {
        task: {
          ...withEvent(task, { type: 'clarified', text: action.text, source: action.source }, context),
          clarifications: [...task.clarifications, clarification],
        },
      };
    }
    case 'link':
      return link(task, action, context);
    case 'assign':
      if (context.handsDown !== true) requireAssign(context.standing, task);
      if (action.assignee === task.assignee) throw new BoardError('invalid', `${ref} is already assigned that way`);
      return {
        task: {
          ...withEvent(
            task,
            {
              type: 'assigned',
              from: task.assignee,
              to: action.assignee,
              ...(context.handsDown === true ? { handedDown: true as const } : {}),
            },
            context,
          ),
          assignee: action.assignee,
        },
      };
    case 'claim': {
      const actor = context.actor;
      if (context.claimedFrom === undefined || actor.kind !== 'ferret') {
        const caller: BoardCaller =
          actor.kind === 'ferret' ? { kind: 'ferret', ferret: actor.ferret } : { kind: 'owner' };
        throw new BoardError('forbidden', claimRefusalMessage(task, caller));
      }
      const claimer = actor.ferret;
      const claimed: Task = {
        ...withEvent(
          task,
          { type: 'assigned', from: task.assignee, to: claimer, claimedFrom: context.claimedFrom },
          context,
        ),
        assignee: claimer,
      };
      // A claim is work starting: a part of a triaged task goes to work, a task nobody triaged is refused.
      // The same dependency rule as an explicit move to work: a task that waits on something is not claimed (nothing is written).
      const quick = admitQuickStart(claimed, context);
      return {
        task:
          quick === null
            ? claimed
            : withEvent(
                { ...claimed, work: quick.work, laneId: quick.lane },
                { type: 'staged', from: quick.from, to: quick.to, reason: quick.reason, lane: quick.lane },
                context,
              ),
      };
    }
    case 'adopt': {
      const actor = context.actor;
      if (context.adoptedFrom === undefined || actor.kind !== 'ferret') {
        throw new BoardError(
          'forbidden',
          `only a live lead may adopt ${ref}, and only when its owner ferret and its assignee have both ended`,
        );
      }
      const adopter = actor.ferret;
      return {
        task: {
          ...withEvent(
            task,
            {
              type: 'assigned',
              from: task.assignee,
              to: adopter,
              adopted: {
                from: context.adoptedFrom,
                reason: action.reason ?? `owner ferret ${task.owner} and assignee ${effectiveAssignee(task)} ended`,
              },
            },
            context,
          ),
          owner: adopter,
          assignee: adopter,
        },
      };
    }
    case 'note':
      requireStanding('note', context.standing, task);
      if (action.text === HAVE_IT && addsNothing(task, context.actor, Date.parse(context.now))) return { task: null };
      return { task: withEvent(task, { type: 'note', text: action.text }, context) };
    case 'edit':
      return edit(task, action, context);
    case 'file':
      return file(task, action, context);
    case 'order':
      requireStanding('order', context.standing, task);
      if (action.order === task.order) throw new BoardError('invalid', `${ref} already has that order`);
      return {
        task: {
          ...withEvent(task, { type: 'ordered', from: task.order, to: action.order }, context),
          order: action.order,
        },
      };
    case 'refile':
      return refile(task, action, context);
    case 'reparent':
      return reparent(task, action, context, parentStanding);
    case 'visibility':
      return setVisibility(task, action, context);
  }
};

// ---------------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------------

export interface NewTaskContext {
  readonly id: TaskId;
  readonly machineId: string;
  readonly now: string;
  readonly actor: TaskActor;
  readonly standing: BoardStanding;
  /** The accountable ferret: the creating session, or the assignee the owner named. */
  readonly owner: string;
  readonly projectId: BoardProjectId;
  readonly index: BoardIndex;
}

/** The Work block every task is born with: stage `triage`, whose sizing decides the path (a quick task skips the spec step). */
const BORN_WORK: WorkBlock = { kind: 'make', stage: 'triage' };

/** A new task, before the store has it: at stage `triage`, in the lane that stage shows (`new`). */
export const newTask = (request: TaskCreateRequest, context: NewTaskContext): Task => {
  const laneId = workLaneOfTask({ work: BORN_WORK, assignee: request.assignee });
  const created: TaskEvent = { seq: 1, at: context.now, actor: context.actor, type: 'created', laneId };
  for (const dependency of request.dependsOn) requireLocalTask(context.index, dependency.task, 'dependency');
  return {
    format: 1,
    id: context.id,
    machineId: context.machineId,
    projectId: context.projectId,
    laneId,
    work: BORN_WORK,
    kind: request.kind,
    title: request.title,
    summary: request.summary,
    ask: request.ask,
    clarifications: [],
    premise: request.premise,
    context: request.context,
    terms: request.terms,
    brief: request.brief,
    howToTest: request.howToTest,
    ...(request.progress === undefined ? {} : { progress: request.progress }),
    owner: context.owner,
    assignee: request.assignee,
    parent: request.parent,
    dependsOn: request.dependsOn.map(dependency => ({ task: { id: dependency.task.id }, until: dependency.until })),
    blocked: null,
    dropped: null,
    links: { prs: [], branch: request.branch ?? null, commits: [], docs: request.docs },
    files: request.files,
    order: null,
    createdAt: context.now,
    createdBy: context.actor,
    history: [created],
    facts: factsFromHistory([created]),
  };
};
