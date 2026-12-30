/**
 * THE SPEC SERVICE (Work wiring E3'): the three writes that give a task its spec and its yes — `write` (a new spec version),
 * `approve` (the yes) and `supersede` (a change of mind) — over the board's own ports and nothing else.
 *
 * It owns no rule. `contract/work` decides who approves (`whoApproves`, from an input DERIVED from the spec text by
 * `approvalInputOf`, never from the caller), which sections are missing (`validateSpec`) and what a supersede must do
 * (`supersede`); `stage-rules.ts` decides the move a yes is followed by. This file reads the stored task, asks the caller's
 * authority, and hands the decision to the board's one task write, as `WorkService` does.
 *
 * - **Whose idea** (`ideaOf`): the owner's own top-level task is an `owner` idea; a ferret's task whose spec names a suggestion
 *   the owner pinned on its topic is a `mix`; every other task is the agent's. The topic's word (`autonomy`, default `ask`) says
 *   whether an agent's spec comes to him (`ask`) or runs on (`own`).
 * - **The owner's yes is the owner's act**: on his agenda (the ask this raises, answered once) or `fy task approve` as himself.
 *   A lead approves only what the model gives the lead; a helper never approves.
 * - **A spec needing no yes** is approved inside the same write and the task moves on at once; a note says which rule let it. That
 *   holds for a change of mind too: a replacement that needs no yes is approved inside its own write, never left waiting.
 * - **The owner's yes is an AGENDA on the topic**, raised once per version (and the topic's own word once per topic), with a
 *   `decision` block on the card for as long as it is awaited. His answer is applied from the COMMITTED answer, one task write per
 *   answer id (`approve`, `change`, `park`): a replay finds what the first write answered, before it looks at the task again.
 * - **Every version is kept**: the store writes each version as an immutable snapshot with the task. A change of mind moves what the
 *   old version had built or proven into history (`milestones.earlier`), so the new spec stands on none of it.
 */
import {
  type ApprovalReason,
  type Autonomy,
  type AskRef,
  type BoardProjectId,
  type PrLink,
  type Task,
  type TaskId,
  type TreeNode,
  type TaskRef,
  type WorkApproveRequest,
  type WorkBlock,
  type WorkSpecRequest,
  type WorkSpecResponse,
  type WorkSpecState,
  type OpenWorkWire,
  type WorkSupersedeRequest,
  MAX_EARLIER_MILESTONES,
  MAX_WORK_SPEC_BYTES,
  WorkSpecResponseSchema,
  approvalInputOf,
  boundMoved,
  formatTaskRef,
  ADDED_SECTION_SENTENCE,
  hasOwnRows,
  livePrs,
  specBytes,
  specPhaseFacts,
  supersede as planSupersede,
  tinyAndClear,
  triageDepth,
  ciChecksOf,
  LONG_SPACE_RUN,
  LONG_SPACE_RUN_SENTENCE,
  NO_LOOP_REASON,
  readyForRounds,
  shapeMakeSpec,
  validateSpec,
  whoApproves,
  withAdded,
  workLaneOfTask,
  withoutTemplateRemarks,
  workSpecOf,
} from '../../../contract/index.ts';
import type { PlacePlanLine } from '@ferretry/core-asks/contract';
import { type BoardCaller, leadsTask } from '../board/authority.ts';
import { BoardError, BoardUnavailableError } from '../board/errors.ts';
import { BoardIndex } from '../board/graph.ts';
import { helperRefusal, isHelper, NO_HELPERS } from '../board/helper-limits.ts';
import type { BoardWrite, WriteStamp } from '../board/ports.ts';
import { requireStanding, withEvent } from '../board/task-actions.ts';
import { openWorking, writeStamp } from '../board/working-index.ts';
import { cycleCheck } from './blocks-service.ts';
import { type FitsChecked, FitsGate, fitsAsked } from './fits-gate.ts';
import { type FitsLine, fitsTasks, readFits } from '../../../contract/work/fits.ts';
import { fitsPlanLines, yesAlsoLines } from '../../../contract/work/fits-yes.ts';
import { type FitsApplied, FitsApply, type FitsHost } from './fits-apply.ts';
import { isBeingBuilt, isFinished } from './fits-judge.ts';
import {
  decidedOnTheWay,
  type HisPress,
  missingFrom,
  pressNote,
  pressReason,
  smallAndSafe,
  takesHisPress,
} from './his-press.ts';
import { waitingOn } from './dependencies.ts';
import { withOwnerNote } from './owner-note.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import {
  CHANGE_FOR_LOOP,
  DONE_BY_MERGE,
  LOOP_BUT_MERGE,
  loopLine,
  MERGED_GREEN,
  OWNER_WANTS_LOOP,
} from './loop-decisions.ts';
import { neverTiny, neverTinyByMerge, planFirst } from './never-tiny.ts';
import { fourInPlan, fourInText, fourOf, heldFor } from './plan-four.ts';
import { asksMergedGreen, builtByMerge } from './github-moves.ts';
import {
  approvalAnswer,
  freeSpecDecision,
  ideaOf,
  LEAD_SAID_YES,
  specEntry,
  type TopicFields,
  WENT_ON,
  withSpecDecision,
  withUnread,
} from './spec-rules.ts';
import { withBeside, type WorkHost, type WorkPorts } from './stage-service.ts';
import { type SeenNow, seenSentence, yoursToSay } from './seen-words.ts';
import { wentBack } from './stage-correction.ts';
import { stagedWork } from './stage-rules.ts';
import { isStandingTopic, WORD_SAID_NOTE } from './topic-word-rule.ts';
import { wholeOfTheFour } from './unseen.ts';

export { specEntry } from './spec-rules.ts';
export type { TopicFields } from './spec-rules.ts';

export interface SpecTopics {
  /** The topic's fields; `undefined` for an id that is no live topic (or a build with no topics): read as no word and no pins. */
  /** `ferrets`: who holds the part and the task above it; while the Topics of any of them are off a stored "own" reads as "ask". */
  fieldsOf(topic: AskRef, ferrets?: readonly string[]): Promise<TopicFields | undefined>;
  /** The word the owner said on this very topic, as it is stored; `undefined`: none, or nobody can tell. A switch that shuts a right is not read here. */
  saidOn(topic: AskRef): Promise<Autonomy | undefined>;
}

export interface SpecApprovalDraft {
  /** `owner`: the ferret of the task. The question stands on its open item when that item shows the spec. */
  readonly task: Pick<Task, 'id' | 'title'> &
    Partial<Pick<Task, 'owner'>> & { readonly work?: Pick<Task['work'], 'kind' | 'triage'> };
  /** The topic the agenda is raised on: the task's own top task's. None: topics are off, and the question stands on none. */
  readonly topic: AskRef | undefined;
  readonly version: number;
  /** The stored text of exactly that version: what the owner is shown is what the yes is for. */
  readonly markdown: string;
  /** The codes of the reasons this plan comes to the owner for. */
  readonly reasons: readonly string[];
  /** The one line "Loop: no. <why>" when the task was decided loop or no loop (`loops.json`), read fresh; absent when none was. The plan item shows it under the goals. */
  readonly loop?: string;
  /** The plan's fit line(s) and "Your yes also:" rows as ONE text (lines joined by newlines, no ids); absent when the plan has none. */
  readonly fits?: string;
  /** The decision is "no loop": no rounds build it, so nothing on the item may promise another ferret's check or name when rounds stop. */
  readonly noLoop?: true;
  /** The merge builds it (`Built check: merged green`): no round reads such a plan, so nothing may promise another ferret's check here either. */
  readonly byMerge?: true;
  /** Loops is off: the item says no word of a loop, of rounds or of another ferret's check. */
  readonly loopsOff?: true;
  /** The item of this same version that was taken back because the loop answer turned: this one takes its place. */
  readonly after?: string;
  /** What became of a design the owner was asked about and never said yes to; absent when there was none. */
  readonly design?: string;
  /** The task's pull requests that are open already (a tiny task that grew has them before its plan); absent: none. */
  readonly pulls?: readonly Pick<PrLink, 'url' | 'number'>[];
}

/** Its pull requests that are neither merged nor closed. */
const openPulls = (task: Task): Pick<SpecApprovalDraft, 'pulls'> => {
  const pulls = livePrs(task).filter(pr => pr.state !== 'merged' && pr.state !== 'closed');
  return pulls.length === 0 ? {} : { pulls: pulls.map(({ url, number }) => ({ url, number })) };
};

/** The once-per-topic word: its words are the topic's alone and name no task, so every task that needs it raises the same agenda. */
/**
 * How a spec's question ends when its writer says so: the yes (`approved`), the owner's "Change" (`changes-asked`), "Not now" (`not-now`),
 * a newer version (`superseded`), or taken back. Whether the owner answered it in the agenda (the answer stays, and the time it ended) or
 * the yes came another way (the question is closed), the Log words it from this.
 */
export type SpecClose = 'approved' | 'changes-asked' | 'not-now' | 'withdrawn' | 'superseded';

/** The question a spec raises: the owner's yes to one version of it. Idempotent by its entry. */
export interface SpecAsks {
  approval(draft: SpecApprovalDraft): Promise<void>;
  /** Ends the ask of an entry: closes it while it is open, or, once the owner answered it, records how that answer came out. */
  withdraw(entry: string, reason: SpecClose, note?: string): Promise<void>;
  /** The id of the OPEN agenda an entry raised, when there is one: the one agenda that is the owner's yes to that version of that spec. */
  open(entry: string): Promise<string | undefined>;
  /** Where the owner sees that open agenda now; `undefined`: it stands alone, or there is none. */
  seen(entry: string): Promise<SeenNow | undefined>;
  /**
   * Takes the entry's open agenda back, so that no yes can be given to it any more, and answers its id; `undefined` when none is open.
   * `'busy'`: the owner is answering it, or it was changed just now, and it was left as it is.
   */
  takeBack(
    entry: string,
    note: string,
    reason?: 'superseded' | 'withdrawn',
  ): Promise<{ readonly id: string } | 'busy' | undefined>;
  /** How the newest agenda of an entry stands: `no`: the owner said something other than yes, or cleared it; `over`: it ended without that. `undefined`: never raised. */
  last(entry: string): Promise<{ readonly id: string; readonly state: 'open' | 'no' | 'over' } | undefined>;
  /** What the owner said LAST to any version of the plan of a task; `undefined`: nothing yet. It stands in their stored answers, so it never runs out. */
  said(task: TaskId): Promise<'yes' | 'no' | undefined>;
}

/** What stopping running work needs: E6's pause at the end of the round. Absent until E6 lands: the note names who to stop. */
export interface SpecEffects {
  pause?(ids: readonly TaskId[]): Promise<void>;
  /**
   * The owner's word on a plan was recorded (an approval, a change, a park): tell the task's lead, once. Called after the write and after the
   * question is closed, also for a replay of the same answer, so what it sends must be idempotent by `requestId` (the answer's id). It rejects
   * when the lead could not be told FOR NOW: the answer is then not finished and its caller tries it again.
   */
  told?(event: SpecTold): Promise<void>;
  /** What `ferret` does now that its plan is taken and the task is at work: start the rounds, when a loop was decided and one can run. */
  nextStep?(task: Task, ferret: string): Promise<string | undefined>;
  /**
   * What the rounds need to be asked at a write. Absent: no such check, as before.
   */
  rounds?: SpecRounds;
  /**
   * The owner's "Build it" that is the yes to this task's plan already (`his-press.ts`), if there is one. Absent, or a read that fails:
   * he is asked, as ever.
   */
  hisPress?(task: Task, ferret: string): Promise<HisPress | undefined>;
  /** A design of this task the owner was asked about and never said yes to: the spec then always asks them. It rejects when that cannot be read. */
  designUnsettled?(task: TaskId): Promise<{ readonly version: number; readonly words?: string } | undefined>;
  /** Whether a task that was joined into this one, or into one above it, is the owner's to say yes to: then so is this one. */
  joinedAsks?(task: Task): Promise<boolean>;
  /** What other plugins add to the plan of `task` while this version of it is written (`places`); it never rejects. Absent: nobody adds. */
  planLines?(task: Task, version: number, markdown: string): Promise<readonly PlacePlanLine[]>;
}

/** The two things a write asks about the rounds: are they in use, and where could their CI checks run. */
export interface SpecRounds {
  /** Whether rounds are in use (Loops is on). Then a make spec the rounds cannot read is refused when it is written, before it is stored or shown to the owner. */
  inUse(): boolean;
  /** Whether a loop could be started on the task later (Loops is on). Then the plan is put in the form a loop reads, so the owner is not asked twice about the same plan; one that cannot be put in it is taken as it was written. */
  readable?(): boolean;
  /** The GitHub repository (`owner/name`) the project's folder names, `null` when the project names none (or the task has no project). */
  repositoryOf(project: BoardProjectId | undefined): Promise<string | null>;
}

/** What the owner decided about a plan, for the line the task's lead is told. */
export interface SpecTold {
  readonly verb: 'approve' | 'change' | 'park';
  readonly task: Task;
  readonly version: number;
  /** His words of a change, whole (the note on the task is cut at 2,000 characters; the lead is not). */
  readonly words?: string;
  /** What the owner wrote with the yes or the "Not now". It stands on the task as well (`owner-note.ts`). */
  readonly note?: string;
  /** An approved task that stays at its spec: the tasks it still waits on (only the open ones; empty when something else holds it). */
  readonly waitsFor?: readonly TaskRef[];
  /** What the owner's yes also did to other tasks (`## Fits with the open work`), and what it left out and why. */
  readonly fits?: FitsApplied;
  /** The request the write was stamped with; for an answer of the owner's it names the answer. */
  readonly requestId?: string;
  /** When the owner answered, where that is known. */
  readonly answeredAt?: string;
  /** The answer came after its lead had said yes, and moves nothing any more: only their words are told. */
  readonly late?: true;
}

/** With `:after-A12` when the item took the place of an earlier one of the same version ({@link SpecApprovalDraft.after}). */
const SPEC_ENTRY = /^spec:([A-Za-z0-9]+):v([1-9][0-9]*)(?::after-A[1-9][0-9]*)?$/u;
export const parseSpecEntry = (entry: string): { readonly id: TaskId; readonly version: number } | undefined => {
  const found = SPEC_ENTRY.exec(entry);
  return found?.[1] === undefined || found[2] === undefined
    ? undefined
    : { id: found[1] as TaskId, version: Number(found[2]) };
};
/** `autonomy:<topic id>`: the once-per-topic word. */
const autonomyEntry = (topic: AskRef): string => `autonomy:${topic.id}`;
/** `autonomy:<topic id>` and its later rounds `autonomy:<topic id>:r2`, `:r3` … (asked again after a join was taken back): the topic's number. */
export const parseAutonomyEntry = (entry: string): string | undefined =>
  /^autonomy:(A[1-9][0-9]*)(?::r[1-9][0-9]*)?$/u.exec(entry)?.[1];

const MAX_TREE = 500;
/** Why the plan of a task asks since another one was joined into it (`SpecEffects.joinedAsks`). */
const JOINED_ASKS = 'a task was joined into it whose plan is the owner’s to say yes to: so this one is too';

/** What became of the search for a reason that the yes is the owner's. `unread`: something of theirs cannot be read just now. */
interface Owners {
  readonly reasons: readonly ApprovalReason[];
  readonly unread?: string;
}
type Four = ReturnType<typeof fourInPlan>;
const aboutTheFour = ({ what, words }: NonNullable<Four>): ApprovalReason => ({
  code: 'the-four',
  text: `it is about ${what} ("${words}"): such a task always comes to the owner`,
});

type Standing = Awaited<ReturnType<WorkHost['standing']>>;
type Actor = Task['createdBy'];
type Decided = {
  readonly approver: 'owner' | 'lead' | 'none';
  readonly reasons: readonly { readonly code: string; readonly text: string }[];
  /** The reasons that would stand if the plan held no new decision: what a new decision hides (`takesHisPress`). */
  readonly besidesNew: readonly { readonly code: string }[];
  readonly topic: AskRef | undefined;
  /** What became of a design the owner never said yes to, for the item. */
  readonly design?: string;
  /** What of the owner's cannot be read just now: no lead says yes meanwhile. */
  readonly unread?: string;
};
interface Context {
  readonly now: string;
  readonly actor: Actor;
  readonly standing: Standing;
  readonly caller: BoardCaller;
}
interface Stored {
  readonly task: Task;
  readonly response: Pick<WorkSpecResponse, 'approval' | 'made'>;
  readonly retriage: readonly TaskId[];
  readonly stopped: readonly TaskId[];
}
interface Done {
  readonly task: Task;
  readonly response: WorkSpecResponse;
  readonly stopped: readonly TaskId[];
  /**
   * The spec version THIS mutation was for, kept in its receipt: every follow-up (the questions it withdraws, the one it raises) is
   * made for that version and never for whatever version the task holds when a retry arrives.
   */
  readonly version: number;
  /** Whether that version is still the one the task holds: a retry after a newer version leaves the newer version's questions alone. */
  readonly current: boolean;
}

/** A task as the supersede planner reads it: no Work block reads as `work` (a legacy child). */
const nodeOf = (root: Task, task: Task): TreeNode => ({
  id: task.id,
  parent: task.id === root.id ? null : (task.parent?.id ?? null),
  stage: task.work?.stage ?? 'work',
  running: task.assignee !== null && task.work?.stage === 'work',
});

/** The task's note when the Board put the plan in the form: what it did, so the lead knows what the owner is asked to approve. */
const roundsNote = (changes: readonly string[], after = ''): string =>
  [changes.length === 0 ? '' : `the Board put the plan in order: ${changes.join('; ')}.`, after]
    .filter(part => part !== '')
    .join(' ');

/** What a lead's own yes did to other tasks, for the answer it reads. */
const fitsSaid = (fits: FitsApplied | undefined): string =>
  [
    fits === undefined || fits.done.length === 0 ? '' : `Your yes also: ${fits.done.join('; ')}.`,
    fits === undefined || fits.left.length === 0 ? '' : `Not done: ${fits.left.join('; ')}.`,
  ]
    .filter(part => part !== '')
    .join(' ');

const CHANGE_ASKED = 'the owner asked for changes to spec version ';

/** The work block without what a change of mind voids: the approval, a live proof, and where it would resume. */
const voided = ({ proof: _p, resumeTo: _r, ...rest }: WorkBlock): WorkBlock => rest;

interface ShapedOrRefusal {
  readonly markdown: string;
  readonly changes: readonly string[];
  readonly after: string;
  /** The refusal of the form the rounds read, when the plan does not meet it. */
  readonly refusal?: string;
}

export class SpecService {
  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
    private readonly topics: SpecTopics,
    private readonly asks: SpecAsks,
    private readonly effects: SpecEffects = {},
  ) {}

  /** `fy task spec`: a new version of the spec. Refused while a section the depth asks for is missing. */
  async write(
    id: TaskId,
    request: WorkSpecRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkSpecResponse> {
    const press = await this.hisPress(id, caller);
    const done = await this.act(id, caller, requestId, { spec: request }, async (held, context) => {
      const work = this.requireTriaged(held);
      if (work.stage !== 'spec')
        throw new BoardError(
          'invalid',
          `${formatTaskRef(held)} is at ${work.stage}: a spec is written while a task stands at spec; after a yes, a change of mind is \`fy task supersede\``,
        );
      // A task may stand at its plan again after the yes. A change of mind compares the bounds, stops the loop and names the tasks under it.
      if (work.spec?.approved?.via === 'owner')
        throw new BoardError(
          'invalid',
          `the owner said yes to spec version ${String(work.spec.version)} of ${formatTaskRef(held)}: go on with it (fy task stage ${held.id} work --reason "…"), or, after a change of mind, \`fy task supersede\``,
        );
      const fitted = await this.fitted(held, request.markdown);
      // The plan is put in the form the rounds read BEFORE it is stored: the text the owner approves is the text the rounds read. A refusal
      // of that form and every fault of the fit section come in ONE answer with what is missing.
      const rounds = await this.shapedOrRefusal(held, work, fitted.markdown);
      this.requireComplete(work, request.markdown, fitted.faults, rounds.refusal);
      const version = (work.spec?.version ?? 0) + 1;
      const markdown = await this.added(held, version, rounds.markdown);
      // A bound the discovery or an earlier rewrite crossed stays crossed until a yes settles it.
      const next: WorkBlock = {
        ...work,
        spec: workSpecOf({ version, markdown, boundCrossed: work.spec?.boundCrossed }),
      };
      // `waits for` lines are real waits from this write on: a plan that needs no yes is approved just below and must find them.
      const waiting = this.withFitsWaits(
        held,
        fitted.lines,
        context,
        this.fitsLinesOf(held, work.spec?.markdown ?? ''),
      );
      const decided = await this.decide({ ...waiting, work: next }, markdown);
      const free = decided.approver === 'none';
      const wrote = withEvent(
        { ...waiting, work: next },
        { type: 'spec-written', version, bytes: next.spec?.bytes ?? 0, approver: decided.approver },
        context,
      );
      const written =
        rounds.changes.length === 0 && rounds.after === ''
          ? wrote
          : withEvent(wrote, { type: 'note', text: roundsNote(rounds.changes, rounds.after).slice(0, 2000) }, context);
      // A plan that joins or replaces another task is the owner's to say yes to ("Your yes also:"): his press on the item of this ferret
      // is not that yes, so it is not taken here, and he is asked.
      const touchesOthers = fitted.lines.some(line => line.kind === 'joins' || line.kind === 'replaces');
      const his = !touchesOthers && press !== undefined && takesHisPress(written, version, decided.besidesNew, press);
      // A plan the owner need not see, for whichever reason, has to hold what they wrote beside the press.
      const missing =
        press !== undefined && (his || decided.approver !== 'owner') ? missingFrom(markdown, press) : undefined;
      if (missing !== undefined) throw new BoardError('invalid', missing);
      if (press !== undefined && his) {
        const told = decidedOnTheWay(written);
        const said = withEvent(written, { type: 'note', text: pressNote(press, told) }, context);
        return await this.approved(said, { ...decided, reasons: [pressReason(held, press, told)] }, 'owner', context);
      }
      return free ? await this.approved(written, decided, 'none', context) : this.waiting(written, decided, context);
    });
    // A newer version replaces the question about the older one: the owner is asked about the spec that stands.
    if (done.version > 1)
      await this.asks.withdraw(specEntry(id, done.version - 1), 'superseded').catch(() => undefined);
    if (done.current) await this.ensureAsks(done.task, caller);
    return await this.withNext(done, caller);
  }

  /** The plan with what other plugins add to it, in the text that is stored and approved. Lines that no longer fit into a plan are left out. */
  private async added(task: Task, version: number, markdown: string): Promise<string> {
    if (hasOwnRows(markdown, task.work?.spec?.markdown ?? '')) throw new BoardError('invalid', ADDED_SECTION_SENTENCE);
    const lines = (await this.effects.planLines?.(task, version, markdown)) ?? [];
    const text = withAdded(markdown, lines);
    return specBytes(text) <= MAX_WORK_SPEC_BYTES ? text : withAdded(markdown, []);
  }

  /**
   * The answer with the next step in it, for a ferret. Its plan was just taken: "at work" alone was read as "build it yourself". Its plan waits for a yes:
   * whose it is, whether the owner sees it now, and what to do when no item shows it.
   */
  private async withNext(
    done: { readonly task: Task; readonly response: WorkSpecResponse; readonly version: number },
    caller: BoardCaller,
  ): Promise<WorkSpecResponse> {
    if (caller.kind !== 'ferret') return done.response;
    if (done.response.approval.state !== 'approved') {
      const { id } = done.task;
      const seen = await this.asks.seen(specEntry(id, done.version)).catch(() => undefined);
      const his = done.response.approval.state === 'waiting-owner';
      return {
        ...done.response,
        next: his ? seenSentence(id, seen) : yoursToSay('spec', id, seen, await this.helps(caller)),
      };
    }
    if (done.task.work.stage !== 'work') return done.response;
    const next = await this.effects.nextStep?.(done.task, caller.ferret).catch(() => undefined);
    return next === undefined ? done.response : { ...done.response, next };
  }

  /** The open-work list of a task: what its plan must say how it fits (`## Fits with the open work`); `undefined` when the plan is not asked. */
  async openWork(id: TaskId, options: { readonly all?: boolean } = {}): Promise<OpenWorkWire | undefined> {
    const task = await this.ports.store.get(id);
    if (task === undefined || !fitsAsked(task)) return undefined;
    const list = await new FitsGate(this.ports.store, this.ports.machineId).list(task, options);
    return { lines: [...list.lines], total: list.total, cut: list.cut };
  }

  /**
   * `fy task approve`: the yes. WHO may say it is read from the stored spec, never claimed by the caller. `note`: what the owner wrote with it.
   * `answeredAt`: when an answer on the agenda was given; a yes said here is given now, which is what its task keeps.
   */
  async approve(
    id: TaskId,
    request: WorkApproveRequest & { readonly note?: string },
    caller: BoardCaller,
    requestId?: string,
    answeredAt?: string,
  ): Promise<WorkSpecResponse> {
    // A ferret's yes takes the open question back first: nobody presses Change on a plan that is being built.
    const back = caller.kind === 'ferret' ? await this.beforeLeadsYes(id, request.version, caller) : undefined;
    const done = await this.act(id, caller, requestId, { approve: request }, async (held, context) => {
      const work = this.requireTriaged(held);
      const spec = work.spec;
      if (work.stage !== 'spec' || spec === undefined || spec.approved !== undefined)
        throw new BoardError(
          'invalid',
          `${formatTaskRef(held)} has no spec waiting for a yes (${spec?.approved === undefined ? `it is at ${work.stage}` : 'it is approved already'}): write one with \`fy task spec\``,
        );
      if (request.version !== undefined && request.version !== spec.version)
        throw new BoardError(
          'version-conflict',
          `${formatTaskRef(held)} holds spec version ${String(spec.version)}, not ${String(request.version)}: read it again`,
        );
      const decided = await this.decide(held, spec.markdown ?? '');
      await this.requireMaySay(held, decided, context.standing, caller);
      // A part of a task that is being built waits for it from the instant of the yes, so it never starts beside the ferret that builds it.
      const noted = withOwnerNote(held, request.note, `the yes to spec version ${String(spec.version)}`, context);
      const joined = await this.withJoinWaits(noted, spec.markdown ?? '', context);
      return await this.approved(joined, decided, context.standing === 'owner-human' ? 'owner' : 'lead', context);
    }).catch(async (error: unknown) => {
      await back?.();
      throw error;
    });
    // The yes came another way (or this is the owner's own answer, whose agenda is closed already): no question is left open.
    await this.asks.withdraw(specEntry(done.task.id, done.version), 'approved').catch(() => undefined);
    // What the yes also does to other tasks, each after a look at that task NOW; what no longer fits is left out and told.
    const fits = await this.applyFits(
      done.task,
      done.version,
      caller,
      requestId ?? `spec:${id}:v${String(done.version)}`,
    );
    // The lead hears what the owner decided; a lead's own yes is not the owner's word.
    if (caller.kind === 'owner') {
      // Still at its spec after the yes OF THIS VERSION (a newer one has no approval): it waits, and the lead is told on what (the
      // open ones only; what is done holds nothing).
      const waitsFor =
        done.task.work?.stage === 'spec' &&
        done.task.work.spec?.version === done.version &&
        done.task.work.spec.approved !== undefined
          ? (await waitingOn(done.task, this.ports).catch(() => [])).map(each => each.ref)
          : undefined;
      const spec = done.task.work?.spec;
      const said = answeredAt ?? (spec?.version === done.version ? spec.approved?.at : undefined);
      await this.effects.told?.({
        verb: 'approve',
        task: done.task,
        version: done.version,
        ...(request.note === undefined ? {} : { note: request.note }),
        ...(said === undefined ? {} : { answeredAt: said }),
        ...(waitsFor === undefined ? {} : { waitsFor }),
        ...(fits === undefined ? {} : { fits }),
        ...(requestId === undefined ? {} : { requestId }),
      });
    }
    const answer = await this.withNext(done, caller);
    const also = caller.kind === 'ferret' ? fitsSaid(fits) : '';
    return also === '' ? answer : { ...answer, next: [also, answer.next].filter(Boolean).join(' ') };
  }

  /** Whose yes the plan that stands waits for, by the rules of now. One marked as the owner's by a rule of before is the lead's from here on (`changed`). */
  async whoseYes(task: Task): Promise<{ readonly yes: 'owner' | 'lead'; readonly changed?: true }> {
    const { spec, stage } = task.work;
    if (stage !== 'spec' || spec === undefined || spec.approved !== undefined) return { yes: 'owner' };
    const { approver, unread } = await this.decide(task, spec.markdown ?? '');
    if (approver === 'owner' || unread !== undefined) return { yes: 'owner' };
    const now = this.ports.clock.now();
    const changed = await this.host.write(task.id, async current => {
      const held = current?.work.spec?.version === spec.version ? freeSpecDecision(current, now) : undefined;
      return held === undefined || held === current
        ? { task: null, result: false }
        : { task: this.ports.valid(held), result: true };
    });
    return changed ? { yes: 'lead', changed: true } : { yes: 'lead' };
  }

  /** Whether the owner is asked about the plan that stands, now: a question that was answered, closed or never raised is none. Throws when Asks cannot say. */
  async isAsked({ id, work: { stage, spec } }: Task): Promise<boolean> {
    if (stage !== 'spec' || spec === undefined || spec.approved !== undefined) return false;
    return (await this.asks.open(specEntry(id, spec.version))) !== undefined;
  }

  /**
   * WHERE APPROVAL STANDS NOW, for a screen: the same facts `approve` reads (the stage, the stored spec, who approves it now from the task,
   * its topic and the text) and the same permission (`requireMaySay`), with nothing written. A label and a button drawn from this
   * cannot disagree with the click: a history event does not say it (a replacement, a park or a clipped window all change what is true).
   */
  async approvalState(id: TaskId, caller: BoardCaller): Promise<WorkSpecState> {
    const held = (await this.ports.store.get(id)) ?? this.missing(id);
    const work = held.work;
    const spec = work?.spec;
    const none = (version: number | null): WorkSpecState => ({
      task: { id: held.id },
      stage: work?.stage ?? 'triage',
      version,
      state: 'none',
      approver: null,
      canApprove: false,
      reasons: [],
    });
    if (work === undefined || spec === undefined) return none(null);
    if (spec.approved !== undefined)
      return { ...none(spec.version), state: 'approved', approver: spec.approved.via, reasons: [] };
    if (work.stage !== 'spec') return none(spec.version);
    const decided = await this.decide(held, spec.markdown ?? '');
    const answer = approvalAnswer(decided.approver, false, decided.reasons);
    let canApprove = true;
    try {
      await this.requireMaySay(held, decided, await this.host.standing(caller, held), caller);
    } catch {
      canApprove = false;
    }
    // The open question; a failed read of Asks is none (the screen then draws no control, the CLI still approves).
    const agenda = await this.asks.open(specEntry(held.id, spec.version)).catch(() => undefined);
    return {
      ...none(spec.version),
      state: answer.state,
      approver: answer.approver,
      canApprove,
      reasons: [...answer.reasons, ...(await this.noLoopReason(held, answer.state === 'waiting-owner'))],
      ...(agenda === undefined ? {} : { agenda }),
    };
  }

  /**
   * `fy task supersede`: new words that contradict an approved spec. The task returns to spec with the next version and its
   * approval void; running work stops at the end of the round (E6's pause, else the note names who to stop); every unfinished
   * child is listed for the lead to re-triage; a wait that was freed by the approval is open again, and a loop that makes is refused.
   */
  async supersede(
    id: TaskId,
    request: WorkSupersedeRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkSpecResponse> {
    const done = await this.act(id, caller, requestId, { supersede: request }, async (held, context) => {
      if (context.standing !== 'owner-human' && context.standing !== 'owner' && context.standing !== 'ancestor')
        throw new BoardError(
          'forbidden',
          'a change of mind is the owner’s word, or his lead’s who carries it: a helper does not supersede a spec',
        );
      const work = this.requireTriaged(held);
      const old = work.spec;
      if (old === undefined) throw new BoardError('invalid', `${formatTaskRef(held)} has no spec to supersede`);
      const planned = planSupersede(
        { task: held.id, version: old.version, approved: old.approved !== undefined },
        request.words,
        await this.tree(held),
      );
      if (!planned.ok) throw new BoardError('invalid', planned.error.reason);
      const plan = planned.value;
      // Words the caller writes now are asked for their fit; the old text a change of mind keeps was written before, and stays valid.
      const fitted = request.markdown === undefined ? undefined : await this.fitted(held, request.markdown);
      // Only text written now is put in the form: a plan kept as it was (a change of mind with words only) is not read again.
      const rounds: ShapedOrRefusal =
        fitted === undefined
          ? { markdown: old.markdown ?? '', changes: [], after: '' }
          : await this.shapedOrRefusal(held, work, fitted.markdown);
      this.requireComplete(work, request.markdown ?? old.markdown ?? '', fitted?.faults ?? [], rounds.refusal);
      // A plan kept as it was is not asked about again: what plugins added to it stands in its text.
      const text =
        fitted === undefined ? rounds.markdown : await this.added(held, plan.newVersion.version, rounds.markdown);
      await this.requireNoLoop(held);
      // The old version's build and proof are history now: the new spec stands on none of it.
      const { milestones: earlierMilestones, ...stripped } = voided(work);
      const earlier = [
        ...(earlierMilestones?.earlier ?? []),
        ...(earlierMilestones?.builtAt === undefined && earlierMilestones?.provenAt === undefined
          ? []
          : [
              {
                version: old.version,
                ...(earlierMilestones.builtAt === undefined ? {} : { builtAt: earlierMilestones.builtAt }),
                ...(earlierMilestones.provenAt === undefined ? {} : { provenAt: earlierMilestones.provenAt }),
              },
            ]),
      ].slice(-MAX_EARLIER_MILESTONES);
      // A bound the replacement moved (or one a discovery ended at) is crossed: the answer of the command names it.
      const widened = old.markdown !== undefined && boundMoved(old.markdown, text);
      const next: WorkBlock = {
        ...stripped,
        stage: 'spec',
        spec: workSpecOf({
          version: plan.newVersion.version,
          markdown: text,
          boundCrossed: widened || old.boundCrossed === true ? true : undefined,
        }),
        ...(earlier.length === 0 ? {} : { milestones: { earlier } }),
      };
      const lane = workLaneOfTask({ work: next, assignee: held.assignee }) ?? 'new';
      const stopped = plan.stopRunning;
      const listed = plan.childrenToRetriage;
      const note = [
        `change of mind: ${request.words}`,
        old.approved?.via === 'owner' ? `changed after the owner’s yes to version ${String(old.version)}` : '',
        stopped.length === 0
          ? ''
          : `stop at the end of the round: ${stopped.map(each => formatTaskRef({ id: each })).join(', ')}`,
        listed.length === 0
          ? 'no unfinished child'
          : `re-triage (keep, move or drop): ${listed.map(each => formatTaskRef({ id: each })).join(', ')}`,
        roundsNote(rounds.changes, rounds.after),
      ]
        .filter(part => part !== '')
        .join('; ');
      const written = withEvent(
        withEvent(
          {
            // A change of mind with words only keeps the old text, so it keeps the waits that text made: they are touched only when new text is written.
            ...(fitted === undefined
              ? held
              : this.withFitsWaits(held, fitted.lines, context, this.fitsLinesOf(held, old.markdown ?? ''))),
            work: next,
            laneId: lane,
          },
          {
            type: 'superseded',
            fromVersion: old.version,
            toVersion: plan.newVersion.version,
            from: work.stage,
            words: request.words,
            stopped: [...stopped],
            retriage: [...listed],
            lane,
          },
          context,
        ),
        { type: 'note', text: note.slice(0, 2000) },
        context,
      );
      const decided = await this.decide(written, text);
      // A replacement that needs no yes is approved inside its own write, like any other spec: it never stalls waiting for nobody.
      const settled =
        decided.approver === 'none'
          ? await this.approved(written, decided, 'none', context)
          : this.waiting(written, decided, context);
      return { ...settled, retriage: listed, stopped };
    });
    if (done.current && done.stopped.length > 0) await this.effects.pause?.(done.stopped);
    await this.asks.withdraw(specEntry(done.task.id, done.version - 1), 'superseded').catch(() => undefined);
    if (done.current) await this.ensureAsks(done.task, caller);
    return await this.withNext(done, caller);
  }

  /**
   * The owner's "Change" on one version of the spec: a note on the task, once per answer. The version must still be the one waiting for
   * a yes: an answer to a version that was replaced is refused (`version-conflict`) and writes nothing. The lead writes the next version.
   */
  async change(
    id: TaskId,
    request: { readonly version: number; readonly text?: string | undefined },
    caller: BoardCaller,
    requestId: string,
    answeredAt?: string,
  ): Promise<WorkSpecResponse> {
    const done = await this.act(id, caller, requestId, { change: request }, async (held, context) => {
      this.requireWaiting(held, request.version);
      const decided = await this.decide(held, held.work?.spec?.markdown ?? '');
      const words = request.text === undefined ? '' : `: ${request.text}`;
      const noted = withEvent(
        held,
        {
          type: 'note',
          text: `${CHANGE_ASKED}${String(request.version)}${words}`.slice(0, 2000),
        },
        context,
      );
      return this.waiting(noted, decided, context);
    });
    // The owner said no to this version: the question was answered, and the Log says what came of it (changes asked), never "answered".
    await this.asks.withdraw(specEntry(done.task.id, request.version), 'changes-asked').catch(() => undefined);
    await this.effects.told?.({
      verb: 'change',
      task: done.task,
      version: request.version,
      words: request.text ?? '',
      requestId,
      ...(answeredAt === undefined ? {} : { answeredAt }),
    });
    return done.response;
  }

  /**
   * The owner pressed something on a plan in the moment its lead said yes. Anything other than yes wins: the lead's yes counts no more, the task stands at its
   * plan again, and the question is up once more for that very press to land on (`ask`). A yes, or any answer about work that has ended, moves nothing: the
   * words are kept on the task and told (`applied`). `undefined`: this version does not stand on its lead's yes.
   */
  async pressedLate(
    id: TaskId,
    request: { readonly version: number; readonly yes: boolean; readonly words?: string; readonly after: string },
    caller: BoardCaller,
    requestId: string,
    answeredAt?: string,
  ): Promise<{ readonly ask: string } | 'applied' | undefined> {
    const { version, yes, words, after } = request;
    const seen = await this.requireTask(id);
    const { spec, stage } = seen.work;
    if (spec?.version !== version || seen.dropped !== null) return undefined;
    const entry = specEntry(id, version);
    if (spec.approved === undefined) {
      const open = await this.asks.open(entry);
      return open === undefined ? undefined : { ask: open };
    }
    if (spec.approved.via !== 'lead') return undefined;
    if (yes || stage === 'done' || stage === 'superseded') {
      if (yes && words === undefined) return 'applied';
      const said = yes
        ? 'the yes they gave after its lead'
        : 'their answer to its plan, which came after its lead’s yes';
      const done = await this.act(id, caller, requestId, { late: request }, async (held, context) => ({
        task: withOwnerNote(held, words ?? 'Change it', said, context),
        response: { approval: approvalAnswer('lead', true, []), made: [] },
        retriage: [],
        stopped: [],
      }));
      await this.effects.told?.({
        verb: yes ? 'approve' : 'change',
        ...{ task: done.task, version, requestId, late: true as const },
        ...(yes ? { note: words } : { words: words ?? '' }),
        ...(answeredAt === undefined ? {} : { answeredAt }),
      });
      return 'applied';
    }
    const done = await this.act(id, caller, requestId, { late: request }, async (current, context) => {
      const held = current.work.spec;
      if (held?.version !== version || held.approved?.via !== 'lead')
        throw new BoardError('version-conflict', `${formatTaskRef(current)} went on meanwhile: read it again`);
      const { approved: _yes, ...unsaid } = held;
      const reason = 'the owner answered its plan in the moment its lead said yes: that yes counts no more';
      const open = { ...current, work: { ...current.work, spec: unsaid } };
      const back =
        current.work.stage === 'spec'
          ? withEvent(open, { type: 'note', text: reason }, context)
          : wentBack(open, 'spec', reason, context);
      return this.waiting(back, { ...(await this.decide(back, unsaid.markdown ?? '')), approver: 'owner' }, context);
    });
    await this.askAgain(done.task.id, caller, after);
    const ask = await this.asks.open(entry);
    if (ask === undefined)
      throw new BoardUnavailableError(
        `the question about ${entry} was not asked again`,
        'your answer could not be taken just now: press again in a moment',
      );
    return { ask };
  }

  /** The owner's "Not now" on one version of the spec: the task is parked, once per answer, and the question about it is over. */
  async park(
    id: TaskId,
    request: { readonly version: number; readonly note?: string },
    caller: BoardCaller,
    requestId: string,
  ): Promise<WorkSpecResponse> {
    const done = await this.act(id, caller, requestId, { park: request }, async (current, context) => {
      this.requireWaiting(current, request.version);
      const held = withOwnerNote(
        current,
        request.note,
        `the "Not now" to spec version ${String(request.version)}`,
        context,
      );
      const decided = await this.decide(held, held.work?.spec?.markdown ?? '');
      const reason = 'the owner said not now to its spec';
      const moved = stagedWork(held, { stage: 'parked', reason }, context.now, await waitingOn(held, this.ports));
      if (!moved.ok) throw new BoardError(moved.error.code, moved.error.message);
      const lane = workLaneOfTask({ work: moved.value.work, assignee: held.assignee }) ?? 'new';
      const parked = withEvent(
        freeSpecDecision({ ...held, work: moved.value.work, laneId: lane }, context.now),
        { type: 'staged', from: moved.value.from, to: moved.value.to, reason, lane },
        context,
      );
      return this.waiting(parked, decided, context, false);
    });
    // The owner said not now: the question was answered, and the Log says what came of it (not now), never "answered".
    await this.asks.withdraw(specEntry(done.task.id, request.version), 'not-now').catch(() => undefined);
    const { version, note } = request;
    await this.effects.told?.({
      verb: 'park',
      task: done.task,
      version,
      ...(note === undefined ? {} : { note }),
      requestId,
    });
    return done.response;
  }

  /** Whether the version the owner answered is still the one waiting for a yes. */
  async waitingFor(id: TaskId, version: number): Promise<boolean> {
    const task = await this.ports.store.get(id);
    const spec = task?.work?.stage === 'spec' ? task.work.spec : undefined;
    return spec !== undefined && spec.version === version && spec.approved === undefined;
  }

  // -------------------------------------------------------------------------------------------------------------------

  private async act(
    id: TaskId,
    caller: BoardCaller,
    requestId: string | undefined,
    asked: object,
    decide: (held: Task, context: Context) => Promise<Stored>,
  ): Promise<Done> {
    let replayed = false;
    const stamp: WriteStamp | undefined =
      requestId === undefined ? undefined : writeStamp(caller, requestId, { id, ...asked }, () => (replayed = true));
    const seen = stamp === undefined ? undefined : await this.ports.store.replayed(stamp);
    if (seen !== undefined) return await this.again(id, seen.answer);
    const written = await this.host.write(
      id,
      async (current): Promise<BoardWrite<Done>> => {
        const held = current ?? this.missing(id);
        const standing = await this.host.standing(caller, held);
        requireStanding('move', standing, held);
        const stored = await decide(held, {
          now: this.ports.clock.now(),
          actor: await this.ports.actorOf(caller),
          standing,
          caller,
        });
        const task = this.ports.valid(stored.task);
        const response = WorkSpecResponseSchema.parse({
          ...(await this.host.view(task.id, [task])),
          ...stored.response,
          retriage: stored.retriage.map(each => ({ id: each })),
        });
        const version = task.work?.spec?.version ?? 0;
        return {
          task,
          result: { task, response, stopped: stored.stopped, version, current: true },
          answer: { response, stopped: stored.stopped, version },
        };
      },
      stamp,
    );
    if (replayed || written === undefined)
      return await this.again(id, (await this.ports.store.replayed(stamp as WriteStamp))?.answer);
    await this.host.afterWrite(caller, written.task, [written.task.projectId]);
    return written;
  }

  /** A replay answers what the first write answered. */
  private async again(id: TaskId, answer: unknown): Promise<Done> {
    const stored = answer as { response?: unknown; stopped?: readonly TaskId[]; version?: unknown } | undefined;
    const response = WorkSpecResponseSchema.safeParse(stored?.response);
    if (!response.success)
      throw new BoardUnavailableError('the stored answer of a spec write holds no readable response');
    const task = await this.requireTask(id);
    const held = task.work?.spec?.version ?? 0;
    // A receipt that names its version is replayed for THAT version; one written before this did not, and reads as the task's own.
    const version = typeof stored?.version === 'number' ? stored.version : held;
    return {
      task,
      response: response.data,
      stopped: Array.isArray(stored?.stopped) ? stored.stopped : [],
      version,
      current: version === held,
    };
  }

  /** The spec version the owner answered must still be the one waiting for a yes; any other is a refusal that names why. */
  private requireWaiting(task: Task, version: number): void {
    const spec = task.work?.stage === 'spec' ? task.work.spec : undefined;
    if (spec === undefined || spec.approved !== undefined)
      throw new BoardError('invalid', `${formatTaskRef(task)} has no spec waiting for a yes`);
    if (spec.version !== version)
      throw new BoardError(
        'version-conflict',
        `${formatTaskRef(task)} holds spec version ${String(spec.version)}, not ${String(version)}: read it again`,
      );
  }

  private missing(id: TaskId): never {
    throw new BoardError('not-found', `there is no task &${id} on this machine`);
  }

  private async requireTask(id: TaskId): Promise<Task> {
    return (await this.ports.store.get(id)) ?? this.missing(id);
  }

  private requireTriaged(task: Task): WorkBlock & { readonly triage: NonNullable<WorkBlock['triage']> } {
    const work = task.work;
    if (work === undefined || work.triage === undefined)
      throw new BoardError(
        'invalid',
        `${formatTaskRef(task)} has not been triaged: write its triage first (fy task triage)`,
      );
    return work as WorkBlock & { readonly triage: NonNullable<WorkBlock['triage']> };
  }

  /**
   * Refused in ONE answer: the sections the depth asks for that are missing, `more` (every fault of the fit section, with its lines to
   * copy) and, when the plan is complete, the refusal of the form the rounds read (`rounds`). The fit section is asked by `fitted`, never by
   * `validateSpec`, so a missing one is told with the lines that always pass.
   */
  private requireComplete(work: WorkBlock, markdown: string, more: readonly string[] = [], rounds?: string): void {
    // Every way of writing a plan comes here first: one long run of spaces would hold the daemon in the patterns that read the plan.
    if (LONG_SPACE_RUN.test(markdown)) throw new BoardError('invalid', LONG_SPACE_RUN_SENTENCE);
    if (work.triage === undefined) return;
    const missing = validateSpec(work.kind, triageDepth(work.triage), markdown, {
      performance: work.triage.performance !== undefined,
    });
    const lacks =
      missing.length === 0
        ? []
        : [
            `the spec lacks ${missing.map(name => `"${name}"`).join(', ')}: write each as a \`## Section\` with words under it`,
          ];
    const form = lacks.length === 0 && rounds !== undefined ? [rounds] : [];
    if (lacks.length + more.length + form.length > 0)
      throw new BoardError('invalid', [...lacks, ...more, ...form].join('\n'));
  }

  /**
   * How the plan fits the open work (`## Fits with the open work`): the plan as it is to be stored (without the template's own remarks to
   * its writer) and every fault of the section. A make
   * task that is not quick and not tiny is asked; a plan that joins or replaces a task needs a yes, the owner's or its lead's, since only a yes does that.
   */
  private async fitted(held: Task, handedIn: string): Promise<FitsChecked> {
    // A long run of spaces is refused before any pattern reads the plan (the fit section's reader is one of them).
    if (LONG_SPACE_RUN.test(handedIn)) throw new BoardError('invalid', LONG_SPACE_RUN_SENTENCE);
    const markdown = withoutTemplateRemarks(handedIn);
    if (!fitsAsked(held)) return { markdown, lines: [], faults: [] };
    const decided = await this.decide(held, markdown);
    return await new FitsGate(this.ports.store, this.ports.machineId).check(
      held,
      markdown,
      decided.approver !== 'none',
    );
  }

  /** The lines of the plan's fit section, when the plan is asked for them. */
  private fitsLinesOf(task: Task, markdown: string): readonly FitsLine[] {
    return fitsAsked(task) ? readFits(markdown).lines : [];
  }

  /** The `fits` field of the approval draft, or nothing when the plan has no line. */
  private async fitsText(task: Task, markdown: string): Promise<{ readonly fits?: string }> {
    const lines = await this.yesAlso(task, markdown);
    return lines.length === 0 ? {} : { fits: lines.join('\n') };
  }

  /**
   * What the approval item says of the plan's fit BEFORE the yes: the plan's own line(s) ("How it fits the open work:", also
   * "stands alone" and what was looked at), then "Your yes also:" with a row for each task it joins, replaces or waits for.
   */
  private async yesAlso(task: Task, markdown: string): Promise<readonly string[]> {
    const all = this.fitsLinesOf(task, markdown);
    if (all.length === 0) return [];
    const lines = all.filter(line => line.task !== undefined && line.kind !== 'nothing');
    const named = lines.length === 0 ? [] : await this.ports.store.many(fitsTasks(lines) as TaskId[]);
    const plan = fitsPlanLines(all, id => named.find(each => each.id === id)?.title);
    const rows = lines.flatMap(line => {
      const found = named.find(each => each.id === line.task);
      return found === undefined || line.task === undefined || line.kind === 'nothing'
        ? []
        : [{ kind: line.kind, id: line.task, title: found.title, building: isBeingBuilt(found) }];
    });
    return rows.length === 0 ? plan : [...plan, '', ...yesAlsoLines(rows)];
  }

  /** The wait a `joins` line puts on the new part when the task it joins is being built, added inside the approval write. */
  private async withJoinWaits(task: Task, markdown: string, context: Context): Promise<Task> {
    const joins = this.fitsLinesOf(task, markdown).filter(line => line.kind === 'joins' && line.task !== undefined);
    if (joins.length === 0) return task;
    const found = await this.ports.store.many(fitsTasks(joins) as TaskId[]);
    const building = joins.filter(line => {
      const parent = found.find(each => each.id === line.task);
      return parent !== undefined && !isFinished(parent) && parent.projectId === task.projectId && isBeingBuilt(parent);
    });
    return this.withFitsWaits(
      task,
      building.map(line => ({ ...line, kind: 'waits' as const })),
      context,
    );
  }

  /** The owner's yes, applied to the other tasks of the plan; `undefined` when it names none or this build cannot write to them. */
  private async applyFits(
    task: Task,
    version: number,
    caller: BoardCaller,
    key: string,
  ): Promise<FitsApplied | undefined> {
    const spec = task.work?.spec;
    if (spec === undefined || spec.version !== version || spec.approved === undefined) return undefined;
    const act = (this.host as { act?: FitsHost['act'] }).act?.bind(this.host);
    if (act === undefined) return undefined;
    const lines = this.fitsLinesOf(task, spec.markdown ?? '');
    const applied = await new FitsApply(this.ports.store, { act }).apply(task, lines, caller, key);
    return applied.done.length + applied.left.length === 0 ? undefined : applied;
  }

  /** The `waits for` lines of a plan as waits of the task: the Board's own dependency (`fy task depend`, `shipped`), once for each task. */
  private withFitsWaits(
    task: Task,
    lines: readonly FitsLine[],
    context: Context,
    previous: readonly FitsLine[] = [],
  ): Task {
    // A new version first takes out the waits the LAST version's lines made (only those) that it no longer says: a plan that now replaces the
    // task, or stands alone, must not keep waiting for it, and a closed task would hold it back for ever.
    const kept = new Set(lines.filter(line => line.kind === 'waits').map(line => line.task));
    const cleared = previous
      .filter(line => line.kind === 'waits' && line.task !== undefined && !kept.has(line.task))
      .reduce((current, line) => {
        const target = { id: line.task as TaskId };
        const held = current.dependsOn.find(
          dependency => dependency.task.id === target.id && dependency.freedAt === undefined,
        );
        if (held === undefined) return current;
        return withEvent(
          { ...current, dependsOn: current.dependsOn.filter(dependency => dependency !== held) },
          { type: 'undepended', task: target, reason: 'the new version of the plan no longer waits for it' },
          context,
        );
      }, task);
    return lines.reduce((current, line) => {
      if (line.kind !== 'waits' || line.task === undefined) return current;
      const target = { id: line.task as TaskId };
      if (current.dependsOn.some(dependency => dependency.task.id === target.id && dependency.freedAt === undefined))
        return current;
      return withEvent(
        { ...current, dependsOn: [...current.dependsOn, { task: target, until: 'shipped' }] },
        { type: 'depended', task: target, until: 'shipped' },
        context,
      );
    }, cleared);
  }

  /**
   * The plan in the form the rounds read, or the refusal of that form as TEXT (not thrown), so the write can say it in one answer with the
   * faults of the fit section: a refusal comes back with the plan as it was.
   */
  private async shapedOrRefusal(held: Task, work: WorkBlock, markdown: string): Promise<ShapedOrRefusal> {
    try {
      return await this.shapedForRounds(held, work, markdown);
    } catch (error) {
      if (error instanceof BoardError) return { markdown, changes: [], after: '', refusal: error.message };
      throw error;
    }
  }

  /**
   * A make task that rounds will build has its plan put in the form the rounds read (`readyForRounds`) before it is stored or asked of the
   * owner, and is refused when the rounds still could not read it, ALL faults at once, with the lines to copy (the rounds refuse the same
   * text with the same words). Left alone: a quick task, another kind, a spec
   * whose one built check is "merged green" (the merge of its pull requests finishes that task, no rounds; refused when the owner said "use a loop", and for what always gets a second look),
   * and any case where rounds are not in use.
   */
  private async shapedForRounds(
    held: Task,
    work: WorkBlock,
    markdown: string,
  ): Promise<{ readonly markdown: string; readonly changes: readonly string[]; readonly after: string }> {
    const rounds = this.effects.rounds;
    if (rounds?.inUse() !== true && rounds?.readable?.() === true) return this.inOrder(work, markdown);
    if (rounds?.inUse() !== true || work.kind !== 'make' || work.triage?.quick === true)
      return { markdown, changes: [], after: '' };
    if (asksMergedGreen(markdown)) {
      if (await this.ownerWantsLoop(held.id)) throw new BoardError('invalid', OWNER_WANTS_LOOP);
      const never = (await this.loopIsYes(held.id)) ? neverTinyByMerge(await withBeside(held, this.ports)) : undefined;
      if (never !== undefined) throw new BoardError('invalid', never);
      return { markdown, changes: [], after: '' };
    }
    // Where CI could run is asked of the project only when the plan names a CI check: nothing else needs the answer.
    const repository =
      ciChecksOf(shapeMakeSpec(markdown).markdown).length > 0 ? await rounds.repositoryOf(held.projectId) : undefined;
    const ready = readyForRounds(markdown, { repository });
    if (ready.refusal !== undefined) throw new BoardError('invalid', ready.refusal);
    return { markdown: ready.markdown, changes: ready.changes, after: ready.after ?? '' };
  }

  /** The plan of a `make` task put in order for a loop somebody may start later: form alone, no refusal, and no word about a loop. */
  private inOrder(work: WorkBlock, markdown: string) {
    const asWritten = { markdown, changes: [], after: '' };
    if (work.kind !== 'make' || work.triage?.quick === true || asksMergedGreen(markdown)) return asWritten;
    const ready = readyForRounds(markdown);
    return ready.refusal === undefined ? { ...asWritten, markdown: ready.markdown, changes: ready.changes } : asWritten;
  }

  /** His press on an item of the ferret that writes this plan, looked for only where one can count. */
  private async hisPress(id: TaskId, caller: BoardCaller): Promise<HisPress | undefined> {
    if (this.effects.hisPress === undefined || caller.kind !== 'ferret') return undefined;
    const task = await this.ports.store.get(id);
    if (task === undefined || (task.assignee ?? task.owner) !== caller.ferret) return undefined;
    if (task.work.spec !== undefined || !smallAndSafe(task)) return undefined;
    return await this.effects.hisPress(task, caller.ferret).catch(() => undefined);
  }

  /** Whether the caller is a helper: another ferret started it, or nobody can tell. */
  private async helps(caller: BoardCaller): Promise<boolean> {
    return caller.kind === 'ferret' && (await isHelper(this.ports.helpers ?? NO_HELPERS, caller.ferret));
  }

  /** WHO may say yes: the model's approver, decided from the stored spec. A helper never does, and to its own work least of all. */
  private async requireMaySay(
    task: Task,
    decided: Pick<Decided, 'approver' | 'reasons' | 'unread'>,
    standing: Standing,
    caller: BoardCaller,
    of: 'spec' | 'design' = 'spec',
  ): Promise<void> {
    if (standing === 'owner-human') return;
    const ref = formatTaskRef(task);
    if (decided.approver === 'owner')
      throw new BoardError(
        'forbidden',
        `only the owner approves the ${of} of ${ref} (${decided.reasons.map(reason => reason.text).join('; ')})`,
      );
    // A ferret that holds a task the owner made leads it; a helper is refused just below, with whom to tell.
    if (caller.kind !== 'ferret' || !(await leadsTask(standing, async () => false)))
      throw new BoardError('forbidden', `only the lead of ${ref}, or the owner, approves its ${of}`);
    const refused = await helperRefusal(
      this.ports.helpers ?? NO_HELPERS,
      caller.ferret,
      `say yes to the ${of} of ${ref}`,
      'write it, and tell your lead that it is ready',
    );
    if (refused !== null) throw new BoardError('forbidden', refused);
    const unread = (await this.helps(caller)) ? 'who started you' : decided.unread;
    if (unread !== undefined) {
      const words = `${unread} cannot be read right now, so nobody but the owner says yes to the ${of} of ${ref}: run the same command again in a moment`;
      throw new BoardUnavailableError(words, words);
    }
  }

  /**
   * Before a ferret's yes: that it may say it, that it may do what the yes does to other tasks, and that the owner is not answering the same question
   * just now (their answer wins). The question is taken back with that. Answers how it is put up again when the yes was not written after all.
   */
  private async beforeLeadsYes(
    id: TaskId,
    version: number | undefined,
    caller: BoardCaller,
  ): Promise<(() => Promise<void>) | undefined> {
    const task = await this.requireTask(id);
    const { spec, stage } = task.work;
    // What is wrong with the request is said by the write itself; a yes that is there already took its question back.
    if (
      stage !== 'spec' ||
      spec === undefined ||
      spec.approved !== undefined ||
      (version ?? spec.version) !== spec.version
    )
      return undefined;
    const decided = await this.decide(task, spec.markdown ?? '');
    await this.requireMaySay(task, decided, await this.host.standing(caller, task), caller);
    await this.requireLeadsTheOthers(task, spec.markdown ?? '', caller);
    const entry = specEntry(id, spec.version);
    const taken = await this.asks.takeBack(entry, LEAD_SAID_YES, 'withdrawn');
    if (taken === 'busy')
      throw new BoardError(
        'blocked-by',
        `the owner is just answering the plan of ${formatTaskRef(task)}: their answer comes first, look at it before you say yes`,
      );
    return async () => {
      if (taken !== undefined) await this.askAgain(id, caller, taken.id).catch(() => undefined);
    };
  }

  /** A lead's yes joins or replaces only tasks it leads as well: of another ferret's it is agreed with that one first. */
  private async requireLeadsTheOthers(task: Task, markdown: string, caller: BoardCaller): Promise<void> {
    const lines = this.fitsLinesOf(task, markdown).filter(line => line.kind === 'joins' || line.kind === 'replaces');
    if (lines.length === 0) return;
    const helpers = this.ports.helpers ?? NO_HELPERS;
    for (const other of await this.ports.store.many(fitsTasks(lines) as TaskId[])) {
      if (isFinished(other)) continue;
      const standing = await this.host.standing(caller, other);
      const leads = await leadsTask(
        standing,
        async () => caller.kind !== 'ferret' || (await isHelper(helpers, caller.ferret)),
      );
      if (leads) continue;
      const whose = await helpers.addressOf(other.owner).catch(() => other.owner);
      const ref = formatTaskRef(other);
      throw new BoardError(
        'forbidden',
        `the spec of ${formatTaskRef(task)} joins or replaces ${ref}, which is not yours: agree on it with its ferret first (fy send ${whose} "…"), or let the spec wait for ${ref} or stand alone, and write it again`,
      );
    }
  }

  /** The topic of a task, and whether that topic goes on by itself. */
  private async wordOf(task: Task) {
    const top = await this.topTask(task);
    const topic = top.work?.topic;
    // One word on a project's topic for approvals would hold for every plan of the whole project: what is stored there counts for nothing.
    const fields =
      topic === undefined || isStandingTopic(topic)
        ? undefined
        : await this.topics.fieldsOf(topic, [top.owner, task.assignee ?? task.owner]);
    return { topic, fields, word: fields?.autonomy ?? ('ask' as const) };
  }

  /**
   * Why the yes to this one is the owner's, whoever had the idea (docs/board.md "Who says yes to a plan"). `plan`: which of the four its own text is
   * about. Everything here is read from what is stored, never from what the caller says of it.
   */
  private async ownersReasons(task: Task, plan: Four, fields: TopicFields | undefined): Promise<Owners> {
    const four = await this.fourReason(task, plan);
    const said: ApprovalReason[] = [];
    if (fields?.saidAsk === true)
      said.push({ code: 'topic-said-ask', text: 'the owner said "Ask me first" on its topic' });
    const joined = await this.joinedAsks(task);
    if (joined === true) said.push({ code: 'joined-asks', text: JOINED_ASKS });
    const unread =
      four.unread ??
      (fields?.unread === true ? 'what the owner said on its topic' : undefined) ??
      (joined === 'unread' ? 'what was joined into it' : undefined);
    return { reasons: [...four.reasons, ...said], ...(unread === undefined ? {} : { unread }) };
  }

  /**
   * Whether it is about one of the four. Of what stops the harm of an emergency only the plan counts, never its title or the words it came from (they name
   * the harm). A part of a task about the SAME one of the four that has the owner's yes already is not asked about: nobody is asked twice for one thing. Any
   * other part of such a task waits for the yes to the whole.
   */
  private async fourReason(task: Task, plan: Four): Promise<Owners> {
    const { kind, origin } = task.work;
    if (kind !== 'make' && kind !== 'act') return { reasons: [] };
    if (origin?.kind === 'mitigation') return { reasons: plan === undefined ? [] : [aboutTheFour(plan)] };
    let beside: string | undefined;
    let unread: string | undefined;
    try {
      beside = await this.ports.beside?.(task);
    } catch {
      unread = 'what the owner wrote beside "Build it"';
    }
    const own = neverTiny({ ...task, beside }) ?? plan;
    const whole = await wholeOfTheFour(
      task,
      async id => await this.ports.store.get(id),
      each => fourOf(each),
    );
    const wholes = whole === undefined ? undefined : fourOf(whole);
    const yes = whole?.work.spec?.approved?.via === 'owner';
    const code = 'the-four';
    if (own !== undefined && !(yes && wholes?.what === own.what)) return { reasons: [aboutTheFour(own)] };
    if (whole !== undefined && wholes !== undefined && !yes)
      return {
        reasons: [
          {
            code,
            text: `it is a part of ${formatTaskRef(whole)}, which is about ${wholes.what} and has no yes of the owner’s yet`,
          },
        ],
      };
    return { reasons: [], ...(unread === undefined ? {} : { unread }) };
  }

  private async joinedAsks(task: Task): Promise<boolean | 'unread'> {
    return (await this.effects.joinedAsks?.(task).catch(() => 'unread' as const)) ?? false;
  }

  /** Whether the yes to `task` is the owner's for something that does not hold for `beside` as well: what a join of the two must keep. */
  async plansCome(task: Task, beside: Task): Promise<boolean> {
    const { topic, fields } = await this.wordOf(task);
    const { reasons, unread } = await this.ownersReasons(
      task,
      fourInPlan(task.work.spec?.markdown ?? '', heldFor(task.work)),
      fields,
    );
    if (unread !== undefined || reasons.some(reason => reason.code !== 'topic-said-ask')) return true;
    return reasons.length > 0 && (await this.topTask(beside)).work.topic?.id !== topic?.id;
  }

  /**
   * Who says yes to a design (`DesignApprovals`): the spec's own rules. Its pages are read one after the other: one of the four on any of them brings the
   * whole design to the owner, and a pinned suggestion on any of them makes the idea a mix.
   */
  async judgeDesign(
    task: Task,
    texts: AsyncIterable<string>,
    newDecisions: boolean,
  ): Promise<Pick<Decided, 'approver' | 'reasons' | 'unread'>> {
    const { fields, word } = await this.wordOf(task);
    let idea = ideaOf(task, '', fields);
    let four: Four;
    for await (const text of texts) {
      if (idea === 'agent') idea = ideaOf(task, text, fields);
      four ??= fourInText(text, heldFor(task.work));
    }
    const owners = await this.ownersReasons(task, four, fields);
    const result = whoApproves(
      {
        kind: task.work.kind,
        subject: 'design',
        idea,
        autonomy: word,
        decisions: newDecisions ? ['new'] : [],
        crossedBound: task.work.discovery?.outcome?.outcome === 'inconclusive',
        steps: [],
        riskTags: [...(task.work.triage?.risk.tags ?? [])],
        boundStated: false,
        mitigation: task.work.origin?.kind === 'mitigation',
      },
      owners.reasons,
    );
    return withUnread(result, owners.unread);
  }

  /** That `caller` may say the yes to a design of the task: the same as for its spec. */
  async requireMaySayDesign(
    task: Task,
    judged: Pick<Decided, 'approver' | 'reasons' | 'unread'>,
    caller: BoardCaller,
  ): Promise<void> {
    await this.requireMaySay(task, judged, await this.host.standing(caller, task), caller, 'design');
  }

  /** The topic a question about the task stands on, when the task lies on one. */
  async topicOf(task: Task): Promise<AskRef | undefined> {
    return (await this.wordOf(task)).topic;
  }

  /** Why the spec asks the owner whatever its own text says: a design they never said yes to. */
  private async unsettledDesign(
    task: TaskId,
  ): Promise<{ readonly reason: string; readonly item: string } | 'unread' | undefined> {
    let design: Awaited<ReturnType<NonNullable<SpecEffects['designUnsettled']>>>;
    try {
      design = await this.effects.designUnsettled?.(task);
    } catch {
      return 'unread';
    }
    if (design === undefined) return undefined;
    return {
      reason: `the owner never said yes to its design (version ${String(design.version)})`,
      item:
        design.words === undefined
          ? 'You have not said yes to the design of this task.'
          : `The design of this task was taken back before you said yes to it: ${design.words}`,
    };
  }

  /** Who approves this spec, derived from the stored task, its topic and the spec text. Nothing here is the caller's claim. */
  private async decide(task: Task, markdown: string): Promise<Decided> {
    const work = task.work as WorkBlock;
    const { topic, fields, word } = await this.wordOf(task);
    const owners = await this.ownersReasons(task, fourInPlan(markdown, heldFor(task.work)), fields);
    const answered = await this.asks.said(task.id).catch(() => 'unread' as const);
    const settled = await this.unsettledDesign(task.id);
    const unsettled = settled === 'unread' ? undefined : settled;
    const idea = ideaOf(task, markdown, fields);
    const his: readonly ApprovalReason[] = [
      ...(unsettled === undefined ? [] : [{ code: 'design-unsettled', text: unsettled.reason } as const]),
      ...owners.reasons,
      ...(answered === 'no'
        ? [{ code: 'he-said-no', text: 'the owner answered a version of it with something other than yes' } as const]
        : []),
    ];
    const input = approvalInputOf(
      {
        kind: work.kind,
        subject: 'spec',
        idea,
        autonomy: word,
        riskTags: work.triage?.risk.tags ?? [],
        // A bound is crossed when its discovery ended at it, or a replacement moved it: both are recorded with the work.
        crossedBound: work.spec?.boundCrossed === true || work.discovery?.outcome?.outcome === 'inconclusive',
        // The task a triage made to mitigate an emergency (E2 records it): only what is hard to undo needs a yes.
        mitigation: work.origin?.kind === 'mitigation',
        // What the owner wished for needs no second yes when it is tiny and clear, also when a loop wants its three-line plan (the owner, 24 Dec: "if it
        // thinks its tiny, it IS tiny").
        tinyWithLoop: work.kind === 'make' && idea === 'owner' && tinyAndClear(work.triage),
      },
      markdown,
    );
    const decided = whoApproves(input, his);
    const besidesNew = whoApproves(
      { ...input, decisions: input.decisions.filter(each => each !== 'new') },
      his,
    ).reasons;
    const unread =
      owners.unread ??
      (answered === 'unread' ? 'what the owner answered to its spec before' : undefined) ??
      (settled === 'unread' ? 'its design' : undefined);
    return {
      ...withUnread({ ...decided, reasons: decided.reasons.slice(0, 8) }, unread),
      besidesNew,
      topic,
      ...(unsettled === undefined ? {} : { design: unsettled.item }),
    };
  }

  /**
   * The spec as written, still waiting for its yes. While the owner's yes is awaited the card holds an open `decision` block, written
   * with the spec itself from the same versioned record the agenda is raised for; any other state frees it.
   */
  private waiting(task: Task, decided: Decided, context: Pick<Context, 'now'>, awaited = true): Stored {
    const version = task.work?.spec?.version;
    const marked =
      awaited && decided.approver === 'owner' && version !== undefined
        ? withSpecDecision(task, version, context.now)
        : freeSpecDecision(task, context.now);
    return {
      task: marked,
      response: { approval: approvalAnswer(decided.approver, false, decided.reasons), made: [] },
      retriage: [],
      stopped: [],
    };
  }

  /** The yes is given: recorded on the spec, and the task moves on (plans when the spec splits, else work) when nothing holds it. */
  private async approved(
    task: Task,
    decided: Decided,
    via: 'owner' | 'lead' | 'none',
    context: Context,
  ): Promise<Stored> {
    const work = task.work as WorkBlock;
    const spec = work.spec;
    if (spec === undefined) throw new BoardError('invalid', `${formatTaskRef(task)} has no spec to approve`);
    const by = via === 'owner' ? 'owner' : context.caller.kind === 'ferret' ? context.caller.ferret : undefined;
    const approvedSpec = { ...spec, approved: { via, at: context.now, ...(by === undefined ? {} : { by }) } };
    let written = withEvent(
      freeSpecDecision({ ...task, work: { ...work, spec: approvedSpec } }, context.now),
      { type: 'spec-approved', version: spec.version, via, ...(by === undefined ? {} : { by }) },
      context,
    );
    if (via === 'none')
      written = withEvent(
        written,
        {
          type: 'note',
          text: `spec v${String(spec.version)} needs no yes (${decided.reasons.map(reason => reason.text).join('; ')}): it runs on`,
        },
        context,
      );
    const target = specPhaseFacts(work.kind, spec.markdown ?? '').splits ? 'plans' : 'work';
    const moved = stagedWork(
      written,
      { stage: target, reason: `spec v${String(spec.version)} approved` },
      context.now,
      await waitingOn(written, this.ports),
    );
    if (moved.ok) {
      const lane = workLaneOfTask({ work: moved.value.work, assignee: written.assignee }) ?? 'new';
      written = withEvent(
        { ...written, work: moved.value.work, laneId: lane },
        { type: 'staged', from: moved.value.from, to: moved.value.to, reason: moved.value.reason, lane },
        context,
      );
    } else if (moved.error.code !== 'blocked-by') throw new BoardError(moved.error.code, moved.error.message);
    return {
      task: written,
      response: {
        approval: approvalAnswer(via === 'none' ? 'none' : decided.approver, true, decided.reasons),
        made: [],
      },
      retriage: [],
      stopped: [],
    };
  }

  /** The top task of a tree: the one whose topic every child reads. */
  private async topTask(task: Task): Promise<Task> {
    let current = task;
    for (let steps = 0; current.parent !== null && steps < 64; steps += 1) {
      const parent = await this.ports.store.get(current.parent.id);
      if (parent === undefined) break;
      current = parent;
    }
    return current;
  }

  /**
   * The open question about a plan that waits for a yes, on the task's topic when it lies on one. It stands in no list by itself (`board-door.ts`): the
   * owner sees it on an item of the ferret that leads the task, and that ferret decides whether to show it, unless the yes is the owner's anyway. A
   * question that cannot be raised never takes the spec down with it: the spec is written, so a note on the task says what failed.
   * Answers whose yes it waits for; `undefined` when the question failed, or when this plan needs none.
   */
  private async ensureAsks(task: Task, caller: BoardCaller, after?: string): Promise<'owner' | 'lead' | undefined> {
    const spec = task.work?.spec;
    if (spec === undefined || task.work?.stage !== 'spec' || spec.approved !== undefined) return undefined;
    const decided = await this.decide(task, spec.markdown ?? '');
    try {
      if (decided.approver !== 'none') {
        const loop = await this.loopDecisionOf(task.id);
        const byMerge = builtByMerge(task);
        const looped = loop?.loop === 'yes';
        const lines =
          loop === undefined
            ? []
            : [
                loopLine(loop),
                ...(byMerge && looped ? [LOOP_BUT_MERGE] : []),
                ...(byMerge && looped && loop.by === 'ferret' ? [CHANGE_FOR_LOOP] : []),
              ];
        const checked = looped && !byMerge && task.work.kind === 'make' && this.effects.rounds?.inUse() === true;
        const loopLines = planFirst(task, loop, lines, checked);
        await this.asks.approval({
          task,
          topic: decided.topic,
          version: spec.version,
          markdown: spec.markdown ?? '',
          reasons: decided.reasons.map(reason => reason.code),
          ...(loopLines.length === 0 ? {} : { loop: loopLines.join(' ') }),
          ...(loop?.loop === 'no' ? { noLoop: true as const } : {}),
          ...(byMerge ? { byMerge: true as const } : {}),
          ...this.loopsOff(),
          ...(after === undefined ? {} : { after }),
          ...(await this.fitsText(task, spec.markdown ?? '')),
          ...(decided.design === undefined ? {} : { design: decided.design }),
          ...openPulls(task),
        });
        return decided.approver;
      }
    } catch (error) {
      await this.noteFailure(
        task.id,
        caller,
        `the owner’s question about spec version ${String(spec.version)} could not be raised: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return undefined;
  }

  /**
   * A ferret takes the task back before its plan, or its lead goes on past it with no yes (`on`): a yes to that plan would go to a task that stands
   * elsewhere, so the question is taken back first, and says why. While the owner is just answering, nothing moves. The answer puts the question back when the move was not written after all.
   */
  async leaving(task: Task, caller: BoardCaller, on = false): Promise<() => Promise<void>> {
    const { spec } = task.work;
    if (spec === undefined || spec.approved !== undefined) return async () => undefined;
    const taken = await this.asks.takeBack(
      specEntry(task.id, spec.version),
      on ? WENT_ON : 'The task went back before its plan: you are asked when the plan is up again.',
    );
    if (taken === 'busy')
      throw new BoardError(
        'blocked-by',
        `the owner is just answering the plan of ${formatTaskRef(task)}, so it was not moved: look at the answer, then say it again if it is still true`,
      );
    return async () => {
      if (taken !== undefined) await this.askAgain(task.id, caller, taken.id).catch(() => undefined);
    };
  }

  /**
   * A ferret put the task (back) at its plan. The question about a plan that still needs a yes is up again: nobody answered the last question, or the yes was
   * used up. Never again about a version they answered with something else: that one needs new words. Answers what the ferret does now.
   */
  async arrived(id: TaskId, caller: BoardCaller): Promise<string | undefined> {
    const task = await this.ports.store.get(id);
    const spec = task?.work.stage === 'spec' ? task.work.spec : undefined;
    if (task === undefined || spec === undefined || spec.approved !== undefined) return undefined;
    const write = `write the next version of its plan (fy task spec ${id} --file <file>)`;
    const last = await this.asks.last(specEntry(id, spec.version));
    if (last?.state === 'open') return undefined;
    if (last?.state === 'no') return `The owner did not say yes to spec version ${String(spec.version)}: ${write}.`;
    const asked = last === undefined ? await this.ensureAsks(task, caller) : await this.askAgain(id, caller, last.id);
    if (asked === undefined) return `Its plan has no yes that counts now: ${write}.`;
    if (asked === 'lead') {
      const seen = await this.asks.seen(specEntry(id, spec.version)).catch(() => undefined);
      return yoursToSay('spec', id, seen, await this.helps(caller));
    }
    const now = this.ports.clock.now();
    await this.host.write(id, async current => {
      const held = current?.work.stage === 'spec' && current.work.spec?.version === spec.version ? current : undefined;
      return {
        task:
          held === undefined || held.work.spec?.approved !== undefined
            ? null
            : this.ports.valid(withSpecDecision(held, spec.version, now)),
        result: undefined,
      };
    });
    return 'The owner is asked about its plan: ask nothing about it yourself.';
  }

  /** Asks about the version that stands once more, in the place of the item `after`. */
  private async askAgain(id: TaskId, caller: BoardCaller, after: string) {
    const task = await this.ports.store.get(id);
    return task === undefined ? undefined : await this.ensureAsks(task, caller, after);
  }

  /** Whether the OWNER said "use a loop" for this task, where rounds are in use. */
  private async ownerWantsLoop(id: TaskId): Promise<boolean> {
    if (this.effects.rounds?.inUse() !== true) return false;
    const loop = await this.loopDecisionOf(id);
    return loop?.loop === 'yes' && loop.by === 'owner';
  }

  /** That no rounds build the plan, and why, beside why a yes is needed: the task's page then names no stops of rounds. */
  private async noLoopReason(task: Task, waits: boolean): Promise<readonly { code: string; text: string }[]> {
    if (!waits) return [];
    const loop = await this.loopDecisionOf(task.id);
    if (loop?.loop === 'no') return [{ code: NO_LOOP_REASON, text: loopLine(loop) }];
    if (!builtByMerge(task)) return [];
    return [{ code: NO_LOOP_REASON, text: this.effects.rounds?.inUse() === false ? MERGED_GREEN : DONE_BY_MERGE }];
  }

  private loopsOff(): { readonly loopsOff?: true } {
    return this.effects.rounds?.inUse() === false ? { loopsOff: true } : {};
  }

  /** Whether the loop decision of `id` says yes (none, or a file that cannot be read, is not yes); one kept from before Loops was switched off counts: that task stands at its short plan. */
  private async loopIsYes(id: TaskId): Promise<boolean> {
    const decision = await this.ports.loops?.kept(id).catch(() => undefined);
    return decision !== undefined && decision !== 'unreadable' && decision.loop === 'yes';
  }

  /** The loop decision for the plan item, or `undefined` (none made, or the file cannot be read: the item says nothing by guess). */
  private async loopDecisionOf(id: TaskId): Promise<LoopDecision | undefined> {
    const decision = await this.ports.loops?.of(id).catch(() => undefined);
    return decision === 'unreadable' ? undefined : decision;
  }

  /**
   * A topic was written: with the owner's word on it now, the open question about that word is answered, wherever they said it (the topic's page,
   * the command). An answer on the question itself is not open any more when the word is written, so this never touches it.
   */
  async wordSaid(topic: AskRef): Promise<void> {
    const entry = autonomyEntry(topic);
    // This runs for each change in Asks, and nearly every one is of an item: that is one look, and no question is searched for.
    if ((await this.topics.saidOn(topic)) === undefined) return;
    // One step in Asks: an answer on the question that comes in at this moment wins.
    await this.asks.takeBack(entry, WORD_SAID_NOTE, 'withdrawn');
  }

  /** A note on the task saying what could not be done; a note that fails is lost, never thrown (the spec write it follows stands). */
  private async noteFailure(id: TaskId, caller: BoardCaller, text: string): Promise<void> {
    try {
      const actor = await this.ports.actorOf(caller);
      await this.host.write(id, async current => ({
        task:
          current === undefined
            ? null
            : withEvent(current, { type: 'note', text: text.slice(0, 2000) }, { now: this.ports.clock.now(), actor }),
        result: undefined,
      }));
    } catch {
      // The note is a courtesy: the failure it names is already the thing that went wrong.
    }
  }

  /** The task and its descendants as the planner reads them, from the store (unique ids, bounded). */
  private async tree(root: Task): Promise<readonly TreeNode[]> {
    const seen = new Map<TaskId, Task>([[root.id, root]]);
    for (let level: readonly TaskId[] = [root.id]; level.length > 0 && seen.size < MAX_TREE; ) {
      const children = (await this.ports.store.childrenOf(level)).filter(child => !seen.has(child.id));
      for (const child of children) seen.set(child.id, child);
      level = children.map(child => child.id);
    }
    return [...seen.values()].map(task => nodeOf(root, task));
  }

  /** A wait that the approval freed opens again with the approval void: a loop that makes is refused (B3). */
  private async requireNoLoop(task: Task): Promise<void> {
    const machine = this.ports.machineId();
    if (machine === undefined) throw new BoardError('invalid', 'the daemon identity is not open yet');
    const open = await openWorking(this.ports.store);
    const index = new BoardIndex(open.cards, machine);
    const reopened = { ...task, work: { ...voided(task.work as WorkBlock), stage: 'spec' as const, spec: undefined } };
    const after = new BoardIndex([...open.cards.filter(card => card.id !== task.id), reopened], machine);
    const cycleOf = cycleCheck(after);
    for (const waiter of index.dependents(task.id)) {
      const cycle = cycleOf(waiter.id, { id: task.id });
      if (cycle !== null)
        throw new BoardError(
          'invalid',
          `taking back the approval of ${formatTaskRef(task)} re-opens the wait ${formatTaskRef(waiter)} holds on it, which would close a loop: ${cycle}`,
        );
    }
  }
}
