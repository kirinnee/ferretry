/**
 * A SESSION STARTED WITH A BRIEF GETS A TASK (`board-design.md` §3.1 items 1–2), made by the daemon with
 * the session, so nobody has to remember to.
 *
 * - **`fy start` and the app's New session**: the session owns its own task. Title from `--name`, brief and
 *   ask the prompt verbatim — the ask's source is the starting ferret (`session:<parent>`) or the owner —
 *   in the first backlog lane, and the session's focus.
 * - **`fy new`** (Pack): the task is the LEAD's delegation. Owner the lead, assignee the child, on the board
 *   the child inherits. Its parent comes from the lead's INTENT, never from the task it touched last: the
 *   task the brief names (`&F138`), else the lead's explicit focus card (`config.focusAnchor`), else none —
 *   a top-level task, said in the start's output. `--task <id>` names an EXISTING task instead: it is
 *   assigned to the child, and so is the lead's own open task with the same title, so a delegation never
 *   leaves a twin. The task's id is reserved BEFORE the start, because the child's brief names it.
 *
 * **Only where the board is on** (`board-switch.ts`: a project's is, unless the owner turned it off). On a board that is off a start makes
 * no task, and a `fy new` makes one only when the lead holds a task to put it under (the brief names one, or
 * the lead's focus) or hands one over (`--task`): a lead may always give its helpers tasks.
 *
 * The task is written after the session's record and before its agent launches, so the agent's first turn
 * already has its focus task, and a start refused earlier leaves no task behind. **A board failure never
 * fails a start**: the session starts, and what could not be done is said (`notes`) instead.
 */
import { deriveTaskTitle, NEW_WORK_TITLE, taskTitleFor } from './task-title.ts';
import {
  type BoardProjectId,
  type Task,
  type TaskCreateRequest,
  type TaskId,
  firstTaskRefIn,
  formatTaskRef,
  isTerminalStage,
  livePrs,
  MAX_TASK_BRIEF_LENGTH,
  type TaskMessage,
  type TaskRef,
  tinyAndClear,
  UNFILED_PROJECT_ID,
} from '../../../contract/index.ts';
import type { BoardSwitchReader } from '../projects/board-switch.ts';
import type { AlertAbout } from './alert-sends.ts';
import { effectiveAssignee } from './authority.ts';
import { FIRST_MESSAGE } from './held-ready.ts';
import type { MakeUp } from './missed-done.ts';
import { BoardError } from './errors.ts';
import { taskCategory } from './graph.ts';
import type { BoardDiagnostics, ProjectBoards, ProjectAdopter, FerretFocus } from './ports.ts';
import type { BoardService, TaskHolders, SignalDoneOutcome } from './service.ts';
import { clip } from './signal-done.ts';
import { doneButAtWork } from '../work/finish-line.ts';
import { standingKey, unreviewedDoneWords } from '../work/review-gate.ts';
import { type CourseRead, courseUnreadWords } from '../work/course.ts';
import type { StillTiny } from '../work/outgrown-service.ts';
import { type ReviewMarks, reviewStandingOf } from '../work/review-marks.ts';

/** The longest ask a task keeps; a longer brief is cut, and the brief field says so. */
export const MAX_ASK_LENGTH = MAX_TASK_BRIEF_LENGTH;

/** The source an ask carries when a `fy new` made the task for a ferret no lead was recorded for: the work of a ferret, never the owner's ask. */
const PACK_ASK_SOURCE = 'fy new';

/** The source an ask carries when a ferret's brief said it. */
export const ferretAskSource = (ferret: string): string => `session:${ferret}`;

/** The board's name as the owner reads it. */
interface BoardProjectNames {
  nameOf(projectId: BoardProjectId): Promise<string>;
}

export interface FerretTasksPorts {
  readonly board: Pick<
    BoardService,
    | 'reserve'
    | 'spawn'
    | 'signalDone'
    | 'snapshot'
    | 'snapshotOf'
    | 'heldInNew'
    | 'requireHandOver'
    | 'handOver'
    | 'assignForOwner'
    | 'mayAdoptUnder'
  >;
  /** A task nobody triaged takes the quick path when a ferret starts on it (`WorkService.quickStart`). */
  readonly work: {
    quickStart(id: TaskId, caller: { readonly kind: 'ferret'; readonly ferret: string }): Promise<Task | null>;
  };
  readonly projectBoards: ProjectBoards;
  /** The board a session about to start in a folder will work on, for a `fy new --cwd` (`FerretProjects`). */
  readonly starts: {
    projectForStart(start: { readonly cwd: string; readonly parent?: string }): Promise<BoardProjectId>;
  };
  /** Whether a board is on: a start on a board that is off makes no task of its own. */
  readonly switches: BoardSwitchReader;
  /** Registers the repository of a session on the Unfiled board, so its task goes on that project's board. */
  readonly adoption?: ProjectAdopter;
  readonly projects: BoardProjectNames;
  readonly focus: Pick<FerretFocus, 'anchorOf'>;
  readonly diagnostics: BoardDiagnostics;
  /** The shipped command name, so every command a note prints exists after a rename. */
  readonly bin: string;
  /** Says something to a ferret as the board (Conversation, when it is on); `key` makes a resend one message. Absent: it is only logged. */
  readonly tell?: (ferret: string, message: string, key: string, about?: AlertAbout) => Promise<void>;
  /** The one question to a tiny task that grew, for the ferret that is about to say done; `say` it once that is noted. Absent: nobody asks. */
  readonly outgrown?: {
    atDone(ferret: string): Promise<StillTiny | undefined>;
    /** `wakes: false`: it starts nobody. */
    say(question: StillTiny, wakes?: boolean): Promise<void>;
  };
  /** Whether the ferret only answered a question of the owner's (`held-ready.ts`). Absent: nobody looks. */
  readonly plainAnswer?: (ferret: string) => Promise<boolean>;
  /** Which tasks a round passed: a done at work with no pass is told the one next step (absent: nothing is asked). */
  readonly reviews?: Pick<ReviewMarks, 'standing' | 'unseen'>;
  /** Why the owner's start may not take the task: a live ferret (not `own`, the one it started) has it, or it waits for his yes. Absent: nobody looks. */
  readonly takenBefore?: (task: TaskId, own?: string) => Promise<string | undefined>;
  /** Whoever takes part in a task beside its own ferret: a done says what still holds it at work. Absent: nobody. */
  readonly course?: Pick<CourseRead, 'hold'>;
  /** Asks the owner about a task no review can run for, BEFORE the gate is read; `words` when the gate's own sentence would not be true, `ended` when there is nothing left to say: the task ended on an earlier yes to the same work. */
  readonly unreviewed?: (
    task: TaskId,
  ) => Promise<{ readonly words?: string; readonly key?: string; readonly ended?: true }>;
}

/** Where a delegated task's parent came from: the brief that names it, or the lead's explicit focus task. */
export type ParentFrom = 'brief' | 'focus';

/** A `fy new`'s task, decided before the child exists so its brief can name it. */
export interface Delegation {
  readonly lead: string;
  /** The helper's brief as the lead wrote it, without the footer the daemon adds. */
  readonly brief: string;
  /** The child's task id: reserved for a new task, the lead's own for an existing one. */
  readonly id: TaskId;
  /** The task already exists (`--task`, or the lead's open task with this title): it is assigned, not made. */
  readonly existing: boolean;
  /** The task the child's task sits under; `null` for a top-level task. */
  readonly parent: TaskRef | null;
  /** Why it sits there; absent for a top-level task and for an existing task, which keeps the parent it had. */
  readonly parentFrom?: ParentFrom;
  /** The board's name as the owner reads it; `undefined` when the child may run on another board. */
  readonly project?: string;
  /** The OWNER started the ferret on this existing task (`ownerDelegation`): no lead hands it down, the owner assigns it. */
  readonly byOwner?: true;
  /** Who held the existing task when the start judged it: the assignment writes only if it still finds them (`TaskHolders`). */
  readonly held?: TaskHolders;
}

/** Who holds a task now, as a start must still find them when it assigns it. */
const holdersOf = (task: Pick<Task, 'owner' | 'assignee'>): TaskHolders => ({
  owner: task.owner,
  assignee: task.assignee,
});

/** What delegating a task came to: the delegation, or why the start must not go on. */
export interface DelegationOutcome {
  readonly delegation?: Delegation;
  /** Set when `--task` named a task the lead may not hand over: the start is refused with this. */
  readonly refusal?: string;
  readonly notes: readonly string[];
}

/** What a `fy new` hands the board to decide its task from. */
export interface DelegationRequest {
  readonly brief: string;
  /** The name the child session is given, which titles a new task. */
  readonly name?: string | undefined;
  /** An existing task the child works on (`--task`). */
  readonly card?: TaskId | undefined;
}

/** A task's title as compared for twins: case, spacing and punctuation do not tell two titles apart. */
const normalisedTitle = (title: string): string =>
  title
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** What a start is about to launch. */
export interface StartedFerret {
  readonly ferret: string;
  readonly name?: string | undefined;
  /** The title the ferret itself was started with (`--name`): the owner's or the lead's own words for the work. */
  readonly title?: string | undefined;
  /** The brief as given; a `fy new`'s is its delegation's. */
  readonly brief: string;
  /** The starting ferret (`config.parent`); absent when the owner started it. */
  readonly parent?: string | undefined;
  /** Set for a `fy new`: the task the lead's delegation reserved. */
  readonly delegation?: Delegation | undefined;
  /** The start came through `fy new`: with no lead recorded, its task is still a ferret's errand, never the owner's ask. */
  readonly viaPack?: true | undefined;
}

/** The task a start made, or why it made none. */
export interface OpenedTask {
  readonly card?: Task;
  /** The board's name as the owner reads it. */
  readonly project?: string;
  readonly notes: readonly string[];
  /** Said to the new ferret: its task is the owner's own ask and stays in Triage until it is triaged (the sentence names the command). */
  readonly triage?: string;
}

/** A task's title: the session's name, else the brief's own, never its raw first words. */
export const taskTitle = (name: string | undefined, brief: string): string =>
  (name === undefined ? null : deriveTaskTitle(name)) ?? taskTitleFor(brief, 'Task');

/**
 * The title a task is BORN with when a session starts with no task of its own named: the title the ferret was started with (`--name`),
 * else what the brief says, else "New work". A ferret's name (what the start event carries as `name`) is its callsign, never a title: the
 * owner reads a title as the work, and a callsign told him nothing about it ("Approve the spec: Maelee"). The lead names the task properly later.
 */
export const bornTitle = (brief: string, title?: string): string =>
  (title === undefined ? null : deriveTaskTitle(title)) ?? deriveTaskTitle(brief) ?? NEW_WORK_TITLE;

/** A brief as a task's ask: verbatim, cut only at the field's limit. */
export const askOf = (text: string, source: string): TaskMessage => ({ text: clip(text, MAX_ASK_LENGTH), source });

/**
 * The delegation of a start the owner made on an existing task ("Start a ferret on it"): it is assigned to the new
 * ferret as the owner's act, and the task keeps its owner and its parent.
 */
export const ownerDelegation = (task: Pick<Task, 'id' | 'owner' | 'assignee' | 'parent'>): Delegation => ({
  lead: task.owner,
  brief: '',
  id: task.id,
  existing: true,
  parent: task.parent,
  byOwner: true,
  held: holdersOf(task),
});

/** The line a helper's brief gains (`subFerretFooter`): its task and where it is. */
export const taskFooterLine = (
  id: TaskId,
  project: string | undefined,
  bin: string,
  parent: TaskRef | null = null,
): string =>
  `Your task is ${formatTaskRef({ id })} on the ${project === undefined ? "project's" : project} board${parent === null ? '' : `, under ${formatTaskRef(parent)}`}; the daemon moves it for you (\`${bin} task note\` adds progress).`;

/** A task request the daemon fills for a start. */
const startRequest = (fields: {
  readonly title: string;
  readonly brief: string;
  readonly ask: TaskMessage;
  readonly parent: TaskRef | null;
  readonly assignee: string | null;
}): TaskCreateRequest => ({
  kind: 'feature',
  title: fields.title,
  summary: '',
  ask: fields.ask,
  premise: '',
  context: '',
  terms: [],
  brief: clip(fields.brief, MAX_TASK_BRIEF_LENGTH),
  howToTest: '',
  parent: fields.parent,
  assignee: fields.assignee,
  dependsOn: [],
  files: [],
  docs: [],
});

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class FerretTasks {
  constructor(private readonly ports: FerretTasksPorts) {}

  /**
   * A `fy new`'s task, before the child starts, and the child's id reserved (or the existing task named).
   * Its parent comes from intent: the task the brief names, else the lead's explicit focus task, else none.
   * `inLeadFolder` says the child runs where the lead does, so it inherits the lead's board and the footer can
   * name it; otherwise `cwd` is the folder it runs in. No delegation when the board can do nothing (the child then
   * starts with no task, and `notes` is what to say) or when `--task` named a task that cannot be handed over
   * (`refusal`). Whether a board is on is asked of the board the CHILD will work on: a task is made there only when
   * it is on, or under a parent the lead holds on that same board (docs/board.md § A project's board is on unless you turn it off).
   */
  async delegate(
    lead: string,
    request: DelegationRequest,
    inLeadFolder: boolean,
    cwd?: string,
  ): Promise<DelegationOutcome> {
    try {
      if (request.card !== undefined) return await this.existingCard(lead, request.card);
      const title = taskTitle(request.name, request.brief);
      const projectId = inLeadFolder ? await this.ports.projectBoards.projectOf(lead) : undefined;
      const project = projectId === undefined ? undefined : await this.ports.projects.nameOf(projectId);
      const twin = projectId === undefined ? undefined : await this.twinOf(lead, projectId, title);
      if (twin !== undefined) {
        return {
          delegation: {
            lead,
            brief: request.brief,
            id: twin.id,
            existing: true,
            parent: twin.parent,
            held: holdersOf(twin),
            ...(project === undefined ? {} : { project }),
          },
          notes: [
            `You already had ${formatTaskRef(twin)} ("${twin.title}") for this work, so it was assigned to the helper instead of making a second task.`,
          ],
        };
      }
      const { parent, from } = await this.parentFor(lead, request.brief);
      const childBoard =
        projectId ??
        (cwd === undefined
          ? await this.ports.projectBoards.projectOf(lead)
          : await this.ports.starts.projectForStart({ cwd, parent: lead }));
      if (!(await this.licensed(childBoard, parent))) {
        const name = project ?? (await this.ports.projects.nameOf(childBoard));
        return {
          notes: [
            `No task was made for the helper: the ${name} board is off and you hold no task for this work. \`${this.ports.bin} new --task <id>\` hands it one.`,
          ],
        };
      }
      const id = await this.ports.board.reserve('feature');
      const notes =
        parent === null
          ? [
              `The helper's task has no parent, so it is at the top level of the board: \`${this.ports.bin} task reparent ${id} --parent <id>\` moves it, and \`${this.ports.bin} task focus <id>\` (or \`--task <id>\`) says where your helpers' tasks go next time.`,
            ]
          : [];
      return {
        delegation: {
          lead,
          brief: request.brief,
          id,
          existing: false,
          parent,
          ...(from === undefined ? {} : { parentFrom: from }),
          ...(project === undefined ? {} : { project }),
        },
        notes,
      };
    } catch (error) {
      const note = `No task was made for the helper: ${said(error)}`;
      this.ports.diagnostics.warn(note);
      return { notes: [note] };
    }
  }

  /**
   * `fy start --task <id>`, before the session exists: the existing task the new session takes over, judged with the
   * same authority as `fy new --task`. A ferret's start (`lead`) hands over only a task it may hand down; the owner's
   * (no lead) needs the task to exist, and takes it from no live ferret and past no yes he owes (`takenBefore`; `own` is the ferret it
   * started, once there is one). Either way the task must still be open work: a dropped or closed task is refused
   * here, before anything is written, and so is a start that is not an ordinary ferret (a miner, a guide builder or a
   * warden takes no task). `refusal` says why a task cannot be had; the start must not go on. The judgement is early,
   * not final: {@link takeOver} re-judges inside the write that assigns the task.
   */
  async startOn(lead: string | undefined, id: TaskId, ordinary = true, own?: string): Promise<DelegationOutcome> {
    if (!ordinary) {
      return {
        refusal: `--task is for an ordinary ferret: a worker the daemon starts for itself takes no task`,
        notes: [],
      };
    }
    try {
      const outcome = lead === undefined ? await this.ownerStart(id, own) : await this.existingCard(lead, id);
      if (outcome.delegation === undefined) return outcome;
      const unavailable = await this.unavailable(id);
      return unavailable === undefined ? outcome : { refusal: unavailable, notes: [] };
    } catch (error) {
      return { refusal: `the board could not be read: ${said(error)}`, notes: [] };
    }
  }

  /**
   * `fy start --task`, once the session's record exists and before its agent launches: the task is assigned to it, or
   * the start is refused and `stop` takes the record down, so a session never runs on a task it was not given. The
   * assignment is one write that re-judges the task (dropped, closed, still the lead's to hand down), so a drop or a
   * reassignment between {@link startOn} and here loses the race cleanly: nothing is assigned and nothing launches.
   */
  async takeOver(
    delegation: Delegation,
    ferret: string,
    stop: (reason: string) => Promise<void>,
  ): Promise<{ readonly opened?: OpenedTask; readonly refusal?: string }> {
    try {
      return { opened: await this.handOver(delegation, ferret) };
    } catch (error) {
      const refusal = `${formatTaskRef({ id: delegation.id })} could not be handed to the new session: ${said(error)}`;
      await stop(refusal).catch((stopped: unknown) => {
        this.ports.diagnostics.warn(`could not stop ${ferret} after a refused task: ${said(stopped)}`);
      });
      return { refusal };
    }
  }

  private async ownerStart(id: TaskId, own?: string): Promise<DelegationOutcome> {
    const { cards: tasks } = await this.ports.board.snapshotOf([id]);
    const task = tasks.find(each => each.id === id);
    if (task === undefined) return { refusal: `there is no task ${formatTaskRef({ id })} on this machine`, notes: [] };
    const taken = await this.ports.takenBefore?.(id, own);
    if (taken !== undefined) return { refusal: taken, notes: [] };
    try {
      await this.ports.board.requireHandOver(id); // the one dependency admission, as a ferret's start takes
    } catch (error) {
      if (error instanceof BoardError) return { refusal: error.message, notes: [] };
      throw error;
    }
    return { delegation: ownerDelegation(task), notes: [] };
  }

  /** Why a task cannot take a new session: it is dropped or closed. `undefined` when it is open work. */
  private async unavailable(id: TaskId): Promise<string | undefined> {
    const { cards: tasks } = await this.ports.board.snapshotOf([id]);
    const task = tasks.find(each => each.id === id);
    if (task === undefined) return `there is no task ${formatTaskRef({ id })} on this machine`;
    if (task.dropped !== null) return `${formatTaskRef(task)} is dropped: a finished task is not started again`;
    if (taskCategory(task) === 'closed') return `${formatTaskRef(task)} is done: a finished task is not started again`;
    return undefined;
  }

  /** `--task`: the lead's existing task, handed over; refused (not failed) when it cannot be. */
  private async existingCard(lead: string, id: TaskId): Promise<DelegationOutcome> {
    let task: Task;
    try {
      task = await this.ports.board.requireHandOver(id, lead);
    } catch (error) {
      if (error instanceof BoardError) return { refusal: error.message, notes: [] };
      throw error;
    }
    const project = await this.ports.projects.nameOf(task.projectId);
    return {
      delegation: { lead, brief: '', id, existing: true, parent: task.parent, project, held: holdersOf(task) },
      notes: [],
    };
  }

  /**
   * The parent a NEW task goes under, from the lead's intent in priority order: the first task the brief
   * names, then the lead's explicit focus task. Neither is the task the lead merely touched last. Either counts
   * only when the lead may put a child under it and it is still work (`BoardService.mayAdoptUnder`): a brief that
   * merely mentions somebody else's task, or a closed one, gives no parent, so the board's switch decides.
   */
  private async parentFor(
    lead: string,
    brief: string,
  ): Promise<{ readonly parent: TaskRef | null; readonly from?: ParentFrom }> {
    const named = firstTaskRefIn(brief);
    const usable = async (ref: TaskRef | null | undefined): Promise<TaskRef | null> => {
      if (ref === null || ref === undefined) return null;
      return (await this.ports.board.mayAdoptUnder(lead, ref.id)) ? { id: ref.id } : null;
    };
    const fromBrief = await usable(named);
    if (fromBrief !== null) return { parent: fromBrief, from: 'brief' };
    const anchored = await usable(await this.ports.focus.anchorOf(lead));
    return anchored === null ? { parent: null } : { parent: anchored, from: 'focus' };
  }

  /**
   * The lead's own open task for this very work — same board, same title once case and punctuation are set
   * aside, still the lead's to give (nobody else is on it) — so a delegation reuses it rather than twinning it.
   */
  private async twinOf(lead: string, projectId: BoardProjectId, title: string): Promise<Task | undefined> {
    const { cards: tasks } = await this.ports.board.snapshot('open');
    const wanted = normalisedTitle(title);
    return tasks.find(task => {
      if (task.owner !== lead || task.projectId !== projectId || task.dropped !== null) return false;
      if (effectiveAssignee(task) !== lead || normalisedTitle(task.title) !== wanted) return false;
      const category = taskCategory(task);
      return category === 'backlog' || category === 'active';
    });
  }

  /**
   * The task of a session being started, after its record and before its launch. Never rejects: a board
   * failure is a note, and the start goes on.
   */
  async open(start: StartedFerret): Promise<OpenedTask> {
    try {
      const delegation = start.delegation;
      const owner = delegation?.lead ?? start.ferret;
      const from = delegation?.lead ?? start.parent;
      const brief = delegation?.brief ?? start.brief;
      if (delegation?.existing === true) return await this.handOver(delegation, start.ferret);
      // A start with no delegation makes its own task only where the board is on and takes tasks (an archived project's does not).
      if (
        delegation === undefined &&
        !(await this.ports.switches.takesStarts(await this.ports.projectBoards.projectOf(start.ferret)))
      )
        return { notes: [] };
      if (delegation === undefined && start.parent !== undefined) return await this.openPart(start, start.parent);
      const placed = await this.place(start.ferret);
      // The board the child landed on is the one asked: a guess at start time that came out otherwise makes no task.
      if (delegation !== undefined && !(await this.licensed(placed.projectId, delegation.parent))) {
        return {
          notes: [
            `No task was made for the helper: the ${placed.project} board is off and you hold no task on it for this work.`,
          ],
        };
      }
      const id = delegation?.id ?? (await this.ports.board.reserve('feature'));
      const task = await this.ports.board.spawn(
        id,
        startRequest({
          title: bornTitle(brief, start.title),
          brief,
          ask: askOf(
            brief,
            from !== undefined ? ferretAskSource(from) : start.viaPack === true ? PACK_ASK_SOURCE : FIRST_MESSAGE,
          ),
          parent: delegation?.parent ?? null,
          assignee: delegation === undefined ? null : start.ferret,
        }),
        { owner, by: owner, focus: start.ferret, projectId: placed.projectId },
      );
      if (delegation?.project !== undefined && delegation.project !== placed.project) {
        placed.notes.push(
          `The brief said ${formatTaskRef(task)} is on the ${delegation.project} board; it is on the ${placed.project} board, where the helper runs.`,
        );
      }
      for (const note of placed.notes) this.ports.diagnostics.warn(`${formatTaskRef(task)}: ${note}`);
      const card = await this.workStarted(task, start.ferret);
      const held = await this.heldSaid(card);
      const triage =
        held === undefined || card.ask.source !== FIRST_MESSAGE
          ? held
          : `A thank you, or a question that reading answers? Just answer here, there is nothing to triage. A question you must measure or try out is a Discovery. Discovery or work? Triage it first: ${held}`;
      return {
        card,
        project: placed.project,
        notes: [...placed.notes, ...(triage === undefined ? [] : [triage])],
        ...(triage === undefined ? {} : { triage }),
      };
    } catch (error) {
      const note = `No task was made for ${start.ferret}: ${said(error)}`;
      this.ports.diagnostics.warn(note);
      return { notes: [note] };
    }
  }

  /**
   * A helper a ferret started: its task is a PART of the triaged task its lead works on (the task the brief names, else the one in focus), private,
   * the lead's, and at work with this start. Without such a task the helper has none, and nobody is told: its work is on its lead's task.
   */
  private async openPart(start: StartedFerret, lead: string): Promise<OpenedTask> {
    const { parent } = await this.parentFor(lead, start.brief);
    const over =
      parent === null
        ? undefined
        : (await this.ports.board.snapshotOf([parent.id])).cards.find(task => task.id === parent.id);
    if (
      over === undefined ||
      over.work.triage === undefined ||
      over.dropped !== null ||
      over.work.stage === 'failed' ||
      isTerminalStage(over.work.stage)
    )
      return { notes: [] };
    if (!(await this.ports.switches.takesStarts(over.projectId))) return { notes: [] };
    const task = await this.ports.board.spawn(
      await this.ports.board.reserve('feature'),
      startRequest({
        title: bornTitle(start.brief, start.title),
        brief: start.brief,
        ask: askOf(start.brief, ferretAskSource(lead)),
        parent: { id: over.id },
        assignee: start.ferret,
      }),
      { owner: lead, by: lead, focus: start.ferret, projectId: over.projectId },
    );
    const card = await this.workStarted(task, start.ferret);
    const triage = await this.heldSaid(card);
    return {
      card,
      project: await this.ports.projects.nameOf(over.projectId),
      notes: triage === undefined ? [] : [triage],
      ...(triage === undefined ? {} : { triage }),
    };
  }

  /**
   * A start IS the work starting: a task nobody triaged takes the quick path (the smallest true triage record, then work, with
   * no spec step). A task someone triaged is left as it is. Best effort: the start goes on whatever this says.
   */
  private async workStarted(task: Task, ferret: string): Promise<Task> {
    try {
      return (await this.ports.work.quickStart(task.id, { kind: 'ferret', ferret })) ?? task;
    } catch (error) {
      this.ports.diagnostics.warn(`could not start ${formatTaskRef(task)} on its quick path: ${said(error)}`);
      return task;
    }
  }

  /**
   * Why a `fy new` by `lead` must wait: the task the lead is anchored on is itself still in Triage under the owner's own ask that nobody
   * triaged. The sentence names the triage command and the way for other work. `undefined` when it may go on (no anchor, an anchor at
   * work or past it, a triaged ask, an agent's task).
   */
  async newUnderRefusal(lead: string): Promise<string | undefined> {
    const anchor = await this.ports.focus.anchorOf(lead);
    const held = anchor === null ? undefined : await this.ports.board.heldInNew(anchor.id);
    // Only the owner's untriaged ask holds a start: under a task of its own the helper starts, with no task (`openPart`).
    return held?.kind !== 'triage' || held.his !== true
      ? undefined
      : `${held.sentence} Work that is not part of it goes under another task of yours: \`${this.ports.bin} new --task <other task>\`, or \`${this.ports.bin} task focus <other task>\` first and then \`${this.ports.bin} new\`.`;
  }

  /** What a start says of a task that stays in Triage (the one answer {@link BoardService.heldInNew} gives), else `undefined`. */
  private async heldSaid(card: Task): Promise<string | undefined> {
    return (await this.ports.board.heldInNew(card.id).catch(() => undefined))?.sentence;
  }

  /**
   * What the reader does after the triage, worded for WHO reads it: the ferret that said done itself says it again; a lead reading
   * about its helper finishes the task by stage (a `signal done` from a lead ends the lead and finishes the task it has in focus).
   */
  private doneAgain(kind: 'triage' | 'waits' | 'spec', task: Task, saidItself: boolean): string {
    if (kind !== 'triage') return '';
    const bin = this.ports.bin;
    const ref = formatTaskRef(task);
    return saidItself
      ? ` Then say done again (\`${bin} signal done\`): until it is triaged the done is not kept.`
      : ` Then finish ${ref} yourself, with \`${bin} task stage\`: ${this.finishWords(task, bin)}. Do not run \`${bin} signal done\`: it ends you and finishes the task you have in focus.`;
  }

  /** The stage commands that finish `task` once it is triaged: a PR still open must merge first (a stage move does not look at PRs). */
  private finishWords(task: Task, bin: string): string {
    if (livePrs(task).some(pr => pr.state !== 'merged' && pr.state !== 'closed'))
      return `its PR is still open: wait for the merge (a green merge moves it to built), then \`${bin} task stage ${task.id} done\``;
    if (task.work.kind !== 'make') return `\`${bin} task stage ${task.id} done\``;
    // A helper's task under the owner's ask takes the quick path once that ask is triaged: built, then done. The owner's own ask is judged by its triage.
    return task.parent !== null
      ? `\`${bin} task stage ${task.id} built\`, and then \`${bin} task stage ${task.id} done\``
      : `if you triaged it tiny: \`${bin} task stage ${task.id} built\`, and then \`${bin} task stage ${task.id} done\`; otherwise its plan, a yes, and then build it, run its checks and finish it the same way`;
  }

  /**
   * A done on a task that is still in Triage moves nothing: say so to the ferret that signalled it or, for a
   * helper's task, to its owner, so it is never silent. Never rejects.
   */
  private async stillNew(ferret: string, task: Task, wakes: boolean): Promise<void> {
    try {
      const held = await this.ports.board.heldInNew(task.id);
      if (held === undefined || this.ports.tell === undefined) return;
      const to = task.owner === ferret ? ferret : task.owner;
      await this.ports.tell(
        to,
        `${formatTaskRef(task)} ${task.work.stage === 'spec' ? 'has no plan yet' : 'is still in Triage'}, so ${ferret}'s done moves nothing${held.kind === 'spec' ? '' : ' yet'}. ${held.sentence}${this.doneAgain(held.kind, task, to === ferret)}`,
        `still-new-${task.id}-${held.kind}`,
        // The ferret that said done has ended its launch by that very done: this notice is what wakes it to triage the task, so it
        // starts an ended ferret again (never one the owner or the Warden stopped: then it is a note on the task).
        { task: task.id, start: wakes },
      );
    } catch (error) {
      this.ports.diagnostics.warn(`could not say that ${formatTaskRef(task)} is still in Triage: ${said(error)}`);
    }
  }

  /** Whether a lead's new task may go on `projectId`: its board is on, or the parent (already judged) is on it. */
  private async licensed(projectId: BoardProjectId, parent: TaskRef | null): Promise<boolean> {
    if (await this.ports.switches.isOn(projectId)) return true;
    if (parent === null) return false;
    const { cards: tasks } = await this.ports.board.snapshotOf([parent.id]);
    return tasks.find(task => task.id === parent.id)?.projectId === projectId;
  }

  /** The existing task, assigned to the session just started (by the lead, or by the owner); it keeps its owner and its parent. */
  private async handOver(delegation: Delegation, ferret: string): Promise<OpenedTask> {
    const held = delegation.held;
    if (held === undefined)
      throw new Error(`${formatTaskRef({ id: delegation.id })} was not judged before it was handed over`);
    const task =
      delegation.byOwner === true
        ? await this.ports.board.assignForOwner(delegation.id, ferret, held)
        : await this.ports.board.handOver(delegation.id, delegation.lead, ferret, held);
    // The task is assigned: nothing after this may undo the start, so the board's name is best effort.
    const project = await this.ports.projects.nameOf(task.projectId).catch((error: unknown) => {
      this.ports.diagnostics.warn(`could not name the board of ${formatTaskRef(task)}: ${said(error)}`);
      return undefined;
    });
    const card = await this.workStarted(task, ferret);
    const triage = await this.heldSaid(card);
    return {
      card,
      ...(project === undefined ? {} : { project }),
      notes: triage === undefined ? [] : [triage],
      ...(triage === undefined ? {} : { triage }),
    };
  }

  /**
   * `fy signal done` on the board: the note ({@link BoardService.signalDone}). Nothing is
   * typed into the lead's chat: the done message reaches it through `fy wait`, in the ferret's own words,
   * and the board shows the note. Never rejects: the signal is already recorded. A board that could not be reached is said (`unavailable`),
   * for the caller tries again. `madeUp`: a done the board missed (`missed-done.ts`), whose caller has asked the first question already.
   */
  async signalled(
    ferret: string,
    message: string | undefined,
    madeUp?: MakeUp,
  ): Promise<SignalDoneOutcome | null | { readonly unavailable: string }> {
    const wakes = madeUp?.wakes ?? true;
    // A question was answered, and the ferret says that it is through: nothing was worked on, so there is nothing to triage.
    if (madeUp === undefined && (await this.ports.plainAnswer?.(ferret)) === true) return null;
    const question = await this.ports.outgrown?.atDone(ferret);
    let outcome: SignalDoneOutcome | null;
    try {
      outcome = await this.ports.board.signalDone(ferret, message, question !== undefined, madeUp?.still);
    } catch (error) {
      // A new try would count as "done said again", which the question lets through: it is asked, and that is all.
      if (question === undefined && !(error instanceof BoardError)) return { unavailable: said(error) };
      this.ports.diagnostics.warn(`could not record ${ferret}'s done on its task: ${said(error)}`);
      // Its line stands in the story already, so nobody asks a second time.
      if (question !== undefined) await this.ports.outgrown?.say(question, wakes);
      return null;
    }
    if (question !== undefined) await this.ports.outgrown?.say(question, wakes);
    else if (outcome !== null) {
      await this.stillUnanswered(ferret, outcome.task, wakes);
      await this.stillNew(ferret, outcome.task, wakes);
      await this.stillUnreviewed(ferret, outcome.task, wakes);
    }
    return outcome;
  }

  /** A done with no words on a Discovery does not end it, for nobody would know what was found: its ferret is told once. Never rejects. */
  private async stillUnanswered(ferret: string, task: Task, wakes: boolean): Promise<void> {
    if (task.work.kind !== 'find-out' || task.work.stage !== 'work' || task.work.triage?.quick !== true) return;
    if (task.work.answer !== undefined || this.ports.tell === undefined || (task.assignee ?? task.owner) !== ferret)
      return;
    await this.ports
      .tell(
        ferret,
        `${formatTaskRef(task)} is a Discovery and still open: it ends with what you found. ${this.ports.bin} task answer ${task.id} --text "<the answer>"`,
        `unanswered-done-${task.id}`,
        { task: task.id, start: wakes },
      )
      .catch((error: unknown) =>
        this.ports.diagnostics.warn(`could not say that ${formatTaskRef(task)} has no answer: ${said(error)}`),
      );
  }

  /**
   * A done on a make task at work that no round passed moves nothing: say so to the ferret that signalled it or, for a helper's task,
   * to its owner, with the one next step (the rounds, or the command that finishes it where none run), so it is never silent. What somebody still holds comes first: a held task is not the ferret's to finish. Never rejects.
   */
  private async stillUnreviewed(ferret: string, task: Task, wakes: boolean): Promise<void> {
    try {
      if (this.ports.reviews === undefined || this.ports.tell === undefined) return;
      if (await this.stillHeld(ferret, task, wakes)) return;
      const asked = await this.ports.unreviewed?.(task.id);
      if (asked?.ended === true) return;
      const standing = await reviewStandingOf(task, this.ports.reviews);
      const words = unreviewedDoneWords(task, standing) ?? doneButAtWork(task, standing);
      if (words === null) return;
      const to = task.owner === ferret ? ferret : task.owner;
      await this.ports.tell(
        to,
        `${ferret}'s done leaves ${formatTaskRef(task)} at work: ${asked?.words ?? words}`,
        `unreviewed-done-${task.id}-v${String(task.work.spec?.version ?? 0)}-${asked?.key ?? standingKey(standing)}`,
        // As `stillInNew`: the done itself ended it, so the next step starts it again. Where the owner is asked instead, it waits for him.
        // A tiny, clear task is no case for the owner (nothing is asked): its ferret ended with its done, so the next step starts it.
        {
          task: task.id,
          start:
            wakes &&
            (asked?.key === undefined || (tinyAndClear(task.work.triage) && standingKey(standing) !== 'none-unseen')),
        },
      );
    } catch (error) {
      this.ports.diagnostics.warn(`could not say that ${formatTaskRef(task)} was not reviewed: ${said(error)}`);
    }
  }

  /** The same for what a source of `board.course` holds back: its own words, once per hold. A task that is not at work is held by nothing. */
  private async stillHeld(ferret: string, task: Task, wakes: boolean): Promise<boolean> {
    if (task.work.stage !== 'work' || this.ports.course === undefined || this.ports.tell === undefined) return false;
    const hold = await this.ports.course
      .hold(task)
      .catch(() => ({ why: courseUnreadWords(task.id), asksOwner: undefined, key: undefined }));
    if (hold === undefined) return false;
    await this.ports.tell(
      task.owner === ferret ? ferret : task.owner,
      `${ferret}'s done leaves ${formatTaskRef(task)} at work: ${hold.why}`,
      `held-done-${task.id}-${new Bun.CryptoHasher('sha256')
        .update(`${hold.key ?? ''}\n${hold.why}`)
        .digest('hex')
        .slice(0, 16)}`,
      { task: task.id, start: wakes && hold.asksOwner !== true },
    );
    return true;
  }

  /** The repository's board for a session on the Unfiled board; `null` when it stays where it is. */
  private async adopt(ferret: string): Promise<{ readonly projectId: BoardProjectId } | null> {
    const adoption = this.ports.adoption;
    if (adoption === undefined) return null;
    if ((await this.ports.projectBoards.projectOf(ferret)) !== UNFILED_PROJECT_ID) return null;
    return await adoption.adopt(ferret).catch((error: unknown) => {
      this.ports.diagnostics.warn(`could not register the repository of ${ferret}: ${said(error)}`);
      return null;
    });
  }

  /** The board a session's task goes on: its project's, the one its repository was just registered as, else the Unfiled board. */
  private async place(
    ferret: string,
  ): Promise<{ readonly projectId: BoardProjectId; readonly project: string; notes: string[] }> {
    const adopted = await this.adopt(ferret);
    if (adopted !== null) {
      const project = await this.ports.projects.nameOf(adopted.projectId);
      return {
        projectId: adopted.projectId,
        project,
        notes: [`${project} was registered as a project, so the task is on its board.`],
      };
    }
    const projectId = await this.ports.projectBoards.projectOf(ferret);
    return { projectId, project: await this.ports.projects.nameOf(projectId), notes: [] };
  }
}
