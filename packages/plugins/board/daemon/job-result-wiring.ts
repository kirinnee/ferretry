/** How the result of a job meets the board's ports (`lib/work/job-result-service.ts`, docs/board.md "A job's result reaches the owner"). */
import {
  type ApplyingAnswer,
  type AsksApiV2,
  ASK_STATES,
  isOwner,
  type ItemFact,
} from '@ferretry/core-asks/contract/v2';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId } from '../contract/index.ts';
import { AsksTaskAskReader } from './adapters/asks.ts';
import type { UnreviewedAsks } from './adapters/unreviewed-asks.ts';
import type { BoardDoor } from './board-door.ts';
import { effectiveAssignee, type TranscriptEvent } from './lib/board/index.ts';
import { type OwnItem, parseResultEntry } from './lib/work/job-result.ts';
import { CommitQuestions } from './lib/work/commit-question-service.ts';
import type { ShownItem } from './lib/work/one-commit-question.ts';
import { ResultService } from './lib/work/job-result-service.ts';
import { TinyDoneService } from './lib/work/tiny-done-service.ts';
import type { ItemApplied } from './lib/work/no-review-service.ts';
import {
  answeredCommit,
  COMMIT_IT,
  isBuiltBefore,
  isNotCommitted,
  LEAVE_IT,
  offersCommit,
} from './lib/work/not-committed.ts';
import type { RealChange } from './lib/work/real-change.ts';
import type { NoRoundsWhy, ReviewStanding } from './lib/work/review-gate.ts';
import type { WorkPorts } from './lib/work/stage-service.ts';

/** How much of a task's history is read: the ferret's done is a note among others. */
const HISTORY = 200;
/** The newest items of a ferret that are looked at, and the end of its chat that is read for its last words. */
const MAX_ITEMS = 50;
/** More pages of an item's versions than Asks keeps of them. */
const VERSION_PAGES = 10;
const TAIL = 40;
const GOT_IT = 'got-it';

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
  /** Whether a ferret can have an item of its own (the Agenda is on); absent: it can. */
  readonly itemsOn?: () => boolean;
  /** Whether the OWNER's own word on this task is "loop: yes"; absent: nobody decides that here. */
  readonly ownerAskedLoop?: (task: Task) => Promise<boolean>;
  /** Why no review can run for a task, read now from the folder and the runtimes (never from what the gate remembered while it was at work); `undefined`: one can, or nobody can say. */
  readonly whyNoRounds?: (task: Task) => Promise<NoRoundsWhy | undefined>;
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly tail: (ferret: string, limit: number) => Promise<readonly TranscriptEvent[]>;
  readonly find: Pick<AsksApiV2, 'find' | 'readAgenda' | 'child' | 'addFact' | 'changeFact' | 'standingItems'>;
  /** What git says was changed for a task in its ferret's folder. */
  readonly change?: (task: Task, from?: string) => Promise<RealChange>;
  /** The items the Board itself raised before it stopped doing so. */
  readonly asks: Pick<UnreviewedAsks, 'state'>;
  readonly door: Pick<BoardDoor, 'look' | 'hand' | 'begun'>;
  readonly above: (ferret: string) => Promise<readonly string[]>;
  /** What the owner has not read, on the tasks. */
  readonly unread: UnreadMarks;
  /** The open tasks a ferret holds, and the move to done of one whose result he has; absent: no task ends by itself here. */
  readonly tinyDone?: {
    readonly heldBy: (ferret: string) => Promise<readonly Pick<Task, 'id' | 'owner' | 'assignee'>[]>;
    readonly told: (task: Task, round: number) => Promise<void>;
    readonly outgrown: (id: TaskId) => Promise<boolean>;
    /** The tasks a watch runs on; `undefined`: nobody can say. */
    readonly watched: () => Promise<readonly string[]>;
  };
  /** The ferret that would not hear a word now, because it is stopped and the Board may not start it; `undefined`: it is heard. */
  readonly deaf?: (ferret: string) => Promise<{ readonly ferret: string; readonly byOwner: boolean } | undefined>;
  readonly warn: (message: string) => void;
}

export interface UnreadMarks {
  readonly tasks: () => Promise<readonly TaskId[]>;
  readonly put: (task: TaskId, line: string, toRead: string, key: string) => Promise<void>;
  readonly end: (task: TaskId, why: string) => Promise<void>;
  /** Ends each that says one of these lines and nothing else, and whose task is no longer among those it is true of. One that cannot be ended holds back no other; it rejects then. */
  readonly over: (
    mine: (line: string, task: TaskId) => boolean,
    still: Pick<ReadonlySet<string>, 'has'>,
    why: string,
  ) => Promise<void>;
}

/**
 * The newest items a ferret raised itself, open or not. One that is asked with another ferret's open one is open here: the owner is asked it there. Asks files an
 * item under the ferret that raised it and never under a task it names.
 */
export const ownItems =
  (find: ItemReads) =>
  async (ferret: string, task: TaskId): Promise<readonly OwnItem[]> =>
    await asItems(find, await raisedBy(find, ferret), [ferret], task);

/** The items that NAME a task in their links, raised by one of these ferrets and written since then. */
export const itemsNaming =
  (find: ItemReads) =>
  async (task: TaskId, ferrets: readonly string[], since: string): Promise<readonly OwnItem[]> => {
    const rows = (await Promise.all(ferrets.map(async ferret => await raisedBy(find, ferret)))).flat();
    return (await asItems(find, rows, ferrets, task)).filter(
      item => item.tasks.includes(task) && (item.written ?? item.at) >= since,
    );
  };

/** Items alone, for its topics would take their places on a page; and the open ones by themselves too: a ferret that raised many since may write a result into one it made long ago. */
const raisedBy = async (find: ItemReads, ferret: string): Promise<readonly ItemRow[]> => {
  const pages = await Promise.all(
    [['open' as const], [...ASK_STATES]].map(
      async state =>
        await find.find({ in: `ferret:${ferret}`, type: ['agenda'], state, sort: '-at', limit: MAX_ITEMS }),
    ),
  );
  const rows = new Map(pages.flatMap(page => page.rows).map(row => [row.id, row]));
  return [...rows.values()]
    .filter(row => row.raiser === ferret)
    .toSorted((one, other) => other.at.localeCompare(one.at));
};

/** The same reads, with each item read once: many tasks wait at one look, and their ferrets have the same items. */
const readOnce = (find: ItemReads): ItemReads => {
  const read = new Map<string, ReturnType<NonNullable<ItemReads['readAgenda']>>>();
  return {
    find: async query => await find.find(query),
    versions: async id => await find.versions(id),
    standingItems: async ferret => (await find.standingItems?.(ferret)) ?? [],
    readAgenda: async id => {
      const known = read.get(id) ?? find.readAgenda?.(id) ?? Promise.resolve(undefined);
      read.set(id, known);
      return await known;
    },
  };
};

type ItemReads = Pick<AsksApiV2, 'find' | 'readAgenda' | 'standingItems'> & {
  /** When each version of an item was written that Asks still has. */
  readonly versions: (id: ItemRow['id']) => Promise<readonly { readonly at: string }[]>;
};
type ItemRow = Awaited<ReturnType<AsksApiV2['find']>>['rows'][number];

const asItems = async (
  find: ItemReads,
  rows: readonly ItemRow[],
  ferrets: readonly string[],
  task: TaskId,
): Promise<readonly OwnItem[]> => {
  if (rows.length === 0) return [];
  const standing = new Set(
    (await Promise.all(ferrets.map(async each => (await find.standingItems?.(each)) ?? []))).flat(),
  );
  const items: OwnItem[] = [];
  for (const row of rows) {
    const read = await find.readAgenda?.(row.id);
    if (read === undefined) continue;
    const { title, premise, whereWeAre, context } = read.agenda;
    // A row says when the item was made. One that was rewritten since may have got the result of this task only then.
    const written =
      read.previous !== undefined && read.agenda.links.tasks.includes(task)
        ? (await find.versions(row.id)).reduce((last, { at }) => (at > last ? at : last), row.at)
        : undefined;
    items.push({
      id: row.id,
      words: [
        title,
        premise,
        whereWeAre,
        ...(read.page === undefined ? [context] : [read.page.need ?? '']),
        // What stands over the tabs is said to the owner too; the premise and where it stands are often two of these cards.
        ...(read.page?.overview ?? []).flatMap(({ text }) => (text === premise || text === whereWeAre ? [] : [text])),
      ].join('\n'),
      ...answeredCommit(read.agenda.rounds.at(-1)),
      offersCommit: offersCommit(
        read.agenda.rounds.flatMap(({ action }) =>
          action.type === 'choice' ? action.options.map(option => option.label) : [],
        ),
      ),
      tasks: read.agenda.links.tasks,
      ...(row.raiser === undefined ? {} : { by: row.raiser }),
      at: row.at,
      ...(written === undefined ? {} : { written }),
      open: row.state === 'open' || standing.has(row.id),
      gotIt: read.agenda.rounds.at(-1)?.action.type === GOT_IT,
    });
  }
  return items;
};

/**
 * The tasks an open question names: by an item's links or its tabs, or by a request about it, as the Board's own "Needs you" reads them. EVERY
 * question counts, also one he put on Later or wrote back on; a plain Got it is none. A read that fails throws: the tasks then stay where they are.
 */
export const askedAbout =
  (asks: ConstructorParameters<typeof AsksTaskAskReader>[0]) => async (): Promise<ReadonlySet<TaskId>> =>
    new Set((await new AsksTaskAskReader(asks).mentioned()).map(question => question.cardId));

export function resultWiring(needs: ResultNeeds) {
  const holderOf = (task: Task): string => task.assignee ?? task.owner;
  const reads: ItemReads = {
    find: async query => await needs.find.find(query),
    readAgenda: async id => await needs.find.readAgenda?.(id),
    standingItems: async ferret => (await needs.find.standingItems?.(ferret)) ?? [],
    versions: async id => {
      // The oldest come first, and a ferret that writes everything into its one item has several pages of them.
      const rows: { readonly at: string }[] = [];
      let from: { readonly cursor?: string } = {};
      for (let pages = 0; pages < VERSION_PAGES; pages += 1) {
        const page: { readonly rows: readonly { readonly at: string }[]; readonly next?: string | null | undefined } =
          await needs.find.child(id, 'versions', { limit: MAX_ITEMS, ...from });
        rows.push(...page.rows);
        if (page.next == null) break;
        from = { cursor: page.next };
      }
      return rows;
    },
  };
  const own = ownItems(reads);
  /** The items of the ferrets above, as this look has read them. */
  let naming = itemsNaming(readOnce(reads));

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

  /** The open items a ferret raised, the oldest first. One that is asked with another ferret's is not among them: no fact is put on that one. */
  const shown = async (ferret: string): Promise<readonly ShownItem[]> => {
    const { rows } = await reads.find({
      ...{ in: `ferret:${ferret}`, type: ['agenda'], state: 'open', sort: '-at', limit: MAX_ITEMS },
    });
    const items: ShownItem[] = [];
    for (const row of rows.toReversed()) {
      const read = row.raiser === ferret ? await reads.readAgenda?.(row.id) : undefined;
      if (read === undefined || read.joinedInto !== undefined) continue;
      const { title, whereWeAre, rounds, links } = read.agenda;
      items.push({
        ...{ id: row.id, by: ferret, title, now: whereWeAre },
        ...{ action: rounds.at(-1)?.action, tasks: links.tasks },
      });
    }
    return items;
  };

  const addFact = async (by: string, item: string, fact: ItemFact, key: string): Promise<boolean> =>
    (await needs.find.addFact?.(item as never, fact, { by, requestId: `board.fact.${key}` })) ?? false;

  const { change: gitSays } = needs;
  const questions =
    gitSays === undefined
      ? undefined
      : new CommitQuestions({
          ...{ open: shown, above: needs.above, addFact, working, now: needs.now, warn: needs.warn },
          get: async id => await needs.store.get(id, { tail: HISTORY }),
          change: async task => await gitSays(task),
          pressed: async item =>
            answeredCommit((await reads.readAgenda?.(item as never))?.agenda.rounds.at(-1)).answered,
          changeFact: async (by, item, change, key) =>
            (await needs.find.changeFact?.(item as never, change, { by, requestId: `board.fact.${key}` })) ?? false,
        });

  const service = new ResultService({
    get: async id => await needs.store.get(id, { tail: HISTORY }),
    finished: async () => await needs.store.workAt(['built', 'proven', 'done']),
    now: needs.now,
    withoutLoop: async task => (await needs.withoutLoop?.(task)) ?? false,
    ...(needs.loopsOff === undefined ? {} : { loopsOff: needs.loopsOff }),
    ...(needs.itemsOn === undefined ? {} : { itemsOn: needs.itemsOn }),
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
    above: needs.above,
    road: {
      look: async words => await needs.door.look('result', words),
      hand: async word => await needs.door.hand('said', word),
      begun: needs.door.begun,
    },
    unread: {
      ...needs.unread,
      tasks: async () =>
        (
          await Promise.all((await needs.unread.tasks()).map(async id => await needs.store.get(id, { tail: HISTORY })))
        ).filter(task => task !== undefined),
    },
    lastWords: async ferret => {
      const last = (await needs.tail(ferret, TAIL)).findLast(
        event => event.kind === 'message' && event.role === 'assistant' && event.text.trim() !== '',
      );
      return last?.kind === 'message' ? last.text : undefined;
    },
    items: {
      own,
      naming: async (...asked) => await naming(...asked),
      known: async entry => (await needs.asks.state(entry)) !== 'none',
      addFact,
      onlyTask: async (ferret, task) =>
        needs.tinyDone !== undefined && (await heldBy(ferret)).every(held => held === task),
      shared: async (...asked) => (await questions?.shared(...asked)) ?? false,
    },
    warn: needs.warn,
  });

  const { tinyDone, change } = needs;
  const tiny =
    tinyDone === undefined || change === undefined
      ? undefined
      : new TinyDoneService({
          ...{ now: needs.now, own, change, warn: needs.warn, told: tinyDone.told, watched: tinyDone.watched },
          outgrown: tinyDone.outgrown,
          get: async id => await needs.store.get(id, { tail: HISTORY }),
          atWork: async () => await needs.store.workAt(['work', 'stalled']),
          heldBy,
          working,
          sayNotCommitted: async (...asked) => await service.askCommit(...asked),
        });

  return {
    /** What a ferret reads beside a message while an item of its asks about a commit. */
    besideMessage: async (ferret: string): Promise<string | undefined> => await questions?.beside(ferret),
    moved: service.moved.bind(service),
    turnEnded: async (ferret: string): Promise<void> => {
      questions?.turnEnded(ferret);
      await service.turnEnded(ferret);
      await tiny?.turnEnded(ferret);
    },
    /** What just ended is told in the same tick: the tasks first, then their results. */
    tidy: async (): Promise<void> => {
      naming = itemsNaming(readOnce(reads));
      // What is committed or left is no question any more, before anything is asked about a commit.
      await questions?.tidy();
      await tiny?.tidy();
      await service.tidy();
    },
    /** An answer to a result item; `undefined` when the entry is another's. */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<ItemApplied | undefined> => {
      const task = parseResultEntry(entry);
      if (task === undefined) return undefined;
      const { effect, text, choice } = answer.answer;
      if (effect === 'choose') {
        if (!isOwner(answer.by)) return { refused: 'only the owner answers this', kind: 'final' };
        if (choice !== COMMIT_IT && choice !== LEAVE_IT)
          return { refused: 'that is not one of the answers this question offers', kind: 'final' };
        if (choice === COMMIT_IT) {
          // Said before the press is recorded, so the item stays. With words it is recorded all the same: a refused press would lose them.
          if (!committed && text === undefined) return (await notHeard(task)) ?? 'applied';
          if (committed) await service.commit(task, text, answer);
          return 'applied';
        }
      }
      if (committed && effect !== 'dismiss' && text !== undefined) await service.wrote(task, text, answer);
      return 'applied';
    },
  };
}
