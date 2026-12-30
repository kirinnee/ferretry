/**
 * How "built before the task is at work" meets the board's ports (docs/board.md). It lives here and not in `wiring.ts`, which a
 * feature does not grow: that file calls this once and hands it the turn ends, its clock and the owner's answers.
 */
import { type ApplyingAnswer, type AsksApiV2, isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  formatTaskRef,
  leaveNote,
  type RoundRolesSource,
  type Task,
  type TaskId,
  type TaskRef,
  type WorkStageRequest,
} from '../contract/index.ts';
import { GitChangeRead } from './adapters/change-read.ts';
import { startRefusal } from './adapters/may-start.ts';
import { OwnerAnswers } from './adapters/owner-answers.ts';
import { ConversationLedger } from './adapters/owner-said.ts';
import { AsksSpecAsks } from './adapters/spec-asks.ts';
import type { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import {
  type AlertAbout,
  type BoardCaller,
  BoardError,
  effectiveAssignee,
  type TranscriptEvent,
} from './lib/board/index.ts';
import { KeyedSerial } from './lib/projects/serial.ts';
import { BuiltFirstService, parseBuiltFirstEntry, type TurnFerret } from './lib/work/built-first-service.ts';
import { type ItemApplied, LEAVE_OPEN, REVIEW_IT } from './lib/work/no-review-service.ts';
import { WorkBegins } from './lib/work/work-begins.ts';
import { WorkEnds, type WorkEndsPorts } from './lib/work/work-ends.ts';
import type { RoundsHere } from './lib/work/no-rounds.ts';
import { finished } from './lib/work/no-rounds.ts';
import { NO_ROUNDS_REASON, type ReviewStanding, roundStartLine } from './lib/work/review-gate.ts';
import { besideWarning, type HisPress, hisPressFor, type SaidBeside, smallAndSafe } from './lib/work/his-press.ts';
import { specEntry } from './lib/work/spec-service.ts';
import type { WorkPorts } from './lib/work/stage-service.ts';
import { askedAbout, type ResultNeeds, resultWiring } from './job-result-wiring.ts';
import type { LeadNewsWiring } from './lead-news-wiring.ts';
import { begunLine, endedLine, toldLine } from './lib/lead-news/words.ts';
import type { OutgrownService } from './lib/work/outgrown-service.ts';
import { changeOf, inWords } from './unreviewed-wiring.ts';

/** How much of a task's history is read to count in. */
const HISTORY = 200;

export interface BuiltFirstNeeds {
  /** The one question to a tiny task that grew. */
  readonly outgrown: Pick<OutgrownService, 'asks'>;
  readonly asks: AsksApiV2;
  readonly kernel: Pick<KernelPorts, 'spawn' | 'roots' | 'clock'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'workFolder' | 'list' | 'causes' | 'rosterComplete'>;
  readonly store: Pick<WorkPorts['store'], 'workAt'> & {
    get(id: TaskId, options?: { readonly tail?: number }): Promise<Task | undefined>;
    read(scope: 'all'): Promise<{ readonly cards: readonly Task[] }>;
  };
  readonly machineId: () => string | undefined;
  readonly focus: {
    focusOf(ferret: string): Promise<TaskRef | null>;
    skipOf(ferret: string): Promise<unknown>;
  };
  /** The open tasks a ferret owns or is assigned. */
  readonly heldBy: (
    ferret: string,
  ) => Promise<readonly Pick<Task, 'id' | 'owner' | 'assignee' | 'createdAt' | 'work'>[]>;
  readonly boardOn: (ferret: string, taskMadeAt?: string) => Promise<boolean>;
  readonly conversation: () => Pick<ConversationApi, 'sends' | 'ownerWords'> | undefined;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  /** Whether it was decided that a task needs no loop; absent: nobody decides that here. */
  readonly withoutLoop?: ResultNeeds['withoutLoop'];
  readonly ownerAskedLoop?: ResultNeeds['ownerAskedLoop'];
  readonly whyNoRounds?: ResultNeeds['whyNoRounds'];
  readonly roundRoles: () => readonly RoundRolesSource[];
  /** The tasks something still runs on (`board.course`); it throws when a source cannot say. */
  readonly openOn: () => Promise<readonly string[]>;
  /** The other rule about work nobody looked at: its item, its topic, its look at the rounds, and its step before a move. */
  readonly unreviewed: {
    readonly asks: Pick<UnreviewedAsks, 'raise' | 'state' | 'openUnder'>;
    readonly topicOf: (task: Task) => Promise<string | undefined>;
    readonly rounds: (task: Task) => Promise<RoundsHere>;
  };
  /** What is seen of a task is told to its lead, and moves nothing. */
  readonly news: Pick<LeadNewsWiring, 'once'>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** What a task waits on. */
  readonly waiting: WorkEndsPorts['waiting'];
  /** Whether the ferret was stopped, so the words were not delivered: `'stopped'`. */
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<'stopped' | undefined>;
  readonly deaf?: ResultNeeds['deaf'];
  readonly warn: (message: string) => void;
}

const quoted = (word: string): string => (/^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);

export function builtFirstWiring(needs: BuiltFirstNeeds) {
  const git = new GitChangeRead(needs.kernel.spawn);
  const serial = new KeyedSerial();
  const read = async (id: TaskId): Promise<Task | undefined> => await needs.store.get(id, { tail: HISTORY });
  const open = (task: Task | undefined): task is Task => task !== undefined && task.dropped === null && !finished(task);

  /** The task the ferret is on, when it holds it itself; with none open, the newest `make` task it holds. */
  const leads = async (ferret: string): Promise<Task | undefined> => {
    const ref = await needs.focus.focusOf(ferret);
    if (ref !== null && (ref.machineId === undefined || ref.machineId === needs.machineId())) {
      const focused = await read(ref.id);
      if (open(focused)) return effectiveAssignee(focused) === ferret ? focused : undefined;
    }
    const [newest] = (await needs.heldBy(ferret))
      .filter(task => task.work.kind === 'make' && effectiveAssignee(task) === ferret)
      .toSorted((one, other) => Date.parse(other.createdAt) - Date.parse(one.createdAt));
    const held = newest === undefined ? undefined : await read(newest.id);
    return open(held) ? held : undefined;
  };

  const ferretOf = async (ferret: string): Promise<TurnFerret | undefined> => {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return undefined;
    const [found, place] = await Promise.all([needs.ferrets.get(id.data), needs.ferrets.workFolder(id.data)]);
    const folder = place?.folder ?? found?.folder;
    if (found === undefined) return undefined;
    // A helper is known without its folder: its turns are never checked.
    if (found.parent !== undefined) return { name: found.name, folder: folder ?? '/', helper: true };
    return folder === undefined
      ? undefined
      : { name: found.name, folder, helper: false, ...(found.runtime === undefined ? {} : { runtime: found.runtime }) };
  };

  const changedSince = async (ferret: string, folder: string, since: string): Promise<readonly string[]> => {
    const id = FerretIdSchema.parse(ferret);
    const change = await git.read(folder, since, [], needs.kernel.roots.root('work', { ferret: id }));
    return change.kind === 'read' ? [...change.uncommitted, ...change.files.map(file => file.path)] : [];
  };

  const begins = new WorkBegins({
    began: async (task, round) =>
      await needs.news.once(task, 'begun', round, {
        note: 'its ferret changed a file for it, and nobody is on it',
        line: begunLine(task),
        unheld: true,
      }),
    waits: async task => (await needs.waiting(task)).length > 0,
    changedSince,
    folder: async ferret => {
      const id = FerretIdSchema.safeParse(ferret);
      if (!id.success) return undefined;
      return (await needs.ferrets.workFolder(id.data))?.folder ?? (await needs.ferrets.get(id.data))?.folder;
    },
    onIt: async ferret => {
      const ref = await needs.focus.focusOf(ferret);
      return ref === null || (ref.machineId !== undefined && ref.machineId !== needs.machineId())
        ? undefined
        : await read(ref.id);
    },
    tail: needs.tail,
    tasks: async () => (await needs.store.read('all')).cards,
    working: async () =>
      new Set((await needs.ferrets.list()).filter(each => each.state === 'working').map(each => String(each.id))),
    warn: needs.warn,
  });

  const ends = new WorkEnds({
    waiting: needs.waiting,
    over: async (task, round) =>
      await needs.news.once(task, 'ended', round, {
        note: 'every pull request is merged, and the plan asks for no proof after it',
        line: endedLine(task),
      }),
    asked: askedAbout(needs.asks),
    tasks: async () => (await needs.store.read('all')).cards,
    get: read,
    standing: needs.standing,
    warn: needs.warn,
  });

  const answers = new OwnerAnswers(needs.asks);
  const ledger = new ConversationLedger(needs.conversation, answers);
  const pressOn = async (task: Task, ferret: string): Promise<HisPress | undefined> => {
    const presses = await answers.presses(ferret, task);
    return presses.length === 0 ? undefined : hisPressFor(task, presses, (await needs.store.read('all')).cards, ferret);
  };
  /** His "Build it" that is the yes to the task's plan. Not when he wrote to the ferret after it: that may change what he wants. */
  const hisPress = async (task: Task, ferret: string): Promise<HisPress | undefined> => {
    const press = await pressOn(task, ferret);
    return press === undefined || (await ledger.wroteSince(ferret, press.at)) ? undefined : press;
  };
  const plans = new AsksSpecAsks(needs.asks);

  /** Once the task has begun on his word: his sentence goes into its history, and a plan that still waited for his yes asks nothing more. The move stands whatever fails here. */
  const begun = async (task: Task, leave: string): Promise<void> => {
    const key = `board.leave-${task.id}-${String(task.history.at(-1)?.seq ?? 0)}`;
    await needs
      .note(task.id, leaveNote(leave), key)
      .catch((error: unknown) =>
        needs.warn(`his words are not in the history of ${formatTaskRef(task)}: ${String(error)}`),
      );
    const { spec } = task.work;
    if (spec !== undefined && spec.approved === undefined)
      await plans
        .withdraw(specEntry(task.id, spec.version), 'withdrawn')
        .catch((error: unknown) =>
          needs.warn(`the question about the plan of ${formatTaskRef(task)} stays open: ${String(error)}`),
        );
  };

  const service = new BuiltFirstService({
    ferret: ferretOf,
    pointsAt: async (ferret, opener, prefix) => await ledger.pointsAt(ferret, opener, prefix),
    ownerOn: async (ferret, task, since) => await ledger.ownerOn(ferret, task, since),
    hisPress: async (ferret, task) =>
      task.work.triage === undefined || smallAndSafe(task) ? await hisPress(task, ferret) : undefined,
    boardOn: needs.boardOn,
    // When it stopped, or nothing: it runs, it cannot be read, or the Board may not start it again (the owner's or the Warden's stop, a limit),
    // where "Have it planned" would reach nobody: nobody is asked then.
    stoppedSince: async ferret => {
      const id = FerretIdSchema.safeParse(ferret);
      const record = id.success ? await needs.ferrets.get(id.data) : undefined;
      if (record?.state !== 'stopped') return undefined;
      if ((await startRefusal(needs.ferrets, ferret).catch(() => 'cannot be read')) !== undefined) return undefined;
      const at = Date.parse(record.stateAt);
      return Number.isFinite(at) ? at : undefined;
    },
    nowMs: () => needs.kernel.clock.nowMs(),
    cases: async () => (await needs.store.read('all')).cards,
    skipped: async ferret => (await needs.focus.skipOf(ferret)) !== null,
    tail: needs.tail,
    leads,
    get: read,
    changedSince,
    standing: needs.standing,
    rounds: needs.unreviewed.rounds,
    started: async task => await needs.roundRoles()[0]?.started?.(task),
    roundStart: async (task, who) => {
      const names =
        (await needs
          .roundRoles()[0]
          ?.runtimes?.()
          .catch(() => undefined)) ?? [];
      const builder = who.runtime;
      const reviewer = builder === undefined ? undefined : names.find(name => name !== builder);
      return roundStartLine(task.id)
        .replace('<path>', () => quoted(who.folder))
        .replace('<builder-runtime>', placeholder => builder ?? placeholder)
        .replace('<reviewer-runtime>', placeholder => reviewer ?? placeholder);
    },
    items: {
      raise: async (entry, task, kind, name, facts) => {
        const plan = kind === 'before';
        const none = facts.noRounds;
        // Loops off: what is missing is a plan, and nothing here may offer a second look.
        const off = none === 'off';
        await needs.unreviewed.asks.raise(entry, {
          task,
          topic: await needs.unreviewed.topicOf(task),
          about: off ? 'Built with no plan' : 'Built, nobody looked',
          premise: `${name} built something ${off ? 'with no plan you said yes to' : 'that nobody reviewed'}.`,
          context: [
            plan
              ? `${name} changed files in its folder, but the task has no plan${off ? ' yet' : ' you said yes to'}.`
              : 'Your yes to the plan stands, but its rounds were never started.',
            facts.stopped === true
              ? `${name} has stopped, so the Board could not send it back. What was written is still there: leave it as it is, or have a plan written for your yes.`
              : `The Board sent ${name} back twice, and nothing came of it. What was written is still there.`,
          ]
            // As a list: the page runs plain lines together.
            .map(line => `- ${line}`)
            .join('\n'),
          whereWeAre: `${inWords(task)} stands where it was${off ? '' : ', and nobody else is looking at it'}.`,
          presses: [
            {
              id: REVIEW_IT,
              label: off ? 'Have it planned' : 'Have it reviewed',
              detail: plan
                ? off
                  ? 'You get a short plan for your yes, then it is finished.'
                  : none === undefined
                    ? 'You get a short plan for your yes, then somebody else builds and checks it.'
                    : `You get a short plan for your yes. No review can run here: ${NO_ROUNDS_REASON[none]}.`
                : 'Somebody else builds it from the plan and checks it.',
            },
            { id: LEAVE_OPEN, label: 'Leave it', detail: 'Nothing moves, and nothing is taken back.' },
          ],
          recommended: REVIEW_IT,
          why: off ? 'A plan says what is built before you say yes.' : 'Only the ferret that wrote it has seen it.',
          after: facts.stopped === true ? 'Your answer is kept on the task.' : `${name} is told what you pressed.`,
        });
      },
      state: async entry => await needs.unreviewed.asks.state(entry),
      openUnder: async prefix => await needs.unreviewed.asks.openUnder(prefix),
    },
    note: needs.note,
    tell: needs.tell,
    warn: needs.warn,
  });

  /** The other end of a job: the one item that tells the owner it is finished. */
  const results = resultWiring({
    ...{ store: needs.store, ferrets: needs.ferrets, tail: needs.tail, warn: needs.warn },
    tell: needs.tell,
    ...(needs.deaf === undefined ? {} : { deaf: needs.deaf }),
    now: () => needs.kernel.clock.nowMs(),
    standing: needs.standing,
    find: needs.asks,
    change: changeOf(needs.kernel, needs.ferrets),
    tinyDone: {
      heldBy: needs.heldBy,
      told: async (task, round) =>
        await needs.news.once(task, 'told', round, { note: 'the owner has the result', line: toldLine(task) }),
      outgrown: async id => await needs.outgrown.asks(id),
      watched: needs.openOn,
    },
    asks: needs.unreviewed.asks,
    topicOf: needs.unreviewed.topicOf,
    ...(needs.withoutLoop === undefined ? {} : { withoutLoop: needs.withoutLoop }),
    loopsOff: () => true,
    ...(needs.ownerAskedLoop === undefined ? {} : { ownerAskedLoop: needs.ownerAskedLoop }),
    ...(needs.whyNoRounds === undefined ? {} : { whyNoRounds: needs.whyNoRounds }),
  });

  return {
    /** Every move of a task to another lane, before it is published: it may be the end of a job. */
    moved: <Move extends { readonly card: TaskId }>(move: Move, publish: (move: Move) => void): void => {
      results.moved(move.card);
      publish(move);
    },
    /** Whether this rule judged the turn (see {@link BuiltFirstService.turnEnded}); one turn end of a ferret at a time. */
    turnEnded: async (ferret: string): Promise<boolean> =>
      await serial.run(ferret, async () => {
        await begins.look(ferret);
        await results.turnEnded(ferret);
        return await service.turnEnded(ferret);
      }),
    tidy: async (): Promise<void> => {
      await begins.tick();
      await ends.tick();
      await service.tidy();
      await results.tidy();
    },
    /** What the owner wrote to a ferret, in the chat and on his agenda: ONE reader, so nobody makes a second one that misses the agenda. */
    ledger,
    /** His "Build it" that is the yes to a plan of this task already: `fy task spec` looks for it (`his-press.ts`). */
    hisPress,
    /** What he wrote to the task's ferret since the task was made. */
    laterWords: async (task: Task) => await ledger.writtenSince(effectiveAssignee(task), task.createdAt),
    /** What he wrote beside any "Build it" that may be about this task, to be careful with: on the items of who works on it and of who owns it. */
    beside: async (task: Task, since?: string): Promise<string | undefined> => {
      const who = [...new Set([task.assignee ?? task.owner, task.owner])];
      const said: SaidBeside[] = [];
      for (const ferret of who) said.push(...(await answers.besides(ferret)));
      return said.length === 0 ? undefined : besideWarning(task, said, (await needs.store.read('all')).cards, since);
    },
    /**
     * Before a stage move is written: whether a move to work stands on the owner's own word. Then it answers what is left to do once the move is written: his sentence goes into the task's history,
     * and a plan that still waited for his yes asks nothing more.
     */
    beforeMove: async (
      id: TaskId,
      request: WorkStageRequest,
      caller: BoardCaller,
    ): Promise<((task: Task) => Promise<void>) | undefined> => {
      const leave =
        caller.kind === 'ferret'
          ? await service.onHisWord(caller.ferret, id, request.stage, request.reason).catch((error: unknown) => {
              // A lead moves all the same, without his word: the leave counts only where the Board found it (`leaveNote`).
              if (!(error instanceof BoardError)) throw error;
              return undefined;
            })
          : undefined;
      return leave === undefined ? undefined : async task => await begun(task, leave);
    },
    /** An answer to one of these items; `undefined` when the entry is another's. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const asked = parseBuiltFirstEntry(entry);
      if (asked === undefined) return await results.apply(entry, answer, committed);
      const { effect, text, choice } = answer.answer;
      if (effect !== 'choose') {
        if (committed && effect !== 'dismiss' && text !== undefined)
          await service.wrote(asked.id, text, answer.answerId);
        return 'applied';
      }
      if (!isOwner(answer.by)) return { refused: 'only the owner answers this', kind: 'final' };
      if (choice !== REVIEW_IT && choice !== LEAVE_OPEN)
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      return await service.answered(asked, choice, answer.answerId, committed);
    },
  };
}
