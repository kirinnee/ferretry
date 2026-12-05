import type { AskAnswer, AskDraft, AskId, AsksApi, AskSummary } from '@ferretry/core-asks/contract';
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

/**
 * The `task` source's obligations in Asks (#1552: the agenda asks, the task shows). `raise` is idempotent by
 * `(source, entry)`; `open` THROWS when Asks cannot be read, because "not asking" would let a second ask through.
 */
export class AsksTaskObligations implements TaskObligations {
  constructor(private readonly asks: Pick<AsksApi, 'raise' | 'open' | 'close' | 'answers'>) {}

  async raise(draft: AskDraft, options?: { readonly checked: true }): Promise<boolean> {
    // Each look below opens every agenda; a caller that has just read both skips them (Asks' raise is idempotent by entry).
    if (options?.checked !== true) {
      const entry = draft.entry as EntryId;
      const known = await this.asks.open({ source: TASK_SOURCE, entry });
      if (known.some(ask => ask.state !== 'closed')) return false;
      if ((await this.asks.answers({ source: TASK_SOURCE, entry })).length > 0) return false;
    }
    await this.asks.raise(draft);
    return true;
  }

  async withdraw(entry: string, reason: 'withdrawn' | 'superseded'): Promise<void> {
    for (const ask of await this.asks.open({ source: TASK_SOURCE, entry: entry as EntryId, state: 'open' }))
      await this.asks.close({ ferret: ask.ferret ?? '', id: ask.id }, reason, entry as EntryId);
  }

  async open(task?: TaskId): Promise<readonly OpenTaskAskEntry[]> {
    const open = await this.asks.open({ source: TASK_SOURCE, state: 'open' });
    return open.flatMap(ask => {
      const taskId = taskOf(ask.entry);
      if (taskId === undefined || (task !== undefined && taskId !== task)) return [];
      return [{ entry: ask.entry, ask: ask.id, ferret: ask.ferret ?? '', cardId: taskId }];
    });
  }

  async answered(task: TaskId): Promise<ReadonlySet<string>> {
    return (await this.answeredAll()).get(task) ?? new Set();
  }

  async openAll(): Promise<ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>> {
    const byTask = new Map<TaskId, OpenTaskAskEntry[]>();
    for (const entry of await this.open()) byTask.set(entry.cardId, [...(byTask.get(entry.cardId) ?? []), entry]);
    return byTask;
  }

  async answeredAll(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>> {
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
