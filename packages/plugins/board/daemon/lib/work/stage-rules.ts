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
  type CardStage,
  discoveryDone,
  formatTaskRef,
  hasHisTag,
  isDone,
  MAX_TASK_TITLE_LENGTH,
  moveTo,
  phaseContextOf,
  routeAfterTriage,
  specPhaseFacts,
  trackAssumptions,
  type TrackedAssumption,
  type Task,
  type TriageRecord,
  type TriageRoute,
  type WorkBlock,
  type WorkDiscovery,
  type WorkDiscoveryRecord,
  type WorkKind,
  type WorkOrigin,
  WORK_SIZES,
} from '../../../contract/index.ts';
import type { Waiting } from './dependencies.ts';
import { type Holds, NO_HOLDS } from './holds.ts';
import { isTinyAtWork, stillTinySentence } from './outgrown.ts';
import { hasProvenCheck } from './spec-facts.ts';
import { isCut, isPhase, rank } from './step-back.ts';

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

/** What the service knows of the task beyond the stored fields. */
export interface TriageFacts {
  /** The task has live children: triage already made one, or somebody put work under it. */
  readonly hasChildren: boolean;
  /** The owner writes it himself: only he may make a task smaller than it was once it had a plan or was at work. */
  readonly byOwner?: boolean;
}

const LEVELS: readonly TriageRecord['risk']['level'][] = ['low', 'medium', 'high'];

/**
 * Why `record` may not take the place of the one the task has: a task that had a plan or was at work and went back to triage would need
 * neither plan nor yes nor review once somebody called it tiny, or an answer to find. So a ferret's new triage makes it bigger, never smaller.
 */
const smaller = (task: Task, record: TriageRecord): string | undefined => {
  const had = task.work.triage;
  if (had === undefined) return undefined;
  const began =
    isCut(task) ||
    task.history.some(event => event.type === 'staged' && isPhase(event.to) && rank(event.to) >= rank('work'));
  if (task.work.spec === undefined && !began) return undefined;
  const less = [
    ...((had.kind === 'make' || had.kind === 'act') && record.kind !== had.kind ? [`kind ${had.kind}`] : []),
    ...(WORK_SIZES.indexOf(record.size) < WORK_SIZES.indexOf(had.size) ? [`size ${had.size}`] : []),
    ...(LEVELS.indexOf(record.risk.level) < LEVELS.indexOf(had.risk.level) ? [`risk ${had.risk.level}`] : []),
    ...had.risk.tags.filter(tag => !record.risk.tags.includes(tag)).map(tag => `risk tag ${tag}`),
    ...(record.emergency && !had.emergency ? ['no emergency'] : []),
  ];
  return less.length === 0
    ? undefined
    : `&${task.id} had a plan or was at work already, so a new triage may make it bigger, never smaller: keep ${less.join(', ')}. Only the owner makes it smaller`;
};

/** The kind of task each route makes; a part and a next task of a Discovery are no route's, and keep the kind their own record says. */
const ORIGIN_KIND: Readonly<Partial<Record<WorkOrigin['kind'], WorkKind>>> = { mitigation: 'act', scoping: 'find-out' };

/** The facts a new triage replaces; everything else on the block (priority, deadline, topic, spec) is kept. */
const withoutTriageFacts = ({ resumeTo: _r, emergency: _e, discovery: _d, proof: _p, made: _m, ...rest }: WorkBlock) =>
  rest;

/**
 * The block a triage record gives a task (its kind, stage `triage`, the record, discovery's tracked list started from
 * triage's assumptions). A task is born at stage `triage` with a bare block. A task already triaged is
 * triaged again only while it still stands at `triage` and triage made nothing under it: past that, a change of mind is
 * a new spec, not a new record. A tiny task at work that grew stands at `triage` again when it comes here (`outgrown.ts`).
 */
export const triagedWork = (
  task: Task,
  record: TriageRecord,
  facts: TriageFacts,
): BoardResult<TriagedWork, WorkRefusal> => {
  if (task.dropped !== null)
    return refuse(`&${task.id} is dropped: a finished task is not triaged (a new task is a new task)`);
  // A ferret may put a task nobody triaged where it stands; its first record is still written there.
  const late = task.work.triage === undefined && (task.work.stage === 'discovery' || task.work.stage === 'spec');
  if (task.work.stage !== 'triage' && !late)
    return refuse(
      isTinyAtWork(task)
        ? stillTinySentence(task)
        : `&${task.id} is at ${task.work.stage}: triage is written while a task stands at triage; a change of mind is a new spec version`,
    );
  if (task.work.triage !== undefined && facts.hasChildren)
    return refuse(
      `&${task.id} was triaged and work was made under it, so it is not triaged again: change the plan with the lead of that work`,
    );
  const less = facts.byOwner === true ? undefined : smaller(task, record);
  if (less !== undefined) return refuse(less);
  // One text is one assumption: discovery settles an assumption by its text, so two with the same text would be one settlement
  // reading two entries (and one could say it blocks while the other says it does not).
  const repeated = record.assumptions.find((a, at) => record.assumptions.findIndex(b => b.text === a.text) !== at);
  if (repeated !== undefined)
    return refuse(
      `the assumption "${repeated.text}" is raised twice: an assumption is one text, so raise it once (blocking when either says it blocks)`,
    );
  const tracked = trackAssumptions(record.assumptions);
  if (!tracked.ok) return refuse(tracked.error.reason);
  // A task made to mitigate an emergency IS the emergency's first step: its own triage keeps the emergency whatever the
  // record says, and routes by clarity alone, so it never makes a mitigation of its own (one child, not a chain).
  const mitigation = task.work.origin?.kind === 'mitigation';
  // A task a route made keeps the kind the route gave it, whatever its own record says: a mitigation is an `act`, a scoping
  // is a `find-out` (the holds on its parent read it as done only by that kind's own finish).
  const origin = task.work.origin;
  const kind = (origin === undefined ? undefined : ORIGIN_KIND[origin.kind]) ?? record.kind;
  // A plan nobody had to say yes to was let through for what the task was then: what it is now is judged on its next version. A lead's yes stands, unless
  // the task is now one the owner has to say yes to.
  const { spec } = task.work;
  const via = spec?.approved?.via;
  const plan =
    spec !== undefined && (via === 'none' || (via === 'lead' && hasHisTag(record.risk.tags, mitigation)))
      ? (({ approved: _old, ...rest }) => rest)(spec)
      : spec;
  const work: WorkBlock = {
    ...withoutTriageFacts(task.work),
    // A task made for an agenda of a topic is put on that topic when it is triaged (a child reads its top task's).
    ...(task.work.topic === undefined && task.topic !== undefined && task.parent === null ? { topic: task.topic } : {}),
    kind,
    stage: task.work.stage,
    ...(plan === undefined ? {} : { spec: plan }),
    triage: { ...withoutQuick(record), kind },
    discovery: { outcome: null, assumptions: [...tracked.value] },
    ...(record.emergency || mitigation ? { emergency: true } : {}),
  };
  return boardOk({ work, route: routeAfterTriage(mitigation ? { ...record, emergency: false } : record) });
};

/**
 * Which of the facts a spec holds a move reads: `splits` from the stored spec text (a task with none splits nowhere), and
 * `hasProvenCheck` from the one proof-check reader (E14: the proof of a quiet watch window needs it).
 */
export const specFactsOf = (work: WorkBlock): { readonly splits: boolean; readonly hasProvenCheck: boolean } => ({
  splits: work.spec?.markdown === undefined ? false : specPhaseFacts(work.kind, work.spec.markdown).splits,
  hasProvenCheck: hasProvenCheck(work.spec?.markdown),
});

/** The stages a caller may never name: each has its own verb or owner. */
export const NOT_BY_STAGE: Readonly<Partial<Record<CardStage, string>>> = {
  failed:
    'failed is written only by the scheduler when a deadline passes; to give a task up, drop it with `fy task drop`',
  superseded: 'superseded is written by a new spec version that replaces an approved one, never by a stage move',
  dropped: 'a task is dropped with `fy task drop <id> --reason`, which keeps the reason',
};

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
  // A second fan-out adds to the first: every task discovery fanned into stays named, so none of its waits is forgotten.
  const outcome =
    record.outcome?.outcome === 'fanned-out' && discovery.outcome?.outcome === 'fanned-out'
      ? {
          outcome: 'fanned-out' as const,
          children: [...new Set([...discovery.outcome.children, ...record.outcome.children])],
        }
      : (record.outcome ?? discovery.outcome);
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

/** The stages whose entry needs every dependency done: the work itself and what follows it. */
export const NEEDS_UNBLOCKED: readonly CardStage[] = ['work', 'built', 'proven', 'done'];

/**
 * The tracked list a move starts from: what is stored, or (a task whose block never held one) triage's own assumptions,
 * all open. A stored list that lacks an assumption triage raised is refused with a sentence: a move writes the list it
 * reads back, so moving on a short list would lose the assumption for good.
 */
export const trackedDiscovery = (
  task: Task,
  work: WorkBlock,
  triage: TriageRecord,
): BoardResult<WorkDiscovery, WorkRefusal> => {
  if (work.discovery === undefined) {
    const started = trackAssumptions(triage.assumptions);
    return started.ok ? boardOk({ outcome: null, assumptions: [...started.value] }) : refuse(started.error.reason);
  }
  // Per TEXT, not per entry: a stored list may hold one text twice (a triage written before a text had to be unique), and one
  // blocking entry makes the text blocking, so such a task still moves and can still be triaged again.
  const have = new Map<string, boolean>();
  for (const assumption of work.discovery.assumptions)
    have.set(assumption.text, (have.get(assumption.text) ?? false) || assumption.blocking);
  const blocks = new Map<string, boolean>();
  for (const assumption of triage.assumptions)
    blocks.set(assumption.text, (blocks.get(assumption.text) ?? false) || assumption.blocking);
  const lost = triage.assumptions.find(assumption => !have.has(assumption.text));
  if (lost !== undefined)
    return refuse(
      `&${task.id} tracks too few assumptions: triage raised "${lost.text}" and the tracked list does not hold it, so it is not moved; ask the owner to repair the task`,
    );
  // The tracked list is the one discovery settles: an entry that says another thing than triage about whether it BLOCKS
  // would let a blocking unknown be cleared without a settlement.
  const disagrees = [...blocks].find(([text, blocking]) => have.get(text) !== blocking);
  return disagrees === undefined
    ? boardOk(work.discovery)
    : refuse(
        `&${task.id} tracks "${disagrees[0]}" as ${disagrees[1] ? 'not blocking' : 'blocking'} but triage raised it as ${disagrees[1] ? 'blocking' : 'not blocking'}, so it is not moved; ask the owner to repair the task`,
      );
};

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
  waiting: readonly Waiting[] = [],
  holds: Holds = NO_HOLDS,
  /** The owner's disposition is in (the owner moves it): a held task may go back to a phase. */
  lifted = false,
): BoardResult<StageChange, WorkRefusal> => {
  const work = task.work;
  if (work === undefined) return refuse(`&${task.id} has not been triaged: write its triage first (fy task triage)`);
  if (work.triage === undefined)
    return refuse(`&${task.id} has no triage record: write it first (fy task triage), then move it`);
  const forbidden = NOT_BY_STAGE[request.stage];
  if (forbidden !== undefined) return refuse(forbidden);
  const from = work.stage;
  const reason = request.reason ?? null;
  const tracked = trackedDiscovery(task, work, work.triage);
  if (!tracked.ok) return tracked;
  let discovery: WorkDiscovery = tracked.value;
  if (request.discovery !== undefined) {
    if (!PHASES_WITH_OUTCOME.includes(from))
      return refuse(`discovery is recorded while a task stands in discovery; &${task.id} is at ${from}`);
    // A discovery that fanned out ends only when the tasks it STORED as fanned into are done (not when an edge says so):
    // until then it is neither clear nor inconclusive.
    const ends = request.discovery.outcome?.outcome;
    const holding = holds.fanned;
    if ((ends === 'clear' || ends === 'inconclusive') && holding.length > 0)
      return refuse(
        `&${task.id} fanned out into ${holding.map(each => formatTaskRef(each)).join(', ')}, which ${holding.length === 1 ? 'is' : 'are'} not done: record ${ends} when they are`,
        'blocked-by',
      );
    // A vague task is scoped first: its discovery is not clear while the scoping made for it is open.
    if (ends === 'clear' && holds.scoping.length > 0)
      return refuse(
        `&${task.id} is vague: its discovery is not clear until its scoping ${holds.scoping.map(each => formatTaskRef(each)).join(', ')} is done`,
        'blocked-by',
      );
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
    unplanned: work.spec?.approved === undefined,
    resumeTo: work.resumeTo ?? null,
    assumptions: discovery.assumptions,
    discoveryOutcome: discovery.outcome,
  });
  const moved = moveTo(from, request.stage, context);
  if (!moved.ok) return refuse(`${moved.error.reason} (${moved.error.code})`);
  const to = moved.value;
  const planned = from === 'work' && to === 'spec';
  if (planned && (reason ?? '').trim() === '')
    return refuse(`say why &${task.id} needs a plan after all: fy task stage ${task.id} spec --reason "…"`);
  // The yes is the gate out of spec: a task reaches plans or work only with an approved spec (`fy task approve`, or the rule that says it needs none).
  if (from === 'spec' && (to === 'plans' || to === 'work') && work.spec?.approved === undefined)
    return refuse(
      `&${task.id} has no approved spec: write it (fy task spec) and get its yes (fy task approve) before it moves to ${to}`,
      'blocked-by',
    );
  const mitigating = holds.mitigation[0];
  if (from === 'triage' && (to === 'discovery' || to === 'spec') && mitigating !== undefined)
    return refuse(
      `&${task.id} is an emergency: it does not leave triage until its mitigation ${formatTaskRef(mitigating)} is done (mitigate first, then investigate)`,
      'blocked-by',
    );
  if (to === 'spec' && holds.scoping.length > 0)
    return refuse(
      `&${task.id} is vague: it does not reach spec until its scoping ${holds.scoping.map(each => formatTaskRef(each)).join(', ')} is done`,
      'blocked-by',
    );
  // The rounds stopped this task: only the owner's disposition sends it back to a phase (a park keeps the hold below).
  if (work.ownerHold !== undefined && isPhase(to) && !lifted)
    return refuse(
      `&${task.id} is held for the owner: the rounds stopped it (${work.ownerHold.words}). Only the owner's choice sends it back to ${to}`,
      'blocked-by',
    );
  if (NEEDS_UNBLOCKED.includes(to) && waiting.length > 0)
    return refuse(
      `&${task.id} cannot start ${to} while it waits on ${waiting.map(each => formatTaskRef(each.ref)).join(', ')}`,
      'blocked-by',
    );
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
  const { proof: _ends, resumeTo: _returned, milestones: _old, ownerHold: held, ...kept } = work;
  // A done its helper signalled was about the change without a plan.
  const { doneSignalledAt: _signalled, ...unsignalled } = kept;
  const rest = planned ? unsignalled : kept;
  const parkedFrom = to === 'parked' || to === 'stalled' ? (isPhase(from) ? from : work.resumeTo) : undefined;
  const next: WorkBlock = {
    ...rest,
    stage: to,
    // Back to its plan it is no quick task any more: it takes a spec, the yes and its rounds like every other.
    ...(planned ? { triage: withoutQuick(work.triage) } : {}),
    discovery,
    ...(Object.keys(milestones).length === 0 ? {} : { milestones }),
    ...(parkedFrom === undefined ? {} : { resumeTo: parkedFrom }),
    // A park keeps the hold (parking is no disposition); every other move to a phase was lifted by the owner.
    ...(to === 'parked' && held !== undefined ? { ownerHold: held } : {}),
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
  /** Stored on the child: why it exists (the task whose emergency it stops, or whose goal it scopes). */
  readonly origin: WorkOrigin;
}

/** The most words a task title holds (the title schema's rule). */
const MAX_TITLE_WORDS = 5;

/**
 * `prefix` (one word) and as much of the parent's title as the title schema takes: at most five words in all and
 * {@link MAX_TASK_TITLE_LENGTH} characters, cut at a word boundary. A first word that alone is too long is cut at the limit,
 * the one place there is no boundary to cut at. The full parent title goes in the child's brief.
 */
export const childTitle = (prefix: string, parentTitle: string): string => {
  const room = MAX_TASK_TITLE_LENGTH - prefix.length - 1;
  const [first = '', ...rest] = parentTitle.trim().split(/\s+/u);
  const letters = Array.from(first);
  while (letters.join('').length > room) letters.pop();
  let body = letters.join('');
  for (const word of rest.slice(0, MAX_TITLE_WORDS - 2)) {
    if (body.length + 1 + word.length > room) break;
    body = `${body} ${word}`;
  }
  return `${prefix} ${body}`;
};

/**
 * The child a route calls for, if any. An emergency goes first whatever the clarity (`routeAfterTriage`): its mitigation is
 * an `act` child marked emergency. A vague task gets a `find-out` child of inquiry `scoping`, the lead being its owner.
 */
export const triageChildOf = (task: Pick<Task, 'id' | 'title'>, route: TriageRoute): TriageChild | null => {
  switch (route) {
    case 'mitigate-first':
      return {
        purpose: 'mitigate',
        kind: 'act',
        title: childTitle('Mitigate:', task.title),
        emergency: true,
        origin: { kind: 'mitigation', of: task.id },
        brief: `Parent task: ${task.title}\n\nStop the harm first: mitigate, then investigate, then make the real fix. Write the steps in the spec, each with its check and its own 'Undo: <how>' line (a step without one asks the owner).`,
      };
    case 'scoping-with-owner':
      return {
        purpose: 'scope',
        kind: 'find-out',
        title: childTitle('Scope:', task.title),
        emergency: false,
        origin: { kind: 'scoping', of: task.id },
        brief: `Parent task: ${task.title}\n\nInquiry: scoping. The goal is unclear: find out with the owner what is in and out, the smallest useful slice and the open choices. The parent task waits for the answer.`,
      };
    case 'spec':
    case 'discovery':
      return null;
  }
};

/** A person's or ferret's triage never sets the Board's own `quick` mark: only a quick start does. */
export const withoutQuick = (record: TriageRecord): TriageRecord => {
  const { quick: _quick, ...rest } = record;
  return rest;
};
