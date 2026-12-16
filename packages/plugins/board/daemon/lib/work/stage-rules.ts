/**
 * TRIAGE AND STAGE MOVES AS PURE RULES (Work wiring E2). Each function takes a stored task and what was asked and returns the
 * `work` block the task should now hold, or a refusal in words. No store, no clock (`now` is handed in), no caller: the
 * service reads the task, asks these, and writes what comes back.
 *
 * WHY every move goes through `phaseContextOf` and `moveTo` (part A): the context of a move is derived from the stored
 * triage record and the stored discovery facts and from nothing else, so a caller cannot hand-build one that freezes a task
 * with no forward move (A1, A3), and the assumptions fed to it are always the FULL tracked list, triage's and discovery's (A2).
 */
import {
  addAssumptions,
  type BoardErrorCode,
  type BoardResult,
  boardErr,
  boardOk,
  type CardPhase,
  type CardStage,
  CARD_PHASES,
  discoveryDone,
  isDone,
  moveTo,
  phaseContextOf,
  routeAfterTriage,
  trackAssumptions,
  type TrackedAssumption,
  type Task,
  type TriageRecord,
  type TriageRoute,
  type WorkBlock,
  type WorkDiscovery,
  type WorkDiscoveryRecord,
  type WorkKind,
} from '../../../contract/index.ts';

/** A refusal: the board's own code and the sentence the caller reads, saying what to do instead. */
export interface WorkRefusal {
  readonly code: BoardErrorCode;
  readonly message: string;
}

const refuse = (message: string, code: BoardErrorCode = 'invalid'): BoardResult<never, WorkRefusal> =>
  boardErr({ code, message });

/** What triage decided: the block to store and the route the record gave. */
export interface TriagedWork {
  readonly work: WorkBlock;
  readonly route: TriageRoute;
}

/** What the service knows of the task beyond the stored fields: whether its old lane is a closed one. */
export interface TriageFacts {
  readonly closedLane: boolean;
  /** The task has live children: triage already made one, or somebody put work under it. */
  readonly hasChildren: boolean;
}

/** The facts a new triage replaces; everything else on the block (priority, deadline, topic, spec) is kept. */
const withoutTriageFacts = ({ resumeTo: _r, emergency: _e, discovery: _d, proof: _p, ...rest }: WorkBlock) => rest;

/**
 * The block a triage record gives a task. A task with no `work` block is a legacy task: triage is what gives it one (kind,
 * stage `triage`, the record, discovery's tracked list started from triage's assumptions). A task already triaged is
 * triaged again only while it still stands at `triage` and triage made nothing under it: past that, a change of mind is
 * a new spec, not a new record.
 */
export const triagedWork = (
  task: Task,
  record: TriageRecord,
  facts: TriageFacts,
): BoardResult<TriagedWork, WorkRefusal> => {
  if (task.kind !== 'feature')
    return refuse(
      `&${task.id} is not a feature: only an F task takes a Work triage (a bug, infra or chore keeps its lanes)`,
    );
  if (task.dropped !== null)
    return refuse(`&${task.id} is dropped: a finished task is not triaged (a new task is a new task)`);
  if (task.work === undefined && facts.closedLane)
    return refuse(`&${task.id} is closed: a finished task is not triaged (a new task is a new task)`);
  if (task.work !== undefined && task.work.stage !== 'triage')
    return refuse(
      `&${task.id} is at ${task.work.stage}: triage is written while a task stands at triage; a change of mind is a new spec version`,
    );
  if (task.work?.triage !== undefined && facts.hasChildren)
    return refuse(
      `&${task.id} was triaged and work was made under it, so it is not triaged again: change the plan with the lead of that work`,
    );
  const tracked = trackAssumptions(record.assumptions);
  if (!tracked.ok) return refuse(tracked.error.reason);
  const work: WorkBlock = {
    ...(task.work === undefined ? {} : withoutTriageFacts(task.work)),
    kind: record.kind,
    stage: 'triage',
    triage: record,
    discovery: { outcome: null, assumptions: [...tracked.value] },
    ...(record.emergency ? { emergency: true } : {}),
  };
  return boardOk({ work, route: routeAfterTriage(record) });
};

/** Which of the facts a spec holds a move reads. E3 fills this from the parsed spec; until a spec can be written, neither holds. */
const specFactsOf = (_work: WorkBlock): { readonly splits: boolean; readonly hasProvenCheck: boolean } => ({
  splits: false,
  hasProvenCheck: false,
});

/** The stages a caller may never name: each has its own verb or owner. */
const NOT_BY_STAGE: Readonly<Partial<Record<CardStage, string>>> = {
  failed:
    'failed is written only by the scheduler when a deadline passes; to give a task up, drop it with `fy task drop`',
  superseded: 'superseded is written by a new spec version that replaces an approved one, never by a stage move',
  dropped: 'a task is dropped with `fy task drop <id> --reason`, which keeps the reason',
};

const isPhase = (stage: CardStage): stage is CardPhase => (CARD_PHASES as readonly string[]).includes(stage);

/** The discovery facts after a record: assumptions settled and found, and how it ended. */
export const recordedDiscovery = (
  discovery: WorkDiscovery,
  record: WorkDiscoveryRecord,
): BoardResult<WorkDiscovery, WorkRefusal> => {
  const added = addAssumptions(discovery.assumptions, record.add);
  if (!added.ok) return refuse(added.error.reason);
  const known = new Set(added.value.map(assumption => assumption.text));
  const unknown = record.settle.find(text => !known.has(text));
  if (unknown !== undefined) return refuse(`no assumption says "${unknown}": settle an assumption by its exact text`);
  const settle = new Set(record.settle);
  const assumptions: readonly TrackedAssumption[] = added.value.map(assumption =>
    settle.has(assumption.text) ? { ...assumption, status: 'settled' as const } : assumption,
  );
  const outcome = record.outcome ?? discovery.outcome;
  if (record.outcome?.outcome === 'clear' && !discoveryDone(assumptions))
    return refuse(
      'a clear discovery has no blocking assumption left open: settle each one (by its text) in the same record, or end it inconclusive',
    );
  return boardOk({ outcome, assumptions: [...assumptions] });
};

/** The change one stage request makes: the block to store and the pair of stages the history names. */
export interface StageChange {
  readonly work: WorkBlock;
  readonly from: CardStage;
  readonly to: CardStage;
  readonly reason: string | null;
}

const PHASES_WITH_OUTCOME: readonly CardStage[] = ['discovery'];

const kindWord = (kind: WorkKind): string => `${kind} task`;

/**
 * The block a stage request gives a task, or why it is refused. The order of the rules is the order a caller should fix
 * them in: what the task is, what may be named, what discovery found, then the move itself (part A's table).
 */
export const stagedWork = (
  task: Task,
  request: {
    readonly stage: CardStage;
    readonly reason?: string | undefined;
    readonly discovery?: WorkDiscoveryRecord | undefined;
  },
  now: string,
): BoardResult<StageChange, WorkRefusal> => {
  const work = task.work;
  if (work === undefined) return refuse(`&${task.id} has not been triaged: write its triage first (fy task triage)`);
  if (work.triage === undefined)
    return refuse(`&${task.id} has no triage record: write it first (fy task triage), then move it`);
  const forbidden = NOT_BY_STAGE[request.stage];
  if (forbidden !== undefined) return refuse(forbidden);
  const from = work.stage;
  const reason = request.reason ?? null;
  let discovery: WorkDiscovery = work.discovery ?? { outcome: null, assumptions: [] };
  if (request.discovery !== undefined) {
    if (!PHASES_WITH_OUTCOME.includes(from))
      return refuse(`discovery is recorded while a task stands in discovery; &${task.id} is at ${from}`);
    const recorded = recordedDiscovery(discovery, request.discovery);
    if (!recorded.ok) return recorded;
    discovery = recorded.value;
  }
  // The same stage with a discovery record writes the record and moves nothing (a fanned-out discovery stays where it is).
  if (request.stage === from) {
    if (request.discovery === undefined) return refuse(`&${task.id} is already at ${from}`);
    return boardOk({ work: { ...work, discovery }, from, to: from, reason });
  }
  const context = phaseContextOf(work.triage, {
    ...specFactsOf(work),
    resumeTo: work.resumeTo ?? null,
    assumptions: discovery.assumptions,
    discoveryOutcome: discovery.outcome,
  });
  const moved = moveTo(from, request.stage, context);
  if (!moved.ok) return refuse(`${moved.error.reason} (${moved.error.code})`);
  const to = moved.value;
  const milestones = {
    ...work.milestones,
    ...(to === 'built' && work.milestones?.builtAt === undefined ? { builtAt: now } : {}),
    ...(to === 'proven' ? { provenAt: now, ...(work.milestones?.builtAt === undefined ? { builtAt: now } : {}) } : {}),
  };
  if (to === 'done' && work.kind === 'make') {
    const finished = isDone('make', {
      built: milestones.builtAt !== undefined,
      proven: milestones.provenAt !== undefined,
      hasProvenCheck: context.hasProvenCheck,
    });
    if (!finished)
      return refuse(`a ${kindWord(work.kind)} is done after it is built (and proven, when the spec says so)`);
  }
  // A live proof is only ever on a built task, and a move always leaves the stage it stood at: the proof ends with it.
  const { proof: _ends, resumeTo: _returned, milestones: _old, ...rest } = work;
  const parkedFrom = to === 'parked' || to === 'stalled' ? (isPhase(from) ? from : work.resumeTo) : undefined;
  const next: WorkBlock = {
    ...rest,
    stage: to,
    discovery,
    ...(Object.keys(milestones).length === 0 ? {} : { milestones }),
    ...(parkedFrom === undefined ? {} : { resumeTo: parkedFrom }),
  };
  return boardOk({ work: next, from, to, reason });
};

/** A child task triage makes for its route. The title is at most five words (the task title rule). */
export interface TriageChild {
  readonly purpose: 'mitigate' | 'scope';
  readonly kind: 'act' | 'find-out';
  readonly title: string;
  readonly emergency: boolean;
  readonly brief: string;
}

const words = (text: string, count: number): string => text.trim().split(/\s+/u).slice(0, count).join(' ');

/**
 * The child a route calls for, if any. An emergency goes first whatever the clarity (`routeAfterTriage`): its mitigation is
 * an `act` child marked emergency. A vague task gets a `find-out` child of inquiry `scoping`, the lead being its owner.
 */
export const triageChildOf = (task: Pick<Task, 'title' | 'ask'>, route: TriageRoute): TriageChild | null => {
  switch (route) {
    case 'mitigate-first':
      return {
        purpose: 'mitigate',
        kind: 'act',
        title: `Mitigate: ${words(task.title, 4)}`,
        emergency: true,
        brief:
          'Stop the harm first: mitigate, then investigate, then make the real fix. Write the steps (each with its check and its undo) in the spec.',
      };
    case 'scoping-with-owner':
      return {
        purpose: 'scope',
        kind: 'find-out',
        title: `Scope: ${words(task.title, 4)}`,
        emergency: false,
        brief:
          'Inquiry: scoping. The goal is unclear: find out with the owner what is in and out, the smallest useful slice and the open choices. The parent task waits for the answer.',
      };
    case 'spec':
    case 'discovery':
      return null;
  }
};
