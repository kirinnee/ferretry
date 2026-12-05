import type { AskAnswer, AskDraft, AskId, AsksApi, AskSummary } from '@ferretry/core-asks/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { type TaskId, parseGateReference } from '../../contract/index.ts';
import type {
  AnsweredAsk,
  AskThread,
  BoardOptIn,
  BoardThreads,
  TaskObligations,
  TaskAskReader,
  GateAnswer,
  OpenTaskAsk,
  OpenTaskAskEntry,
} from '../lib/board/index.ts';

/** The Asks source this plugin registers: a task's gate entry is an obligation `{ source: 'card', ref, entry }`. */
export const TASK_SOURCE = 'card' as SourceKey;

const taskOf = (entry: string): TaskId | undefined => parseGateReference(entry)?.cardId as TaskId | undefined;

/** What one ferret's ledger holds of the `task` source: its open gate asks and the gate entries answered on it. */
interface TaskAsksOf {
  readonly open: readonly OpenTaskAskEntry[];
  readonly answered: ReadonlySet<string>;
}

interface LedgerSlice {
  readonly open: readonly OpenTaskAskEntry[];
  readonly answered: readonly string[];
}

/**
 * The `task` source's asks in Asks, kept per ferret ledger so one task's look costs that task's own asks, never a walk
 * of every agenda (8,400 tasks over 400 agendas: ~400 ms per task write, all of it those two walks).
 *
 * The first look reads every ledger once. After that a look reads nothing unless a ledger is DIRTY: marked by
 * {@link changed} (Asks said that ledger changed: `asks.changed`, `asks.answered`) or by this adapter's own raise and
 * withdraw, and then ONLY that ledger is read again. A mark that arrives while a ledger is being read keeps it dirty, so
 * a read that began before a change is never kept as the answer after it. A read that fails throws, and the ledger stays
 * dirty: "not asking" would let a second ask through.
 */
export class TaskAskIndex {
  private readonly slices = new Map<string, LedgerSlice>();
  private readonly byTask = new Map<TaskId, Map<string, LedgerSlice>>();
  private readonly dirty = new Set<string>();
  /** Bumped by each mark of a ledger, so a read that began before the mark is dropped. */
  private readonly marks = new Map<string, number>();
  private readonly reading = new Map<string, { readonly mark: number; readonly done: Promise<void> }>();
  /** Bumped by each full read, so a ledger read that began before it is dropped. */
  private epoch = 0;
  private built: Promise<void> | undefined;

  constructor(private readonly asks: Pick<AsksApi, 'open' | 'answers'>) {}

  /** Asks changed this ledger: it is read again at the next look. */
  changed(ferret: string): void {
    this.dirty.add(ferret);
    this.marks.set(ferret, (this.marks.get(ferret) ?? 0) + 1);
  }

  /** The open gate asks and answered gate entries of one task, as Asks holds them now. */
  async of(task: TaskId): Promise<TaskAsksOf> {
    await this.current();
    return this.view(task);
  }

  /**
   * Every task's asks. `fresh` first reads EVERY ledger again (the sweep's own look: it also puts right what an event
   * never said); without it only the dirty ledgers are read.
   */
  async all(fresh: boolean): Promise<ReadonlyMap<TaskId, TaskAsksOf>> {
    if (fresh) await this.rebuild();
    else await this.current();
    return new Map([...this.byTask.keys()].map(task => [task, this.view(task)] as const));
  }

  private view(task: TaskId): TaskAsksOf {
    const open: OpenTaskAskEntry[] = [];
    const answered = new Set<string>();
    for (const slice of this.byTask.get(task)?.values() ?? []) {
      open.push(...slice.open);
      for (const entry of slice.answered) answered.add(entry);
    }
    return { open, answered };
  }

  /** The ledgers are current: built once, then only the dirty ones read again. */
  private async current(): Promise<void> {
    this.built ??= this.build().catch((error: unknown) => {
      this.built = undefined;
      throw error;
    });
    await this.built;
    while (this.dirty.size > 0) await Promise.all([...this.dirty].map(async ferret => await this.refresh(ferret)));
  }

  private async rebuild(): Promise<void> {
    await this.built?.catch(() => undefined);
    this.built = undefined;
    await this.current();
  }

  private async build(): Promise<void> {
    this.epoch += 1;
    this.dirty.clear();
    const marked = new Map(this.marks);
    const [open, answers] = await Promise.all([
      this.asks.open({ source: TASK_SOURCE, state: 'open' }),
      this.asks.answers({ source: TASK_SOURCE }),
    ]);
    const grouped = new Map<string, { open: OpenTaskAskEntry[]; answered: string[] }>();
    const of = (ferret: string) => {
      const found = grouped.get(ferret) ?? { open: [], answered: [] };
      grouped.set(ferret, found);
      return found;
    };
    for (const ask of open) {
      const cardId = taskOf(ask.entry);
      if (cardId !== undefined)
        of(ask.ferret ?? '').open.push({ entry: ask.entry, ask: ask.id, ferret: ask.ferret ?? '', cardId });
    }
    for (const answer of answers) if (taskOf(answer.entry) !== undefined) of(answer.ferret).answered.push(answer.entry);
    for (const ferret of [...this.slices.keys()]) this.put(ferret, { open: [], answered: [] });
    for (const [ferret, slice] of grouped) this.put(ferret, slice);
    // A ledger marked while this read ran may have changed after it was read: it stays dirty.
    for (const [ferret, mark] of this.marks) if (mark !== (marked.get(ferret) ?? 0)) this.dirty.add(ferret);
  }

  private async refresh(ferret: string): Promise<void> {
    const mark = this.marks.get(ferret) ?? 0;
    const running = this.reading.get(ferret);
    if (running?.mark === mark) return await running.done;
    const epoch = this.epoch;
    const done = (async () => {
      const [open, answers] = await Promise.all([
        this.asks.open({ source: TASK_SOURCE, state: 'open', ferret: ferret as FerretId }),
        this.asks.answers({ source: TASK_SOURCE, ferret: ferret as FerretId }),
      ]);
      if (epoch !== this.epoch || (this.marks.get(ferret) ?? 0) !== mark) return;
      this.put(ferret, {
        open: open.flatMap(ask => {
          const cardId = taskOf(ask.entry);
          return cardId === undefined || ask.ferret !== ferret
            ? []
            : [{ entry: ask.entry, ask: ask.id, ferret, cardId }];
        }),
        answered: answers
          .filter(answer => answer.ferret === ferret && taskOf(answer.entry) !== undefined)
          .map(answer => answer.entry),
      });
      this.dirty.delete(ferret);
    })();
    this.reading.set(ferret, { mark, done });
    try {
      await done;
    } finally {
      if (this.reading.get(ferret)?.done === done) this.reading.delete(ferret);
    }
  }

  /** Replaces one ledger's slice, and the per-task view of it. */
  private put(ferret: string, slice: LedgerSlice): void {
    for (const entry of this.slices.get(ferret)?.open ?? []) this.drop(entry.cardId, ferret);
    for (const entry of this.slices.get(ferret)?.answered ?? []) this.drop(taskOf(entry), ferret);
    if (slice.open.length === 0 && slice.answered.length === 0) {
      this.slices.delete(ferret);
      return;
    }
    this.slices.set(ferret, slice);
    const tasks = new Map<TaskId, { open: OpenTaskAskEntry[]; answered: string[] }>();
    const of = (task: TaskId) => {
      const found = tasks.get(task) ?? { open: [], answered: [] };
      tasks.set(task, found);
      return found;
    };
    for (const entry of slice.open) of(entry.cardId).open.push(entry);
    for (const entry of slice.answered) {
      const task = taskOf(entry);
      if (task !== undefined) of(task).answered.push(entry);
    }
    for (const [task, part] of tasks) {
      const held = this.byTask.get(task) ?? new Map<string, LedgerSlice>();
      held.set(ferret, part);
      this.byTask.set(task, held);
    }
  }

  private drop(task: TaskId | undefined, ferret: string): void {
    if (task === undefined) return;
    const held = this.byTask.get(task);
    held?.delete(ferret);
    if (held?.size === 0) this.byTask.delete(task);
  }
}

/**
 * The `task` source's obligations in Asks (#1552: the agenda asks, the task shows). `raise` is idempotent by
 * `(source, entry)`; `open` THROWS when Asks cannot be read, because "not asking" would let a second ask through.
 *
 * With an `index` (the daemon's: it is told every Asks change) a look at one task reads only the ledgers that changed;
 * without one every look reads every agenda.
 */
export class AsksTaskObligations implements TaskObligations {
  constructor(
    private readonly asks: Pick<AsksApi, 'raise' | 'open' | 'close' | 'answers'>,
    private readonly index?: TaskAskIndex,
  ) {}

  async raise(draft: AskDraft, options?: { readonly checked: true }): Promise<boolean> {
    // Each look below opens every agenda; a caller that has just read both skips them (Asks' raise is idempotent by entry).
    if (options?.checked !== true) {
      const entry = draft.entry as EntryId;
      const task = taskOf(entry);
      if (this.index !== undefined && task !== undefined) {
        const own = await this.index.of(task);
        if (own.open.some(ask => ask.entry === entry) || own.answered.has(entry)) return false;
      } else {
        const known = await this.asks.open({ source: TASK_SOURCE, entry });
        if (known.some(ask => ask.state !== 'closed')) return false;
        if ((await this.asks.answers({ source: TASK_SOURCE, entry })).length > 0) return false;
      }
    }
    const raised = await this.asks.raise(draft);
    this.index?.changed(raised.ferret);
    return true;
  }

  async withdraw(entry: string, reason: 'withdrawn' | 'superseded'): Promise<void> {
    const task = taskOf(entry);
    const open =
      this.index !== undefined && task !== undefined
        ? (await this.index.of(task)).open.filter(ask => ask.entry === entry)
        : (await this.asks.open({ source: TASK_SOURCE, entry: entry as EntryId, state: 'open' })).map(ask => ({
            ask: ask.id,
            ferret: ask.ferret ?? '',
          }));
    for (const { ferret, ask } of open) {
      await this.asks.close({ ferret, id: ask as AskId }, reason, entry as EntryId);
      this.index?.changed(ferret);
    }
  }

  async open(task?: TaskId): Promise<readonly OpenTaskAskEntry[]> {
    if (this.index !== undefined)
      return task === undefined
        ? [...(await this.index.all(false)).values()].flatMap(own => own.open)
        : (await this.index.of(task)).open;
    const open = await this.asks.open({ source: TASK_SOURCE, state: 'open' });
    return open.flatMap(ask => {
      const taskId = taskOf(ask.entry);
      if (taskId === undefined || (task !== undefined && taskId !== task)) return [];
      return [{ entry: ask.entry, ask: ask.id, ferret: ask.ferret ?? '', cardId: taskId }];
    });
  }

  async answered(task: TaskId): Promise<ReadonlySet<string>> {
    if (this.index !== undefined) return (await this.index.of(task)).answered;
    return (await this.answeredAll()).get(task) ?? new Set();
  }

  /** With an index this is the one look that reads every ledger again; the `answeredAll` that follows it uses that read. */
  async openAll(): Promise<ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>> {
    if (this.index !== undefined) {
      const byTask = new Map<TaskId, readonly OpenTaskAskEntry[]>();
      for (const [task, own] of await this.index.all(true)) if (own.open.length > 0) byTask.set(task, own.open);
      return byTask;
    }
    const byTask = new Map<TaskId, OpenTaskAskEntry[]>();
    for (const entry of await this.open()) byTask.set(entry.cardId, [...(byTask.get(entry.cardId) ?? []), entry]);
    return byTask;
  }

  async answeredAll(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>> {
    if (this.index !== undefined) {
      const byTask = new Map<TaskId, ReadonlySet<string>>();
      for (const [task, own] of await this.index.all(false)) if (own.answered.size > 0) byTask.set(task, own.answered);
      return byTask;
    }
    const byTask = new Map<TaskId, Set<string>>();
    for (const answer of await this.asks.answers({ source: TASK_SOURCE })) {
      const taskId = taskOf(answer.entry);
      if (taskId === undefined) continue;
      byTask.set(taskId, (byTask.get(taskId) ?? new Set<string>()).add(answer.entry));
    }
    return byTask;
  }
}

/**
 * What a task carries in Asks: every open gate ask of the `task` source, with the card its entry names, in ONE read
 * (`AsksApi.open`); and every open ask a ferret raised about a task, read from the boards' agenda items that name it
 * (`AsksApi.snapshots`, the link `fy agenda ls` shows as `&F9`).
 */
export class AsksTaskAskReader implements TaskAskReader {
  constructor(private readonly asks: Pick<AsksApi, 'open' | 'snapshots'>) {}

  async mentioned(): Promise<readonly OpenTaskAsk[]> {
    const boards = await this.asks.snapshots();
    return boards.flatMap(board =>
      board.items.flatMap(item => {
        if (item.raisedBy !== 'agent' || item.notice === true) return [];
        const named = [
          ...(item.task === undefined || item.task === null ? [] : [item.task]),
          ...(item.relatedTasks ?? []),
        ];
        return [...new Set(named.map(task => task.id))].map(taskId => ({
          ferret: board.sessionId,
          id: item.id,
          cardId: taskId as TaskId,
        }));
      }),
    );
  }

  async open(): Promise<readonly OpenTaskAsk[]> {
    const open = await this.asks.open({ source: TASK_SOURCE, state: 'open' });
    return open.flatMap(ask => {
      const taskId = taskOf(ask.entry);
      if (taskId === undefined || ask.ferret === undefined) return [];
      return [{ ferret: ask.ferret, id: ask.id, cardId: taskId, notice: ask.kind === 'notice' }];
    });
  }
}

/** The labels a kind of ask offers when it does not list them: a yes/no asks exactly Yes and No. */
const labelsOf = (ask: AskSummary): readonly string[] => (ask.kind === 'yesno' ? ['Yes', 'No'] : []);

/**
 * What the opt-in rule reads of an answered ask: who raised it, what it asked, and how it was answered. The summary
 * does not carry a choice's own labels (GAP), so only a yes/no reads as one.
 */
const answeredAsk = (ask: AskSummary, answer: AskAnswer | undefined): AnsweredAsk => ({
  raisedBy: ask.raisedBy.kind,
  ...(ask.raisedBy.kind === 'ferret' ? { raisedByFerret: ask.raisedBy.ferret } : {}),
  subject: ask.subject,
  options: labelsOf(ask),
  ...(answer === undefined
    ? {}
    : { answer: { by: 'owner' as const, ...(answer.choice === undefined ? {} : { choice: answer.choice }) } }),
});

export class AsksOptIn {
  constructor(private readonly asks: Pick<AsksApi, 'get' | 'answers'>) {}

  async answered(ferret: string, id: string): Promise<AnsweredAsk | undefined> {
    const ask = await this.asks.get({ ferret, id: id as AskId });
    if (ask === undefined || ask.state === 'open') return undefined;
    const answers = await this.asks.answers({ source: ask.source, entry: ask.entry });
    return answeredAsk(
      ask,
      answers.find(answer => answer.ask === ask.id),
    );
  }

  /** Composes the switch/name half (from the lanes) with the answered-ask half (from Asks). */
  with(board: Pick<BoardOptIn, 'isOn' | 'nameOf'>): BoardOptIn {
    return {
      isOn: async project => await board.isOn(project),
      nameOf: async project => await board.nameOf(project),
      answered: async (ferret, id) => await this.answered(ferret, id),
    };
  }
}

/**
 * The asks a task may be made to carry out (`fy task new --thread`). Asks has no way to link an ask to a task, so a
 * thread reads as open and unlinked and the link is refused in words (GAP: an Asks link would close it).
 */
export class AsksThreads implements BoardThreads {
  constructor(private readonly asks: Pick<AsksApi, 'get'>) {}

  async open(ferret: string, id: string): Promise<AskThread | undefined> {
    const ask = await this.asks.get({ ferret, id: id as AskId });
    if (ask === undefined || ask.state !== 'open') return undefined;
    return {
      raisedBy: ask.raisedBy.kind,
      ...(ask.raisedBy.kind === 'ferret' ? { raisedByFerret: ask.raisedBy.ferret } : {}),
      gate: ask.source === TASK_SOURCE,
      notice: ask.kind === 'notice',
      card: null,
    };
  }

  async link(): Promise<{ readonly ok: false; readonly message: string }> {
    return {
      ok: false,
      message: 'an ask cannot be linked to a task on this daemon yet; make the task without --thread',
    };
  }
}

/**
 * Shapes one answer Asks recorded for the gate (`GateItems.answer`). Answering is owner-only in Asks (a device or the
 * host), so `human` is always true; the host's own answer is recorded as the admin token, as it always was. `undefined`
 * when its ask can no longer be read.
 */
export const gateAnswerOf = async (asks: Pick<AsksApi, 'get'>, answer: AskAnswer): Promise<GateAnswer | undefined> => {
  const ask = await asks.get({ ferret: answer.ferret, id: answer.ask });
  if (ask === undefined) return undefined;
  return {
    answerId: answer.id,
    ask: { ferret: answer.ferret, id: answer.ask },
    entry: answer.entry,
    ...(answer.choice === undefined ? {} : { choice: answer.choice }),
    ...(answer.text === undefined ? {} : { text: answer.text }),
    human: answer.by.kind === 'host' || answer.by.kind === 'device',
    caller: answer.by.kind === 'host' ? { kind: 'owner', via: 'admin-token' } : { kind: 'owner' },
  };
};
