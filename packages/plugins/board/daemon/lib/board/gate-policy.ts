/**
 * TASK ASKS — the pure half (docs/board.md § Tasks show progress; their asks ride the agenda). When an owner-asked task
 * enters a lane whose stage is a gate, the daemon puts ONE task ask on the agenda that carries it; this file decides,
 * from the task and its lanes alone, whether a task is at a gate now, which entry put it there, what a new task agenda
 * says, and where the owner's answer sends the task. `GateItems` (`gate-items.ts`) does the reading and writing.
 */
import type { RaiseInput } from '@ferretry/core-asks/contract/v2';
import {
  type Task,
  type TaskGate,
  type TaskGateOption,
  type TaskRef,
  clipAtWord,
  factsOf,
  formatTaskRef,
  type GateOption,
  type GateOutcomeError,
  type GuideProduct,
  gateAskLabels,
  gateAskLine,
  gateOptions,
  gateOutcomeLane,
  gateReference,
  gateStyle,
  isSubTask,
  type Lane,
  type LaneSet,
  laneOf,
  NOTHING_TO_TRY_PREFIX,
  openNonCardBlocks,
  tryItText,
  type Workflow,
} from '../../../contract/index.ts';
import type { TaskAudience } from './authority.ts';

/** The longest task title, subject, reason and body an ask carries (Asks' own limits, so a draft always parses). */
const MAX_ASK_TITLE_LENGTH = 60;
const MAX_ASK_SUBJECT_LENGTH = 240;
const MAX_ASK_BODY_LENGTH = 64_000;

/** What a task's ask asks of the owner beside its buttons: the buttons move the task; the ferret closes it. */
const TASK_ASK_HOW_TO_RESOLVE = "Answer the task's ask here (its buttons move the task); reply to talk it over.";
import { taskVisibility } from './visibility.ts';
import { livePrs } from '../../../contract/pr-selection.ts';

/** Where an option leads, or why it leads nowhere on this board. */
type GateOutcomeLane = { readonly ok: true; readonly lane: Lane } | { readonly ok: false; readonly message: string };

/**
 * WHICH LANES ARE GATES, and where each option goes: the workflow model's answer. A port, so the gate items read
 * the one model and a test can name its own gates.
 */
export interface GateLanes {
  /** The lane's gate options in gate order; empty when its stage is automatic. */
  options(lane: Lane): readonly TaskGateOption[];
  /** The lane the option sends a task of this workflow to. */
  outcomeLane(laneSet: LaneSet, workflow: Workflow, laneId: string, optionId: string): GateOutcomeLane;
}

/** An option as the ask carries it: the outcome by its kind alone (`TaskGateOption`). */
const gateOption = (option: GateOption): TaskGateOption => ({
  id: option.id,
  label: option.label,
  outcome: option.outcome.kind,
});

/** Why an option leads nowhere, in words. */
const outcomeProblem = (error: GateOutcomeError): string => {
  switch (error.code) {
    case 'not-a-gate':
      return `${error.laneId} does not wait on the owner any more`;
    case 'unknown-option':
      return `${error.laneId} has no option ${error.optionId} any more`;
    case 'no-next-lane':
      return `${error.laneId} has no lane after it`;
    default:
      return 'that lane is not on this board any more';
  }
};

/** The gates as each lane's stage declares them (`laneStage`, `gateOptions`, `gateOutcomeLane`). */
export const stageGateLanes: GateLanes = {
  options: lane => gateOptions(lane).map(gateOption),
  outcomeLane: (laneSet, workflow, laneId, optionId) => {
    const target = gateOutcomeLane(laneSet, workflow, laneId, optionId);
    return target.ok ? { ok: true, lane: target.value.lane } : { ok: false, message: outcomeProblem(target.error) };
  },
};

/**
 * The history `seq` of the event that put the task in the lane it is in now: its creation, a move, a reopen or a
 * refile there. `undefined` when its history says nothing of that lane (a task whose lane was renamed under it). Read
 * from the card's own `landed` fact, never from the history window.
 */
export const gateEntry = (task: Pick<Task, 'facts' | 'laneId'>): number | undefined => {
  const { landed } = factsOf(task);
  return landed !== null && landed.laneId === task.laneId ? landed.seq : undefined;
};

/** A task as the gates read it: the task, its board's lanes and name, and who asked for it. */
export interface GateTask {
  readonly task: Task;
  readonly laneSet: LaneSet | null;
  readonly audience: TaskAudience;
  readonly projectName?: string;
  /** The dependencies still holding the task back, as the board computes them (`blockedBy`); absent reads as none. */
  readonly blockedBy?: readonly TaskRef[];
  /** Its live sub-cards still being built (a backlog, active or review lane); absent reads as none. */
  readonly building?: number;
}

/**
 * The gate the task waits at NOW, or `undefined`: an external task, not dropped, in a lane whose stage is a gate,
 * with the history entry that put it there. An internal task never waits on the owner (its lead passes its gate),
 * and a sub-card never waits at a lane the owner tries things in (the parent carries the test).
 */
export const gateOf = (boardTask: GateTask, lanes: GateLanes): TaskGate | undefined => {
  const { task, laneSet } = boardTask;
  if (boardTask.audience !== 'external' || task.dropped !== null || laneSet === null) return undefined;
  const entry = gateEntry(task);
  if (entry === undefined) return undefined;
  return gateAt(boardTask, lanes, task.laneId, entry);
};

/**
 * The gate of lane `laneId` entered at `entry`, as the board's lanes declare it, whatever lane the task is in now: an
 * answer retried after the task moved on reads its first answer against the gate it was given at. `undefined` when that
 * lane is no gate (any more) or the task may not ask there.
 */
export const gateAt = (boardTask: GateTask, lanes: GateLanes, laneId: string, entry: number): TaskGate | undefined => {
  const { task, laneSet } = boardTask;
  if (boardTask.audience !== 'external' || task.dropped !== null || laneSet === null) return undefined;
  const lane = laneOf(laneSet, laneId);
  if (!lane.ok) return undefined;
  // The owner tests the parent: a sub-card never asks them to try it.
  if (isSubTask(task) && lane.value.category === 'verify') return undefined;
  const options = lanes.options(lane.value);
  if (options.length === 0) return undefined;
  return {
    cardId: task.id,
    laneId: lane.value.id,
    laneName: lane.value.name,
    entry,
    projectId: task.projectId,
    ...(boardTask.projectName === undefined ? {} : { projectName: boardTask.projectName }),
    cardTitle: clipAtWord(task.title, MAX_ASK_TITLE_LENGTH),
    options: [...options],
  };
};

/** The ask the lane makes, in one line, in the lane's own words (`gateAskLine`): what the task is, never its first step. */
const gateSubject = (gate: TaskGate, task: Pick<Task, 'title' | 'summary'>): string => {
  const said = task.summary.trim() === '' ? task.title : task.summary.trim();
  return clipAtWord(gateAskLine(gate, said).replaceAll(/\s+/gu, ' '), MAX_ASK_SUBJECT_LENGTH);
};

/**
 * EVERYTHING NEEDED TO TRY IT, written for someone cold (`tryItText`): the preview link first when the task has one, else
 * where to try it for real; the task's How to test as written; the shipped version and the PR. Never a cut-off copy: too
 * long for a body, the steps are a pointer to the task.
 */
const howToTestOf = (
  task: Pick<Task, 'id' | 'howToTest' | 'links'>,
  gate: Pick<TaskGate, 'options'>,
  product?: GuideProduct,
): string | undefined => {
  // An approval has nothing to try: its ask carries the task's own words (the plan) as written, when it has them.
  const steps = task.howToTest?.trim() ?? '';
  if (gateStyle(gate) === 'approval') {
    if (steps === '') return undefined;
    return steps.length <= MAX_ASK_BODY_LENGTH ? steps : pointerTo(task)(steps.length);
  }
  return tryItText(task, pointerTo(task), MAX_ASK_BODY_LENGTH, product);
};

const pointerTo = (task: Pick<Task, 'id'>) => (length: number) =>
  `How to test is ${length.toLocaleString('en-US')} characters, too long to show here (the most is ${MAX_ASK_BODY_LENGTH.toLocaleString('en-US')}). Open the task (${formatTaskRef(task)}) for the full steps.`;

/** A gate's ask as the adapter raises it: its entry (the raise key) and the v2 input. */
export interface GateAskDraft {
  /** `gate:<card>:<lane>:<entry>`: the raise key, so raising it again is the same ask. */
  readonly entry: string;
  readonly input: RaiseInput;
}

/**
 * The ask the daemon raises through Asks when a task enters a gate (#1552): ONE ask per entry into the gate, whose raise
 * key is `gate:<card>:<lane>:<entry>`, so raising it again is the same ask. It is ABOUT the task, carries the task's How
 * to test as its context and the gate's options in swipe order; answering it moves the task first, then marks the ask
 * answered.
 */
export const taskAskDraft = (
  gate: TaskGate,
  task: Pick<Task, 'id' | 'title' | 'summary' | 'howToTest' | 'links'>,
  ferret: string,
  product?: GuideProduct,
): GateAskDraft => {
  const where = gate.projectName === undefined ? gate.laneName : `${gate.laneName} on ${gate.projectName}`;
  const howToTest = howToTestOf(task, gate, product);
  return {
    entry: gateReference({ cardId: gate.cardId, laneId: gate.laneId, entry: gate.entry }),
    input: {
      kind: 'choice',
      title: gateSubject(gate, task),
      why: `${formatTaskRef(task)} reached ${where}.`,
      howToResolve: TASK_ASK_HOW_TO_RESOLVE,
      ...(howToTest === undefined ? {} : { context: howToTest }),
      options: gateAskLabels(gate).map(label => ({ label })),
      about: { kind: 'task', ref: task.id },
      from: ferret,
      raisedBy: 'daemon',
    },
  };
};

/** The reason a move from the Inbox is recorded with (the wire contract). */
export const gateMoveReason = (option: Pick<TaskGateOption, 'label'>): string => `${option.label} (from the Inbox)`;

// ---------------------------------------------------------------------------------------------------
// Try it only when there is something to try (docs/agenda.md § Try it only when there is something to try)
// ---------------------------------------------------------------------------------------------------

/** What the daemon does at a try-it gate: ask, hold the ask back, or find nothing to try. */
export type TryItVerdict =
  /** Something to try: the ask is put on the agenda, as it always was. */
  | { readonly kind: 'ask' }
  /** Blocked: no ask yet, and the task stays where it is. The next look after it is unblocked asks. */
  | { readonly kind: 'wait'; readonly why: string }
  /** Nothing a person could try: the task closes with this reason, and nobody is asked. */
  | { readonly kind: 'nothing'; readonly why: string };

/**
 * A How to test that says there is nothing to try, as a CLOSED GRAMMAR: the whole text (trimmed, one sentence, an
 * optional final period) is a declaration ("Nothing to try", "No user-visible change", "Docs only" …), optionally
 * followed by a reason from a closed list ("docs only", "internal refactor", "unit suites pass" …) or by a second
 * declaration, the clauses joined by ":" ";" "," or " — ". A word outside the grammar (after / while / when / should /
 * in / on …), a second sentence, a list, a step: none of it is a no-test statement, so the owner is asked. Verbs are
 * never blacklisted — a text is accepted only when every word of it is spoken for. When in doubt it is not.
 */
const NO_TEST_DECLARATION =
  /^(?:nothing (?:to (?:try|test)|for (?:you|the owner) to (?:try|test))|no (?:(?:(?:pwa|app|cli|user[- ]facing|user[- ]visible|visible) )(?:behaviou?r )?|behaviou?r )change|docs only|tests only|docs and tests only)$/iu;
/** The closed list of reasons a declaration may carry. */
const NO_TEST_REASON =
  /^(?:docs only|tests only|docs and tests only|internal refactor|refactor only|ci only|unit suites pass|no user[- ]visible change)$/iu;
/** What joins the clauses: a colon, a semicolon, a comma or a dash set apart by spaces (never the hyphen inside a word). */
const NO_TEST_JOINER = /\s*(?:[:;,—–]|\s-\s)\s*/u;
/** A declaration, then at most two more clauses (a reason or another declaration). */
const NO_TEST_MAX_CLAUSES = 3;

const isNoTestClause = (clause: string): boolean => NO_TEST_DECLARATION.test(clause) || NO_TEST_REASON.test(clause);

/** Whether a How to test is absent or, as a whole, says there is nothing to try. Pure and total. */
export const saysNothingToTry = (howToTest: string | null | undefined): boolean => {
  const text = howToTest?.trim() ?? '';
  if (text === '') return true;
  const clauses = text
    .replace(/\.$/u, '')
    .split(NO_TEST_JOINER)
    .map(clause => clause.trim());
  const [first, ...rest] = clauses;
  return (
    first !== undefined &&
    clauses.length <= NO_TEST_MAX_CLAUSES &&
    NO_TEST_DECLARATION.test(first) &&
    rest.every(isNoTestClause)
  );
};

/** The task as the try-it verdict reads it: what it is, what it waits on, what its steps and its shipped PRs say. */
export type TryItFacts = Pick<
  Task,
  | 'ask'
  | 'askedBy'
  | 'parent'
  | 'visibility'
  | 'visibilitySource'
  | 'blocked'
  | 'worldBlocks'
  | 'howToTest'
  | 'links'
  | 'kind'
> & {
  readonly blockedBy?: readonly TaskRef[] | undefined;
  /** Its live sub-cards still being built (a backlog, active or review lane); absent reads as none. */
  readonly building?: number | undefined;
};

/**
 * WHAT TO DO AT A TRY-IT GATE, in this order. The plan gate ("OK to build") is never touched: it asks.
 *
 * 1. **wait** — the task is blocked (an open dependency, or blocked by hand), or it is an UMBRELLA task whose sub-cards
 *    are still being built (a PR linked to the umbrella itself shipped, but the work it stands for has not): it is not
 *    ready to try, so nothing is asked and nothing closes. When that changes, the next look at the task decides again.
 * 2. **nothing** — it is a private task; or internal work (a chore: a refactor, a clean-up — nothing a person sees);
 *    or it has no How to test, or its How to test says there is nothing to try; or every merged PR it links changed
 *    only docs, design or tests, and there is at least one, each of a KNOWN kind. An unknown kind is treated as code.
 * 3. **ask** — anything else.
 *
 * Pure and total.
 */
export const tryItVerdict = (task: TryItFacts, gate: Pick<TaskGate, 'options'>): TryItVerdict => {
  if (gateStyle(gate) !== 'try-it') return { kind: 'ask' };
  const holding = task.blockedBy?.length ?? 0;
  if (holding > 0) {
    return { kind: 'wait', why: `it waits on ${String(holding)} other ${holding === 1 ? 'task' : 'tasks'}` };
  }
  if (task.blocked !== null && task.blocked !== undefined) {
    return { kind: 'wait', why: `it is blocked: ${task.blocked.reason}` };
  }
  const waiting = openNonCardBlocks(task)[0];
  if (waiting !== undefined) return { kind: 'wait', why: `it is blocked (${waiting.kind}): ${waiting.note}` };
  const building = task.building ?? 0;
  if (building > 0) {
    return {
      kind: 'wait',
      why: `it is an umbrella task: ${String(building)} of its sub-tasks ${building === 1 ? 'is' : 'are'} still being built`,
    };
  }
  if (taskVisibility(task) === 'private') return { kind: 'nothing', why: 'it is a private task' };
  if (task.kind === 'chore') return { kind: 'nothing', why: 'it is internal work, with nothing a person sees' };
  if ((task.howToTest?.trim() ?? '') === '') return { kind: 'nothing', why: 'it has no steps to try' };
  if (saysNothingToTry(task.howToTest)) return { kind: 'nothing', why: 'its steps say there is nothing to try' };
  const merged = livePrs(task).filter(pr => pr.state === 'merged');
  if (merged.length > 0 && merged.every(pr => pr.changes === 'docs-tests')) {
    return { kind: 'nothing', why: 'its PRs change only docs and tests' };
  }
  return { kind: 'ask' };
};

/** The reason the board records when the daemon closes a task with nothing to try. */
export const nothingToTryReason = (why: string): string => `${NOTHING_TO_TRY_PREFIX}${why}`;
