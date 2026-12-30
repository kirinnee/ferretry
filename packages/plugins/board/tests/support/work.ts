import type { AutonomyDraft } from '../../daemon/lib/work/autonomy-word.ts';
import { type Task, type TaskId, type WorkBlock, workSpecOf } from '../../contract/index.ts';
import type { CourseRead } from '../../daemon/lib/work/course.ts';
import {
  actorOf,
  type BoardCaller,
  BoardError,
  BoardService,
  type BoardServiceDependencies,
  type HelperDirectory,
  requireValidTask,
} from '../../daemon/lib/board/index.ts';
import {
  type SpecEffects,
  SpecService,
  type SpecApprovalDraft,
  type SpecAsks,
  type SpecTopics,
  type TopicFields,
} from '../../daemon/lib/work/spec-service.ts';
import { ProveService } from '../../daemon/lib/work/prove-service.ts';
import type { SeenNow } from '../../daemon/lib/work/seen-words.ts';
import { RoundOutcomeService } from '../../daemon/lib/work/round-outcome-service.ts';
import { AnswerService } from '../../daemon/lib/work/answer-service.ts';
import { type WorkPorts, WorkService } from '../../daemon/lib/work/stage-service.ts';
import { boardTask, MemoryBoardStore, NOW, world } from './board.ts';
import type { MemoryLoopDecisions } from './loop-decisions.ts';
import { MemoryReviewMarks } from './review-marks.ts';
import { RoundRuns } from '../../daemon/lib/work/round-runs.ts';

/** A stored `work` block: a make task at `work`, no extras. */
export const workBlock = (overrides: Partial<WorkBlock> = {}): WorkBlock => ({
  kind: 'make',
  stage: 'work',
  ...overrides,
});

/** A task carrying a `work` block. */
export const workTask = (work: Partial<WorkBlock> = {}, overrides: Partial<Task> = {}): Task =>
  boardTask({ work: workBlock(work), ...overrides });

export const TOPIC = { ferret: 'lead', id: 'A7' } as const;

/** The Work service over the board's in-memory world: the tasks it holds, who is a helper, and the service it writes through. */
export const workWorld = (
  tasks: readonly Task[] = [],
  options: {
    /** The open topics of the ferret that calls (`--topic`); absent: none can be named. */
    readonly threads?: WorkPorts['threads'];
    /** Whether the owner named a topic the ferret did not raise; absent: only its own can be named. */
    readonly olderTopics?: WorkPorts['olderTopics'];
    /** The untriaged tasks of ferrets are parts of a triaged one (`asParts`), so they may begin. */
    readonly parts?: true;
    readonly helpers?: HelperDirectory;
    readonly moving?: BoardServiceDependencies['moving'];
    /** The archived boards (name of an archived project's board, else `undefined`): the board and Work both ask it. */
    readonly archived?: BoardServiceDependencies['archived'];
    /** The topics' fields (by topic id), as Asks would answer them. */
    readonly topics?: Readonly<Record<string, TopicFields>>;
    /** The topic question cannot be raised (Asks is down): the message its failure carries. */
    readonly autonomyFails?: string;
    /** Reading which agenda is the open yes fails (Asks is down). */
    readonly openFails?: string;
    /** Where the owner sees the open question about a plan; absent: it stands alone. */
    readonly seen?: SeenNow;
    /** The first withdrawal of an ask is lost (the process ended after the write, before its follow-up). */
    readonly firstWithdrawalLost?: boolean;
    /** The build has topics: a task with none is put on its project's ONE standing approvals topic. */
    readonly standingTopics?: boolean | 'throws' | 'raced';
    /** Topics are switched off on this machine. */
    readonly topicsOff?: true;
    /** Ending the question about a topic's word fails (Asks is down at that moment). */
    readonly autonomyWithdrawFails?: true;
    /** Topics that were joined into another (by topic id): the id the number leads to. */
    readonly endsAt?: Readonly<Record<string, string>>;
    /** What a pause does (E6's hook); absent: none. */
    readonly pause?: (ids: readonly TaskId[]) => Promise<void>;
    /** Told when a task a helper holds under his ask could not start after the triage (the holder and why). */
    readonly startRefused?: (task: Task, holder: string, sentence: string) => Promise<void>;
    /** Rounds are in use (Loops is on): a make spec they cannot read is refused when it is written. `false`: Loops is off. Absent: nobody says. */
    readonly roundsInUse?: boolean;
    /** Loops is on: a loop could be started on the task later. */
    readonly loopsOn?: boolean;
    /** The GitHub repository of the task's project when rounds are in use (default one); `null`: the project names none. */
    readonly repository?: string | null;
    /** Whether a task that was joined into this one brought the word along that its plans are asked about; absent: none did. */
    readonly joinedAsks?: SpecEffects['joinedAsks'];
    /** What is asked before a move is written (the wiring's `beforeMove`); absent: nothing. */
    readonly beforeMove?: ConstructorParameters<typeof WorkService>[3];
    /** His "Build it" that is the yes to a plan already; absent: nobody looks for one. */
    readonly hisPress?: SpecEffects['hisPress'];
    /** What he wrote beside it, as the tiny check looks it up. */
    readonly beside?: (task: Task, since?: string) => Promise<string | undefined>;
    /** Loop or no loop as an older build kept it (`loops.json`), in memory. */
    readonly loops?: MemoryLoopDecisions;
    /** The owner is answering the open plan item just now, so it cannot be taken back. */
    readonly answeringNow?: true;
    /** What happens on the board while a plan is just being asked about. */
    readonly whileAsking?: () => void;
    /** A line in the story of another task cannot be written. */
    readonly noteFails?: true;
    /** Asking about the same version of a plan again fails with this message. */
    readonly askedAnewFails?: string;
    /** Whoever takes part in a task beside its own ferret (`board.course`); absent: nobody. */
    readonly course?: Pick<CourseRead, 'hold'>;
    /** Loops is switched off, so no rounds can run; absent: it is live. */
    readonly loopsOff?: true;
    /** What the design of a task holds back (`design-world.ts`); absent: no designs. */
    readonly designGo?: WorkPorts['designGo'];
    readonly designUnsettled?: SpecEffects['designUnsettled'];
  } = {},
) => {
  const store = options.parts === true ? MemoryBoardStore.ofParts(tasks) : new MemoryBoardStore(tasks);
  const ports = world({ store });
  const board = new BoardService({
    ...ports,
    ...(options.helpers === undefined ? {} : { helpers: options.helpers }),
    ...(options.moving === undefined ? {} : { moving: options.moving }),
    ...(options.archived === undefined ? {} : { archived: options.archived }),
  });
  const reviews = new MemoryReviewMarks();
  const roundRuns = new RoundRuns(() => options.loopsOff !== true);
  /** The lines said on the tasks that waited on one that went back. */
  const waitingNotes: { task: TaskId; text: string }[] = [];
  const warned: string[] = [];
  const workPorts = {
    store,
    clock: ports.clock,
    names: ports.names,
    machineId: ports.machineId,
    ...(options.helpers === undefined ? {} : { helpers: options.helpers }),
    serial: ports.serial,
    ...(options.archived === undefined ? {} : { archived: options.archived }),
    valid: requireValidTask,
    actorOf: (caller: BoardCaller) => actorOf(caller, ports.names),
    reviews,
    ...(options.course === undefined ? {} : { course: options.course }),
    rounds: roundRuns,
    note: async (task: TaskId, text: string) => {
      if (options.noteFails === true) throw new Error('the disk is full');
      waitingNotes.push({ task, text });
    },
    warn: (message: string) => void warned.push(message),
    ...(options.designGo === undefined ? {} : { designGo: options.designGo }),
    ...(options.beside === undefined ? {} : { beside: options.beside }),
    ...(options.threads === undefined ? {} : { threads: options.threads }),
    ...(options.olderTopics === undefined ? {} : { olderTopics: options.olderTopics }),
    ...(options.loops === undefined ? {} : { loops: options.loops }),
  };
  const marked: { task: TaskId; runs: boolean }[] = [];
  Object.assign(workPorts, { markLoop: async (task: TaskId, runs: boolean) => void marked.push({ task, runs }) });
  const prove = new ProveService(workPorts, board);
  const rounds = new RoundOutcomeService(workPorts, board);
  // The asks a spec raises are only recorded: what the owner answers is the wiring's, tested there.
  const raised: {
    approvals: SpecApprovalDraft[];
    autonomy: AutonomyDraft[];
    withdrawn: string[];
    /** Every close with the words it was closed with (`approved`, `changes-asked`, `superseded`…), in order. */
    closed: { entry: string; reason: string; note?: string }[];
  } = {
    approvals: [],
    autonomy: [],
    withdrawn: [],
    closed: [],
  };
  let lost = false;
  /** Every topic whose word was ever raised, in any state: closing or answering the agenda never takes it out. */
  const everRaised = new Set<string>();
  /** The plan items that were taken back, for a new one of the same version to take their place. */
  const takenBack = new Set<SpecApprovalDraft>();
  const asks: SpecAsks = {
    // Asks answers a raise of the same key with the same ask: a repeat is no second question.
    approval: async draft => {
      if (options.askedAnewFails !== undefined && draft.after !== undefined) throw new Error(options.askedAnewFails);
      if (
        !raised.approvals.some(
          each => each.task.id === draft.task.id && each.version === draft.version && each.after === draft.after,
        )
      )
        raised.approvals.push(draft);
      options.whileAsking?.();
    },
    autonomySaid: async draft => raised.autonomy.some(each => each.topic.id === draft.topic.id),
    autonomy: async draft => {
      if (options.autonomyFails !== undefined) throw new Error(options.autonomyFails);
      everRaised.add(`autonomy:${draft.topic.id}`);
      if (!raised.autonomy.some(each => each.topic.id === draft.topic.id)) raised.autonomy.push(draft);
    },
    raised: async entry => everRaised.has(entry),
    open: async entry => {
      if (options.openFails !== undefined) throw new Error(options.openFails);
      if (raised.autonomy.some(each => `autonomy:${each.topic.id}` === entry))
        return raised.withdrawn.includes(entry) ? undefined : 'A77';
      const found = /^spec:([A-Za-z0-9]+):v([1-9][0-9]*)$/u.exec(entry);
      const draft = raised.approvals.findLast(
        each => each.task.id === found?.[1] && String(each.version) === found?.[2],
      );
      if (draft !== undefined && takenBack.has(draft)) return undefined;
      return draft === undefined || raised.withdrawn.includes(entry)
        ? undefined
        : `A${String(raised.approvals.indexOf(draft) + 1)}`;
    },
    seen: async entry => ((await asks.open(entry)) === undefined ? undefined : options.seen),
    last: async entry => {
      const id = await asks.open(entry);
      if (id !== undefined) return { id, state: 'open' };
      const found = /^spec:([A-Za-z0-9]+):v([1-9][0-9]*)$/u.exec(entry);
      const at = raised.approvals.findLastIndex(
        each => each.task.id === found?.[1] && String(each.version) === found?.[2],
      );
      if (at < 0) return undefined;
      const reason = raised.closed.findLast(each => each.entry === entry)?.reason;
      return { id: `A${String(at + 1)}`, state: reason === 'changes-asked' || reason === 'not-now' ? 'no' : 'over' };
    },
    takeBack: async (entry, note, reason) => {
      if (options.answeringNow === true) return 'busy';
      const id = await asks.open(entry);
      if (reason !== undefined && id !== undefined) {
        raised.withdrawn.push(entry);
        raised.closed.push({ entry, reason, note });
        return { id };
      }
      const draft = id === undefined ? undefined : raised.approvals[Number(id.slice(1)) - 1];
      if (id === undefined || draft === undefined) return undefined;
      takenBack.add(draft);
      return { id };
    },
    withdraw: async (entry, reason, note) => {
      if (options.autonomyWithdrawFails === true && entry.startsWith('autonomy:')) throw new Error('asks is down');
      if (options.firstWithdrawalLost === true && !lost) {
        lost = true;
        throw new Error('the process ended before the follow-up');
      }
      raised.withdrawn.push(entry);
      raised.closed.push({ entry, reason, ...(note === undefined ? {} : { note }) });
    },
  };
  const standingMade: string[] = [];
  const topics: SpecTopics = {
    off: () => options.topicsOff === true,
    saidOn: async topic => options.topics?.[topic.id]?.autonomy,
    fieldsOf: async topic => (options.topicsOff === true ? undefined : options.topics?.[topic.id]),
    endOf: async topic => {
      const end = options.endsAt?.[topic.id];
      return end === undefined ? topic : { ...topic, id: end };
    },
    // A build with standing topics makes ONE per project and hands the same one back.
    standing: async project => {
      if (options.standingTopics === 'throws') throw new Error('asks is down');
      if (options.standingTopics === 'raced') {
        // Another writer put the task on a topic of its own between the read and this write.
        for (const [id, task] of store.cards)
          if (task.work !== undefined && task.work.topic === undefined)
            store.cards.set(id, { ...task, work: { ...task.work, topic: { ferret: 'lead', id: 'A9' } } });
        return { ferret: 'board', id: 'A900' };
      }
      if (options.standingTopics !== true) return undefined;
      if (!standingMade.includes(project)) standingMade.push(project);
      return { ferret: 'board', id: `A${String(900 + standingMade.indexOf(project))}` };
    },
  };
  const spec = new SpecService(workPorts, board, topics, asks, {
    ...(options.pause === undefined ? {} : { pause: options.pause }),
    ...(options.roundsInUse !== undefined || options.loopsOn !== undefined
      ? {
          rounds: {
            inUse: () => options.roundsInUse === true,
            readable: () => options.loopsOn === true,
            repositoryOf: async () => options.repository ?? (options.repository === null ? null : 'pebble/garden'),
          },
        }
      : {}),
    ...(options.hisPress === undefined ? {} : { hisPress: options.hisPress }),
    ...(options.joinedAsks === undefined ? {} : { joinedAsks: options.joinedAsks }),
    ...(options.designUnsettled === undefined ? {} : { designUnsettled: options.designUnsettled }),
  });
  // As the daemon wires it: work starting on a topic asks the topic's word once, whichever way the task got there.
  const work = new WorkService(workPorts, board, options.startRefused, options.beforeMove, {
    leaving: (task, caller) => spec.leaving(task, caller),
    arrived: (id, caller) => spec.arrived(id, caller),
  });
  /** What a ferret was told when its tiny task turned out not to be tiny. */
  const notTiny: string[] = [];
  const answers = new AnswerService(workPorts, board, work, async (_task, sentence) => void notTiny.push(sentence));
  return {
    store,
    ports,
    workPorts,
    board,
    work,
    answers,
    notTiny,
    prove,
    rounds,
    spec,
    raised,
    reviews,
    roundRuns,
    marked,
    waitingNotes,
    warned,
  };
};

/** A spec that holds the owner's yes: what a task needs to leave spec (the gate out of it is `stagedWork`'s). */
export const APPROVED_SPEC = workSpecOf({
  version: 1,
  markdown: '## Goal\n\nit is said\n',
  approved: { via: 'owner', at: NOW, by: 'owner' },
});

/** Gives the stored task its approved spec, as `fy task approve` would have. */
export const approveSpec = (world: { readonly store: MemoryBoardStore }, id: TaskId): void => {
  const task = world.store.cards.get(id);
  if (task?.work === undefined) throw new Error(`no Work task ${id}`);
  world.store.cards.set(id, { ...task, work: { ...task.work, spec: APPROVED_SPEC } });
};

/** The Board port's round operations over a Work world, as `daemon/index.ts` gives them: a refusal is an answer, anything else a throw. */
export const roundWork = (world: { readonly rounds: RoundOutcomeService }) => {
  const settle = async <T>(work: () => Promise<T>) => {
    try {
      return { ok: true as const, value: await work() };
    } catch (error) {
      if (error instanceof BoardError)
        return { ok: false as const, error: { code: 'refused' as const, message: error.message } };
      throw error;
    }
  };
  return {
    roundPassed: async (task: TaskId, pass: Parameters<RoundOutcomeService['passed']>[1]) =>
      await settle(async () => await world.rounds.passed(task, pass)),
    roundTripped: async (task: TaskId, trip: Parameters<RoundOutcomeService['tripped']>[1]) =>
      await settle(async () => await world.rounds.tripped(task, trip)),
    roundsRunning: async (tasks: readonly TaskId[]) => await world.rounds.running(tasks),
  };
};

/** The one door over a plain Asks and an item of before, for a rig of another package too. */
export { doorTo, raiseOld } from './old-item.ts';
