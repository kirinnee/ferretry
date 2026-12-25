/** How the one result item of a job meets the board's ports (`lib/work/job-result-service.ts`, docs/board.md "A job ends on one result item"). */
import { type ApplyingAnswer, type AsksApiV2, ASK_STATES } from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { ResultRepairTaker, Task, TaskId } from '../contract/index.ts';
import type { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import type { AlertAbout, TranscriptEvent } from './lib/board/index.ts';
import { GOT_IT, type OwnItem, parsePassEntry, REPAIR_ALL, resultPresses, resultWords } from './lib/work/job-result.ts';
import { ResultService } from './lib/work/job-result-service.ts';
import type { ItemApplied } from './lib/work/no-review-service.ts';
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
  /** Whether the OWNER's own word on this task is "loop: yes"; absent: nobody decides that here. */
  readonly ownerAskedLoop?: (task: Task) => Promise<boolean>;
  /** Why no review can run for a task, read now from the folder and the runtimes (never from what the gate remembered while it was at work); `undefined`: one can, or nobody can say. */
  readonly whyNoRounds?: (task: Task) => Promise<NoRoundsWhy | undefined>;
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly find: Pick<AsksApiV2, 'find' | 'readAgenda'>;
  readonly asks: Pick<UnreviewedAsks, 'raise' | 'state' | 'raisedSince'>;
  /** Whoever repairs the small notes of a loop's result NOW (Loops, through `board.result-repair`); nobody: the press is not offered. */
  readonly repairer?: () => ResultRepairTaker | undefined;
  /** A note on the task's own page (its history): where a press that came to nothing says why. */
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  readonly topicOf: (task: Task) => Promise<string>;
  readonly tell: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<void>;
  readonly warn: (message: string) => void;
}

export function resultWiring(needs: ResultNeeds) {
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
      items.push({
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

  const service = new ResultService({
    get: async id => await needs.store.get(id, { tail: HISTORY }),
    finished: async () => await needs.store.workAt(['built', 'proven', 'done']),
    now: needs.now,
    withoutLoop: async task => (await needs.withoutLoop?.(task)) ?? false,
    // He asked for a loop and none can run (one runtime, no git): the item says that, not only "Finished without a loop.".
    askedLoopNone: async task => {
      if (!((await needs.ownerAskedLoop?.(task)) ?? false)) return undefined;
      return await needs.whyNoRounds?.(task);
    },
    reviewed: async task => {
      const standing = await needs.standing(task);
      return standing.kind === 'passed' && standing.specVersion === task.work.spec?.version;
    },
    nameOf: async ferret => (await known(ferret))?.name ?? ferret,
    working: async ferret => {
      const state = (await known(ferret))?.state;
      return state === 'working' || state === 'starting';
    },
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
      raisedSince: async (prefix, since) => await needs.asks.raisedSince(prefix, since),
      raise: async (entry, record, task) =>
        await needs.asks.raise(entry, {
          task: record.task,
          topic: await needs.topicOf(task),
          about: 'Done',
          ...resultWords(record),
          whereWeAre: `${inWords(record.task)} is finished.`,
          presses: resultPresses(record, needs.repairer?.() !== undefined),
          recommended: GOT_IT,
          why: 'It only wants to be read.',
          after: 'Got it puts this away. Write here if something is not right: its ferret reads it.',
        }),
    },
    tell: async (task, text, key) =>
      await needs.tell(task.assignee ?? task.owner, text, key, { task: task.id, start: true }),
    warn: needs.warn,
  });

  return {
    moved: service.moved.bind(service),
    /** The loop passed a task and hands in its result: raised at once, once (`work.loopResult`). */
    handIn: service.handIn.bind(service),
    turnEnded: service.turnEnded.bind(service),
    tidy: service.tidy.bind(service),
    /** An answer to a result item; `undefined` when the entry is another's. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const pass = parsePassEntry(entry);
      if (pass === undefined) return undefined;
      const { task, at } = pass;
      const { effect, text, choice } = answer.answer;
      // Asked BEFORE the answer is recorded: refused now, the item stays open and the press can be made again. Recorded, it would be gone.
      if (!committed && choice === REPAIR_ALL && needs.repairer?.() === undefined)
        return {
          refused:
            'nobody repairs small notes on this machine now, so nothing was started: the item stays, press again later',
          kind: 'transient',
        };
      if (committed && effect !== 'dismiss' && text !== undefined) await service.wrote(task, text, answer.answerId);
      // The press is given on to the repairer whose request is the pass's own, so a press again, or one replayed after a restart, starts nothing.
      if (committed && choice === REPAIR_ALL) {
        const pressed = await service.repair(task, at, answer.answerId);
        if (pressed.kind === 'refused') needs.warn(`the small notes of ${task} were not repaired: ${pressed.why}`);
      }
      return 'applied';
    },
  };
}
