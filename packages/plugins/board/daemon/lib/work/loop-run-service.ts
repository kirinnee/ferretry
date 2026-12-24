/**
 * THE TASK OF A LOOP'S RUN. Loops says which run is due; the BOARD decides whether it gets a task, from its own record alone. The
 * caller hands over names (`LoopRunRequestSchema`) and nothing that could be a claim: no text, no yes, no lead, no number.
 *
 * What must hold, all of it read inside the ONE write that makes the task, on the lasting task's own row:
 *
 * - the lasting task is a make task at work that waits for nothing, and is no run itself;
 * - the spec version it holds NOW was approved by the OWNER: a lead's yes, or "needed none", is no yes to repeat something;
 * - whoever put it to work may start ferrets (`startAuthorityRefusal`: a limited device's yes starts nothing);
 * - the approved text says it repeats, for this loop, how often a day at most and for how much money (`readRepeats`);
 * - nothing in it is hard to undo: such a plan is run by hand, each time;
 * - its topic has a lead, no earlier run is still open, and the day's number is not used up.
 *
 * The run's task is a child: the text, the triage record (so the size, the risk and the reviewers they ask for) and the yes are
 * COPIED by the Board. What it made is written on the lasting task by the same write, so a run that is dropped later still counts.
 * The same run asked twice is one task (the request's own stamp). A refusal is an answer; anything else thrown is the board being
 * unavailable, and the caller asks again.
 */
import {
  CardCreateRequestSchema,
  formatTaskRef,
  LOOP_RUNS_KEPT,
  type LoopRunRequest,
  LoopRunRequestSchema,
  type LoopRunTask,
  LoopRunTaskSchema,
  readRepeats,
  specPhaseFacts,
  type Task,
  type TaskId,
  whoApproves,
  approvalInputOf,
  type WorkBlock,
  workLaneOfTask,
  workSpecOf,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError, BoardUnavailableError } from '../board/errors.ts';
import { BoardIndex } from '../board/graph.ts';
import { newTask, withEvent } from '../board/task-actions.ts';
import { writeStamp } from '../board/working-index.ts';
import { waitingOn } from './dependencies.ts';
import { withSpecDecision } from './spec-rules.ts';
import { admitted } from './stage-admission.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import { startAuthorityRefusal } from './start-authority.ts';

/**
 * DOES EVERY RUN NEED ITS OWN YES? The one place that decides it. `every-run`: the run's task waits in Spec and asks the owner the
 * ordinary way. `once-per-loop`: it takes the yes the plan already has, in exactly the version it was given to.
 */
export type RunYes = 'every-run' | 'once-per-loop';
export const RUN_NEEDS_OWN_YES: RunYes = 'every-run';

const DAEMON: BoardCaller = { kind: 'daemon' };
/** A run at one of these is over for its loop: a parked one was put aside, so it does not hold back the next. */
const OVER: readonly string[] = ['done', 'dropped', 'superseded', 'failed', 'parked'];
/** The reasons that keep a plan from repeating by itself, whoever approved it. */
const BY_HAND: readonly string[] = ['step-without-undo', 'hard-to-undo-risk'];
const MAX_DEPTH = 64;

const refuse = (message: string): never => {
  throw new BoardError('invalid', message);
};

export interface LoopRunDeps {
  /** The zone whose midnight ends a day. */
  readonly zone: string;
  /** Raises the owner's question about a run that needs its own yes. Idempotent: a replay asks again and finds the same one. */
  readonly ask: (task: Task) => Promise<void>;
  readonly yes?: RunYes;
}

export class LoopRunService {
  private readonly yes: RunYes;

  constructor(
    private readonly ports: WorkPorts,
    private readonly host: WorkHost,
    private readonly deps: LoopRunDeps,
  ) {
    this.yes = deps.yes ?? RUN_NEEDS_OWN_YES;
  }

  /** The task of run `asked.run`: made now, or the one an earlier call made. */
  async make(asked: LoopRunRequest): Promise<LoopRunTask> {
    const parsed = LoopRunRequestSchema.safeParse(asked);
    if (!parsed.success) return refuse(`the run is not one the board reads: ${parsed.error.message.slice(0, 200)}`);
    const request = parsed.data;
    const stamp = writeStamp(DAEMON, `loop-run:${request.run}`, request);
    const seen = await this.ports.store.replayed(stamp);
    if (seen === undefined) {
      const born = await admitted(this.ports, this.host, true, async inSection =>
        this.host.write<Task | undefined>(
          request.card,
          async (current, reserved) => {
            const card = current ?? refuse(`there is no task &${request.card} on this machine`);
            const id = reserved[0];
            if (id === undefined) throw new BoardUnavailableError('no id was reserved for the task of a run');
            const { task, lead, version } = await this.taskOf(card, request, id);
            const now = this.ports.clock.now();
            const runs = [...(card.work.loopRuns ?? []), { run: request.run, task: id, at: now }];
            const kept = this.ports.valid(
              withEvent(
                { ...card, work: { ...card.work, loopRuns: runs.slice(-LOOP_RUNS_KEPT) } },
                { type: 'note', text: `run ${request.run} got its own task ${formatTaskRef({ id })}` },
                { now, actor: await this.ports.actorOf(DAEMON) },
              ),
            );
            const answer: LoopRunTask = { task: id, version, lead, waitsForYes: task.work.stage === 'spec' };
            return { task: kept, created: [task], result: task, answer };
          },
          stamp,
          { creates: ['feature'] },
          inSection,
        ),
      );
      if (born !== undefined) await this.host.afterWrite(DAEMON, born, [born.projectId]);
    }
    const made = LoopRunTaskSchema.safeParse((seen ?? (await this.ports.store.replayed(stamp)))?.answer);
    if (!made.success) throw new BoardUnavailableError(`the board holds no readable answer for run ${request.run}`);
    if (made.data.waitsForYes) await this.askFor(made.data.task);
    return made.data;
  }

  /** The owner's question about a run's task, while it still waits. */
  private async askFor(id: TaskId): Promise<void> {
    const task = await this.ports.store.get(id);
    if (task?.work.stage === 'spec' && task.work.spec?.approved === undefined) await this.deps.ask(task);
  }

  /** The run's task, or the refusal that says what is missing. */
  private async taskOf(
    card: Task,
    request: LoopRunRequest,
    id: TaskId,
  ): Promise<{ readonly task: Task; readonly lead: string; readonly version: number }> {
    const ref = formatTaskRef(card);
    const work = card.work;
    if (work.loopRun !== undefined) refuse(`${ref} is itself a run of ${work.loopRun.loop}: a run makes no runs`);
    if (work.kind !== 'make') refuse(`${ref} is a ${work.kind} task: only a make task holds a plan that repeats`);
    if (card.dropped !== null || work.stage !== 'work')
      refuse(
        `${ref} is at ${card.dropped === null ? work.stage : 'dropped'}: a loop runs only while its task is at work`,
      );
    const { spec, triage } = work;
    if (triage === undefined) return refuse(`${ref} has no triage record`);
    const approved = spec?.approved;
    if (spec === undefined || approved === undefined) return refuse(`${ref} holds no approved plan`);
    const plan = `version ${String(spec.version)} of the plan of ${ref}`;
    if (approved.via !== 'owner')
      refuse(`${plan} was not approved by the owner (${approved.via}): only the owner lets a plan repeat`);
    const said = card.history.findLast(event => event.type === 'spec-approved' && event.version === spec.version);
    if (said?.actor.kind === 'owner' && said.actor.via === 'limited-device')
      refuse(`${plan} was approved from a device that may not start ferrets: the owner says it again from another`);
    const authority = startAuthorityRefusal(card);
    if (authority !== undefined) refuse(`${ref} starts nothing: ${authority}`);
    const markdown = spec.markdown ?? '';
    const repeats = readRepeats(markdown);
    if (!repeats.ok) return refuse(`${plan} does not repeat: ${repeats.error.join('; ')}`);
    if (repeats.value.loop !== request.loop)
      refuse(`${plan} is for ${repeats.value.loop}, not for ${request.loop}: the owner approved it for that loop only`);
    if (specPhaseFacts('make', markdown).splits) refuse(`${plan} splits into several plans: a run is one task`);
    const hard = whoApproves(
      approvalInputOf(
        {
          kind: work.kind,
          subject: 'spec',
          idea: 'owner',
          autonomy: 'ask',
          riskTags: triage.risk.tags,
          crossedBound: false,
          mitigation: false,
        },
        markdown,
      ),
    ).reasons.filter(reason => BY_HAND.includes(reason.code));
    if (hard.length > 0) refuse(`${plan} is run by hand each time: ${hard.map(reason => reason.text).join('; ')}`);
    const waits = await waitingOn(card, this.ports);
    if (waits.length > 0) refuse(`${ref} waits on ${waits.map(each => formatTaskRef(each.ref)).join(', ')}`);
    await this.requireRoom(card, repeats.value.perDay);
    const lead = (await this.topTask(card)).work.topic?.ferret;
    if (lead === undefined) return refuse(`${ref} is on no topic, so nobody would lead its runs`);
    return { task: await this.child(card, request, id, lead), lead, version: spec.version };
  }

  /** No earlier run is open, and the day still has room. */
  private async requireRoom(card: Task, perDay: number): Promise<void> {
    const runs = card.work.loopRuns ?? [];
    const open = (await this.ports.store.many(runs.map(run => run.task))).find(
      task => task.dropped === null && !OVER.includes(task.work.stage),
    );
    if (open !== undefined)
      refuse(`the run before is still open (${formatTaskRef(open)}, at ${open.work.stage}): a loop has one at a time`);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: this.deps.zone, dateStyle: 'short' });
    const today = day.format(Date.parse(this.ports.clock.now()));
    const used = runs.filter(run => day.format(Date.parse(run.at)) === today).length;
    if (used >= perDay)
      refuse(`${formatTaskRef(card)} had ${String(used)} today, and its approved plan allows ${String(perDay)} a day`);
  }

  private async topTask(card: Task): Promise<Task> {
    let current = card;
    for (let steps = 0; current.parent !== null && steps < MAX_DEPTH; steps += 1) {
      const parent = await this.ports.store.get(current.parent.id);
      if (parent === undefined) return refuse(`the task above ${formatTaskRef(current)} is not on this machine`);
      current = parent;
    }
    return current;
  }

  /** The run's task, built and checked (not stored): it is stored by the lasting task's own write. */
  private async child(card: Task, request: LoopRunRequest, id: TaskId, lead: string): Promise<Task> {
    const machineId = this.ports.machineId();
    if (machineId === undefined) throw new BoardUnavailableError('the daemon identity is not open yet');
    const plan = card.work.spec as NonNullable<WorkBlock['spec']>;
    const waits = this.yes === 'every-run';
    const now = this.ports.clock.now();
    const actor = await this.ports.actorOf(DAEMON);
    const work: WorkBlock = {
      kind: 'make',
      stage: waits ? 'spec' : 'work',
      triage: card.work.triage,
      ...(card.work.discovery === undefined ? {} : { discovery: card.work.discovery }),
      ...(card.work.priority === undefined ? {} : { priority: card.work.priority }),
      spec: workSpecOf({ version: 1, markdown: plan.markdown ?? '', approved: waits ? undefined : plan.approved }),
      loopRun: { loop: request.loop, run: request.run, card: card.id, version: plan.version },
    };
    const lane = workLaneOfTask({ work, assignee: lead });
    const base = newTask(
      CardCreateRequestSchema.parse({
        kind: 'feature',
        title: card.title,
        ask: card.ask,
        brief: card.brief,
        parent: { id: card.id },
        projectId: card.projectId,
      }),
      {
        id,
        machineId,
        now,
        actor,
        standing: 'daemon',
        owner: card.owner,
        projectId: card.projectId,
        index: new BoardIndex([card], machineId),
      },
    );
    const from = `run ${request.run}, made from version ${String(plan.version)} of the plan of ${formatTaskRef(card)}`;
    const born: Task = {
      ...base,
      assignee: lead,
      askedBy: card.askedBy ?? 'agent',
      visibility: 'private',
      visibilitySource: 'default',
      work,
      laneId: lane,
    };
    const noted = withEvent(
      born,
      {
        type: 'note',
        text: waits
          ? `${from}; this run waits for the owner's own yes`
          : `${from}, which the owner approved on ${String(plan.approved?.at)}`,
      },
      { now, actor },
    );
    return this.ports.valid(waits ? withSpecDecision(noted, 1, now) : noted);
  }
}
