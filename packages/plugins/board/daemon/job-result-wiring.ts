/** How the one result item of a job meets the board's ports (`lib/work/job-result-service.ts`, docs/board.md "A job ends on one result item"). */
import { type ApplyingAnswer, type AsksApiV2, ASK_STATES, isOwner } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { ResultRepairTaker, Task, TaskId } from '../contract/index.ts';
import type { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import { type AlertAbout, effectiveAssignee, type TranscriptEvent } from './lib/board/index.ts';
import {
  GOT_IT,
  type OwnItem,
  parsePassEntry,
  parseResultEntry,
  REPAIR_ALL,
  resultPresses,
  resultWords,
} from './lib/work/job-result.ts';
import { ResultService } from './lib/work/job-result-service.ts';
import { TinyDoneService } from './lib/work/tiny-done-service.ts';
import type { ItemApplied } from './lib/work/no-review-service.ts';
import {
  answeredCommit,
  COMMIT_IT,
  COMMIT_QUESTION,
  isBuiltBefore,
  isNotCommitted,
  LEAVE_IT,
  NOT_COMMITTED,
  offersCommit,
} from './lib/work/not-committed.ts';
import type { RealChange } from './lib/work/real-change.ts';
import type { NoRoundsWhy, ReviewStanding } from './lib/work/review-gate.ts';
import type { WorkPorts } from './lib/work/stage-service.ts';
import { inWords } from './unreviewed-wiring.ts';

/** How much of a task's history is read: the ferret's done is a note among others. */
const HISTORY = 200;
/** The newest items of a ferret that are looked at, and the end of its chat that is read for its last words. */
const MAX_ITEMS = 50;
const TAIL = 40;

export interface ResultNeeds {
  readonly store: Pick<WorkPorts['store'], 'workAt'> & {
    get(id: TaskId, options?: { readonly tail?: number }): Promise<Task | undefined>;
  };
  readonly now: () => number;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  /** Whether it was decided that this task needs no loop; absent: nobody decides that here. */
  readonly withoutLoop?: (task: Task) => Promise<boolean>;
  /** Whether Loops is off; absent: it is on. */
  readonly loopsOff?: () => boolean;
  /** Whether the OWNER's own word on this task is "loop: yes"; absent: nobody decides that here. */
  readonly ownerAskedLoop?: (task: Task) => Promise<boolean>;
  /** Why no review can run for a task, read now from the folder and the runtimes (never from what the gate remembered while it was at work); `undefined`: one can, or nobody can say. */
  readonly whyNoRounds?: (task: Task) => Promise<NoRoundsWhy | undefined>;
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly find: Pick<AsksApiV2, 'find' | 'readAgenda' | 'addFact'>;
  /** What git says was changed for a task in its ferret's folder. */
  readonly change?: (task: Task, from?: string) => Promise<RealChange>;
  readonly asks: Pick<UnreviewedAsks, 'raise' | 'state' | 'raisedSince'>;
  /** Whoever repairs the small notes of a loop's result NOW (Loops, through `board.result-repair`); nobody: the press is not offered. */
  readonly repairer?: () => ResultRepairTaker | undefined;
  /** A note on the task's own page (its history): where a press that came to nothing says why. */
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly topicOf: (task: Task) => Promise<string | undefined>;
  /** The open tasks a ferret holds, and the move to done of one whose result he has; absent: no task ends by itself here. */
  readonly tinyDone?: {
    readonly heldBy: (ferret: string) => Promise<readonly Pick<Task, 'id' | 'owner' | 'assignee'>[]>;
    readonly finish: (id: TaskId) => Promise<void>;
    /** The tasks a watch runs on; `undefined`: nobody can say. */
    readonly watched: () => Promise<readonly string[]>;
  };
  /** `'stopped'`: its ferret does not run and was not started, so nobody read it. */
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<'stopped' | undefined>;
  /** The ferret that would not hear a word now, because it is stopped and the Board may not start it; `undefined`: it is heard. */
  readonly deaf?: (ferret: string) => Promise<{ readonly ferret: string; readonly byOwner: boolean } | undefined>;
  readonly warn: (message: string) => void;
}

export function resultWiring(needs: ResultNeeds) {
  const holderOf = (task: Task): string => task.assignee ?? task.owner;
  const own = async (ferret: string, task: TaskId): Promise<readonly OwnItem[]> => {
    const pages = await Promise.all(
      ([`ferret:${ferret}`, `task:${task}`] as const).map(
        async scope => await needs.find.find({ in: scope, state: [...ASK_STATES], sort: '-at', limit: MAX_ITEMS }),
      ),
    );
    const rows = new Map(pages.flatMap(page => page.rows).map(row => [row.id, row]));
    const items: OwnItem[] = [];
    for (const row of rows.values()) {
      if (row.raiser !== ferret) continue;
      const read = await needs.find.readAgenda?.(row.id);
      if (read === undefined) continue;
      const { title, premise, whereWeAre, context } = read.agenda;
      items.push({
        id: row.id,
        words: [title, premise, whereWeAre, read.page === undefined ? context : (read.page.need ?? '')].join('\n'),
        ...answeredCommit(read.agenda.rounds.at(-1)),
        offersCommit: offersCommit(
          read.agenda.rounds.flatMap(({ action }) =>
            action.type === 'choice' ? action.options.map(option => option.label) : [],
          ),
        ),
        tasks: read.agenda.links.tasks,
        at: row.at,
        open: row.state === 'open',
        gotIt: read.agenda.rounds.at(-1)?.action.type === GOT_IT,
      });
    }
    return items;
  };

  const known = async (ferret: string) => {
    const id = FerretIdSchema.safeParse(ferret);
    return id.success ? await needs.ferrets.get(id.data) : undefined;
  };

  const nameOf = async (ferret: string): Promise<string> => (await known(ferret))?.name ?? ferret;

  /** Why "Commit it" would reach nobody now; `undefined`: its ferret hears it, or is started for it. */
  const notHeard = async (id: TaskId): Promise<ItemApplied | undefined> => {
    const task = await needs.store.get(id, { tail: HISTORY });
    const deaf = task === undefined ? undefined : await needs.deaf?.(holderOf(task));
    if (deaf === undefined) return undefined;
    const name = await nameOf(deaf.ferret);
    return {
      refused: `${name} has stopped${deaf.byOwner ? ' (you stopped it)' : ''}, so nobody commits this yet. Press Resume on ${name}'s page, then press Commit it here again.`,
      kind: 'final',
    };
  };

  const working = async (ferret: string): Promise<boolean> => {
    const state = (await known(ferret))?.state;
    return state === 'working' || state === 'starting';
  };

  /** The other open tasks this ferret holds itself, as far as anybody here knows. */
  const heldBy = async (ferret: string): Promise<readonly TaskId[]> =>
    ((await needs.tinyDone?.heldBy(ferret)) ?? [])
      .filter(task => effectiveAssignee(task) === ferret)
      .map(task => task.id);

  const service = new ResultService({
    get: async id => await needs.store.get(id, { tail: HISTORY }),
    finished: async () => await needs.store.workAt(['built', 'proven', 'done']),
    now: needs.now,
    withoutLoop: async task => (await needs.withoutLoop?.(task)) ?? false,
    ...(needs.loopsOff === undefined ? {} : { loopsOff: needs.loopsOff }),
    // He asked for a loop and none can run (one runtime, no git): the item says that, not only "Finished without a loop.".
    askedLoopNone: async task => {
      if (!((await needs.ownerAskedLoop?.(task)) ?? false)) return undefined;
      return await needs.whyNoRounds?.(task);
    },
    reviewed: async task => {
      const standing = await needs.standing(task);
      return standing.kind === 'passed' && standing.specVersion === task.work.spec?.version;
    },
    // A task that only finds something out changes nothing of its own.
    notCommitted: async task =>
      needs.change === undefined || task.work.kind === 'find-out' ? false : isNotCommitted(await needs.change(task)),
    builtBefore: async (task, since) => {
      if (needs.change === undefined) return false;
      if (!isBuiltBefore(await needs.change(task), await needs.change(task, since))) return false;
      return (await heldBy(effectiveAssignee(task))).every(held => held === task.id);
    },
    nameOf,
    working,
    lastWords: async ferret => {
      const last = (await needs.tail(ferret, TAIL)).findLast(
        event => event.kind === 'message' && event.role === 'assistant' && event.text.trim() !== '',
      );
      return last?.kind === 'message' ? last.text : undefined;
    },
    repair: async (task, at) => await needs.repairer?.()?.repair(task, at),
    note: needs.note,
    items: {
      own,
      known: async entry => (await needs.asks.state(entry)) !== 'none',
      // An item that says an answer was not heard tells no result: it never stands in for one.
      raisedSince: async (prefix, since) =>
        await needs.asks.raisedSince(prefix, since, entry => parsePassEntry(entry) !== undefined),
      raise: async (entry, record, task) =>
        await needs.asks.raise(entry, {
          task: record.task,
          topic: await needs.topicOf(task),
          about: 'Done',
          ...resultWords(record),
          whereWeAre: `${inWords(record.task)} is finished.`,
          ...(record.notCommitted === true
            ? { ...COMMIT_QUESTION, recommended: COMMIT_IT }
            : {
                presses: resultPresses(record, needs.repairer?.() !== undefined),
                recommended: GOT_IT,
                why: 'It only wants to be read.',
                after: 'Got it puts this away. Write here if something is not right: its ferret reads it.',
              }),
        }),
      addFact: async (by, item, fact, key) =>
        (await needs.find.addFact?.(item as never, fact, { by, requestId: `board.fact.${key}` })) ?? false,
    },
    tell: async (task, text, key) => await needs.tell(holderOf(task), text, key, { task: task.id, start: true }),
    unheard: async (task, entry, said) => {
      const holder = holderOf(task);
      const name = await nameOf((await needs.deaf?.(holder))?.ferret ?? holder);
      await needs.asks.raise(entry, {
        ...{ task, topic: await needs.topicOf(task), about: 'Not heard' },
        premise: `${name} has stopped and did not start again, so your answer did not reach it.${said.commit ? ` ${NOT_COMMITTED}` : ''}`,
        context:
          said.repair === true
            ? 'You pressed: Repair them all'
            : said.words === undefined
              ? ''
              : `You wrote: ${said.words}`,
        whereWeAre: `${inWords(task)} is finished.`,
        ...(said.commit
          ? {
              ...COMMIT_QUESTION,
              recommended: COMMIT_IT,
              after: `First press Resume on ${name}'s page.${said.words === undefined ? '' : ' Write your words again with your press: it does not send the old ones.'} ${COMMIT_QUESTION.after}`,
            }
          : {
              presses: [{ id: GOT_IT, label: 'Got it', detail: 'You have read it.' }],
              recommended: GOT_IT,
              why: 'It only wants to be read.',
              after:
                said.repair === true
                  ? `Press Resume on ${name}'s page and ask it there to repair the small notes. They stand on the task.`
                  : `Press Resume on ${name}'s page and write it there. Your words stand on the task too.`,
            }),
      });
    },
    warn: needs.warn,
  });

  const { tinyDone, change } = needs;
  const tiny =
    tinyDone === undefined || change === undefined
      ? undefined
      : new TinyDoneService({
          ...{ now: needs.now, own, change, warn: needs.warn, finish: tinyDone.finish, watched: tinyDone.watched },
          get: async id => await needs.store.get(id, { tail: HISTORY }),
          atWork: async () => await needs.store.workAt(['work']),
          heldBy,
          working,
          sayNotCommitted: async (item, ferret, key) => await service.askCommit(item, ferret, key),
        });

  return {
    moved: service.moved.bind(service),
    /** The loop passed a task and hands in its result: raised at once, once (`work.loopResult`). */
    handIn: service.handIn.bind(service),
    turnEnded: async (ferret: string): Promise<void> => {
      await service.turnEnded(ferret);
      await tiny?.turnEnded(ferret);
    },
    /** What just ended is told in the same tick: the tasks first, then their results. */
    tidy: async (): Promise<void> => {
      await tiny?.tidy();
      await service.tidy();
    },
    /** An answer to a result item; `undefined` when the entry is another's. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const task = parseResultEntry(entry);
      if (task === undefined) return undefined;
      // Only an item that tells a result has the press to repair its notes; one that says an answer was not heard has none.
      const pass = parsePassEntry(entry);
      const { effect, text, choice } = answer.answer;
      if (effect === 'choose') {
        if (!isOwner(answer.by)) return { refused: 'only the owner answers this', kind: 'final' };
        if (choice === undefined || ![COMMIT_IT, LEAVE_IT, GOT_IT, REPAIR_ALL].includes(choice))
          return { refused: 'that is not one of the answers this question offers', kind: 'final' };
        if (choice === COMMIT_IT) {
          // Said before the press is recorded, so the item stays. With words it is recorded all the same: a refused press would lose them.
          if (!committed && text === undefined) return (await notHeard(task)) ?? 'applied';
          if (committed) await service.commit(task, text, answer.answerId);
          return 'applied';
        }
      }
      // Asked BEFORE the answer is recorded: refused now, the item stays open and the press can be made again. Recorded, it would be gone.
      if (choice === REPAIR_ALL && pass === undefined)
        return { refused: 'that is not one of the answers this question offers', kind: 'final' };
      if (!committed && choice === REPAIR_ALL && needs.repairer?.() === undefined)
        return {
          refused:
            'nobody repairs small notes on this machine now, so nothing was started: the item stays, press again later',
          kind: 'transient',
        };
      if (committed && effect !== 'dismiss' && text !== undefined)
        await service.wrote(task, text, answer.answerId, isOwner(answer.by));
      // The press is given on to the repairer whose request is the pass's own, so a press again, or one replayed after a restart, starts nothing.
      if (committed && choice === REPAIR_ALL && pass !== undefined) {
        const pressed = await service.repair(task, pass.at, answer.answerId);
        if (pressed.kind === 'refused') needs.warn(`the small notes of ${task} were not repaired: ${pressed.why}`);
      }
      return 'applied';
    },
  };
}
