import { createHash } from 'node:crypto';
import {
  type ApplyingAnswer,
  AnswerInputSchema,
  type AskFull,
  type AskId,
  AskIdSchema,
  type AskRow,
  type AskState,
  type AsksApiV2,
  isOwner,
} from '@ferretry/core-asks/contract/v2';
import { type TaskId, parseGateReference } from '../../contract/index.ts';
import type {
  AnsweredAsk,
  AskThread,
  BoardOptIn,
  BoardThreads,
  GateAnswer,
  GateAskDraft,
  OpenTaskAsk,
  OpenTaskAskEntry,
  TaskAskReader,
  TaskObligations,
} from '../lib/board/index.ts';

/** The ask states that are over for good (a withdrawn gate is `dismissed`; an old one is `archived`). */
const CLOSED: readonly AskState[] = ['dismissed', 'archived'];
const EVERY_STATE: readonly AskState[] = ['open', 'answered', ...CLOSED];

/** The walk over a gate's generations is bounded: each one needs a withdraw, so a few hundred is a loop, not a board. */
const MAX_GENERATIONS = 256;

/**
 * A gate asked again after it was withdrawn is `key:r2`, `key:r3`…: a plain raise key names ONE ask for life. A gate whose
 * answer the board gave up applying is asked again as `key:retry1`, `key:retry2`…
 */
const GENERATION = /(?::r[1-9][0-9]*)?(?::retry[1-9][0-9]*)?$/u;
/** An answer the board could not apply is asked again under `<key>:retry<n>`: a few, never a loop. */
const MAX_RETRY_ASKS = 16;
/** Every raise key the board makes starts with its plugin id; the board reads and closes only keys in its own namespace. */
const BOARD_KEY_NAMESPACE = 'board.';
/**
 * The owner acts the answers feed lists that mean something for a gate: a chosen option (`choose`) or the owner's own
 * words (`clarify`). A dismissal, a done or an approve is never the words of an answer, so it moves no task.
 */
export const isGateEffect = (effect: string): boolean => effect === 'choose' || effect === 'clarify';
export const isBoardKey = (key: string): boolean => key.startsWith(BOARD_KEY_NAMESPACE);
/** The raise key of an entry (a gate's `gate:…`, a lane proposal's `lanes:…`): `board.<entry>`. */
export const boardKeyOf = (entry: string): string => `${BOARD_KEY_NAMESPACE}${entry}`;
const keyOf = (entry: string, generation: number): string =>
  boardKeyOf(generation === 1 ? entry : `${entry}:r${String(generation)}`);
/** The entry (`gate:<card>:<lane>:<n>`) a raise key names, whatever generation it is; empty for a key that is not the board's. */
export const entryOfKey = (key: string): string =>
  isBoardKey(key) ? key.slice(BOARD_KEY_NAMESPACE.length).replace(GENERATION, '') : '';

/** A request id that is the same for the same act: a retry is a replay, never a second ask. Fixed width, within the id alphabet. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/** Every row of a Find, page by page. */
export const allRows = async (
  asks: Pick<AsksApiV2, 'find'>,
  query: Parameters<AsksApiV2['find']>[0],
): Promise<AskRow[]> => {
  const rows: AskRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await asks.find({ ...query, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...page.rows);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return rows;
};

const raisedByOf = (row: Pick<AskRow, 'raisedBy'>): 'ferret' | 'daemon' | 'owner' =>
  row.raisedBy === 'agent' ? 'ferret' : row.raisedBy === 'human' ? 'owner' : 'daemon';

const askIdOf = (id: string): AskId | undefined => {
  const parsed = AskIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The gate asks of the board in Asks (#1552: the agenda asks, the task shows). A gate is ONE ask per entry into the lane:
 * its raise key is the entry (`gate:<card>:<lane>:<n>`), so raising it again is the same ask. It is ABOUT its task, so a
 * look at one task is one indexed Find (`in: task:F12`), never a walk of every agenda; `open` THROWS when Asks cannot be
 * read, because "not asking" would let a second ask through.
 *
 * A gate withdrawn and then due again (a blocked try-it task, unblocked) is asked once more under the next generation of
 * its key, so a plain key (one ask for life) never leaves the owner unasked.
 */
export class AsksTaskObligations implements TaskObligations {
  /** An ask's raise key, which never changes: `show` is paid once per ask. */
  private readonly keys = new Map<string, string | undefined>();

  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'>,
    /** The gate entries the owner has answered, by task: read from the answers feed (`AnswerFeed`), not from every answered ask. */
    private readonly answeredFeed: () => Promise<ReadonlyMap<TaskId, ReadonlySet<string>>>,
  ) {}

  /** Where an entry stands: asked (open or answered), or free to ask under `generation`. */
  private async stand(
    entry: string,
  ): Promise<
    | { readonly state: 'open' | 'answered'; readonly row: AskRow; readonly generation: number }
    | { readonly state: 'none'; readonly generation: number }
  > {
    for (let generation = 1; generation <= MAX_GENERATIONS; generation += 1) {
      const found = await this.asks.find({ key: keyOf(entry, generation), state: [...EVERY_STATE], limit: 1 });
      const row = found.rows[0];
      if (row === undefined) return { state: 'none', generation };
      if (row.state === 'answered') return await this.answeredStand(entry, generation, row);
      if (row.state === 'open') return { state: 'open', row, generation };
    }
    throw new Error(`the gate ${entry} was asked and withdrawn ${String(MAX_GENERATIONS)} times`);
  }

  /** An answered gate stands answered, unless the owner was asked again after the board gave up on their answer: then it waits. */
  private async answeredStand(entry: string, generation: number, row: AskRow) {
    for (let again = 1; again <= MAX_RETRY_ASKS; again += 1) {
      const found = await this.asks.find({
        key: `${keyOf(entry, generation)}:retry${String(again)}`,
        state: [...EVERY_STATE],
        limit: 1,
      });
      const asked = found.rows[0];
      if (asked === undefined) break;
      if (asked.state === 'open') return { state: 'open' as const, row: asked, generation };
    }
    return { state: 'answered' as const, row, generation };
  }

  private async keyOfAsk(id: AskId): Promise<string | undefined> {
    if (this.keys.has(id)) return this.keys.get(id);
    const key = (await this.asks.show(id))?.raiseKey;
    this.keys.set(id, key);
    return key;
  }

  /** The gate asks in `state` (of one task, or every task): the daemon's own asks about a task whose key is a gate entry. */
  private async gates(
    state: readonly AskState[],
    task?: TaskId,
  ): Promise<readonly { readonly row: AskRow; readonly entry: string; readonly cardId: TaskId }[]> {
    const rows = await allRows(this.asks, { in: task === undefined ? 'machine' : `task:${task}`, state: [...state] });
    const found = await Promise.all(
      rows
        .filter(row => row.raisedBy === 'daemon' && row.about.kind === 'task')
        .map(async row => {
          const key = await this.keyOfAsk(row.id);
          const reference = key === undefined || !isBoardKey(key) ? undefined : parseGateReference(entryOfKey(key));
          return reference === undefined || (task !== undefined && reference.cardId !== task)
            ? []
            : [{ row, entry: entryOfKey(key as string), cardId: reference.cardId as TaskId }];
        }),
    );
    return found.flat();
  }

  async raise(draft: GateAskDraft): Promise<boolean> {
    const stand = await this.stand(draft.entry);
    if (stand.state !== 'none') return false;
    const key = keyOf(draft.entry, stand.generation);
    await this.asks.raise(draft.input, {
      requestId: requestIdOf('raise', key, JSON.stringify(draft.input)),
      raiseKey: key,
    });
    return true;
  }

  async askAgain(draft: GateAskDraft): Promise<boolean> {
    const stand = await this.stand(draft.entry);
    if (stand.state === 'none') return await this.raise(draft);
    if (stand.state === 'open') return false;
    for (let again = 1; again <= MAX_RETRY_ASKS; again += 1) {
      const key = `${keyOf(draft.entry, stand.generation)}:retry${String(again)}`;
      const found = await this.asks.find({ key, state: [...EVERY_STATE], limit: 1 });
      if (found.rows[0] !== undefined) continue;
      await this.asks.raise(draft.input, {
        requestId: requestIdOf('raise', key, JSON.stringify(draft.input)),
        raiseKey: key,
      });
      return true;
    }
    return false;
  }

  async withdraw(entry: string, reason: 'withdrawn' | 'superseded'): Promise<void> {
    const stand = await this.stand(entry);
    if (stand.state !== 'open') return;
    await this.asks.close(stand.row.id, { reason }, { requestId: requestIdOf('close', stand.row.id, reason) });
  }

  async open(task?: TaskId): Promise<readonly OpenTaskAskEntry[]> {
    return (await this.gates(['open'], task)).map(({ row, entry, cardId }) => ({
      entry,
      ask: row.id,
      ferret: row.from ?? '',
      cardId,
    }));
  }

  /**
   * The gate entries of one task the owner has answered: the answers feed (the truth, which outlives the ask: an old
   * answered ask is archived and leaves the `answered` state) plus the asks still `answered` that the feed has not
   * recorded yet (an answer applied by the hook, not yet drained).
   */
  async answered(task: TaskId): Promise<ReadonlySet<string>> {
    const fed = (await this.answeredFeed()).get(task) ?? new Set<string>();
    const asked = (await this.gates(['answered'], task)).map(({ entry }) => entry);
    return new Set([...fed, ...asked]);
  }

  async openAll(): Promise<ReadonlyMap<TaskId, readonly OpenTaskAskEntry[]>> {
    const byTask = new Map<TaskId, OpenTaskAskEntry[]>();
    for (const entry of await this.open()) byTask.set(entry.cardId, [...(byTask.get(entry.cardId) ?? []), entry]);
    return byTask;
  }

  async answeredAll(): Promise<ReadonlyMap<TaskId, ReadonlySet<string>>> {
    return await this.answeredFeed();
  }
}

/**
 * What a task carries in Asks: every open gate ask (one read, through the obligations), and every open ask a ferret
 * raised ABOUT a task (`fy agenda add --task F9`): rows of kind other than a notice, raised by an agent, naming the task.
 * (GAP: an ask names one task; v1's `relatedTasks` extras after a merge are not read.)
 */
export class AsksTaskAskReader implements TaskAskReader {
  constructor(
    private readonly obligations: Pick<TaskObligations, 'open'>,
    private readonly asks: Pick<AsksApiV2, 'find'>,
  ) {}

  async mentioned(): Promise<readonly OpenTaskAsk[]> {
    const rows = await allRows(this.asks, { in: 'machine', state: ['open'] });
    return rows.flatMap(row =>
      row.raisedBy !== 'agent' || row.type === 'notice' || row.about.kind !== 'task'
        ? []
        : [{ ferret: row.from ?? '', id: row.id, cardId: row.about.ref as TaskId }],
    );
  }

  async open(): Promise<readonly OpenTaskAsk[]> {
    return (await this.obligations.open()).map(entry => ({
      ferret: entry.ferret,
      id: entry.ask,
      cardId: entry.cardId,
    }));
  }
}

/** The labels a kind of ask offers when it does not list them: a yes/no asks exactly Yes and No. */
const labelsOf = (ask: Pick<AskFull, 'type' | 'options'>): readonly string[] =>
  ask.type === 'yesno' ? ['Yes', 'No'] : (ask.options ?? []).map(option => option.label);

/**
 * What the opt-in rule reads of an answered ask: who raised it, what it asked, and how it was answered. A v2 ask is
 * answered by the owner OR by a lead over its sub-ferret; `answeredBy` says which, and only the owner's answer is the
 * owner's: a lead's Yes to a sub-ferret's "Track this on the board?" does not opt the board in.
 */
const answeredAsk = (ask: AskFull): AnsweredAsk => {
  const answer = AnswerInputSchema.safeParse(ask.answer);
  return {
    raisedBy: raisedByOf(ask),
    ...(ask.raisedBy === 'agent' && ask.from !== undefined ? { raisedByFerret: ask.from } : {}),
    subject: ask.title,
    options: labelsOf(ask),
    ...(!answer.success
      ? {}
      : {
          answer: {
            by: ask.answeredBy !== undefined && isOwner(ask.answeredBy) ? ('owner' as const) : ('other' as const),
            ...(answer.data.choice === undefined ? {} : { choice: answer.data.choice }),
          },
        }),
  };
};

export class AsksOptIn {
  constructor(private readonly asks: Pick<AsksApiV2, 'show'>) {}

  /** The answered ask `id` (machine-wide, `A12`); `ferret` is not needed to find it, the caller's own check reads `raisedByFerret`. */
  async answered(_ferret: string, id: string): Promise<AnsweredAsk | undefined> {
    const ref = askIdOf(id);
    const ask = ref === undefined ? undefined : await this.asks.show(ref);
    if (ask === undefined || ask.state === 'open') return undefined;
    return answeredAsk(ask);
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
 * The asks a task may be made to carry out (`fy task new --thread`). An agenda's TOPIC is what links it to the task: it is read here
 * (Asks' own `readAgenda`, a read-only entry point) and carried onto the new task, whose Work block is put on that topic at triage, so
 * the owner's yes goes there. Asks keeps no link from an ask to a task, so a thread always reads as unlinked (GAP: one thread may carry
 * more than one task until Asks can say which).
 */
export class AsksThreads implements BoardThreads {
  constructor(private readonly asks: Pick<AsksApiV2, 'show' | 'readAgenda'>) {}

  async open(_ferret: string, id: string): Promise<AskThread | undefined> {
    const ref = askIdOf(id);
    const ask = ref === undefined ? undefined : await this.asks.show(ref);
    if (ask === undefined || ask.state !== 'open') return undefined;
    const topicId = ask.type === 'agenda' && ref !== undefined ? await this.topicOf(ref) : undefined;
    return {
      ...(topicId === undefined ? {} : { topicId }),
      raisedBy: raisedByOf(ask),
      ...(ask.raisedBy === 'agent' && ask.from !== undefined ? { raisedByFerret: ask.from } : {}),
      gate: ask.raisedBy === 'daemon' && ask.about.kind === 'task',
      notice: ask.type === 'notice',
      topic: ask.type === 'topic',
      card: null,
    };
  }

  /** The topic an agenda is on, when it is on one of its own (an old item names itself and is no topic). A read that fails is no topic. */
  private async topicOf(agenda: AskId): Promise<string | undefined> {
    try {
      const read = await this.asks.readAgenda?.(agenda);
      return read === undefined || read.topic === agenda ? undefined : read.topic;
    } catch {
      return undefined;
    }
  }

  /** The thread's topic was carried onto the task when it was made: there is nothing more to write in Asks. */
  async link(): Promise<{ readonly ok: true }> {
    return { ok: true };
  }
}

/**
 * Shapes one answer Asks is applying (or read back) for the gate (`GateItems.answer`). Answering is the owner's, or a
 * lead's over its sub-ferret's ask (the board refuses the lead's: only a human moves a task), so `human` is whether the
 * answerer is the owner; the host's own answer is recorded as the admin token, as it always was. `undefined` when its ask
 * can no longer be read.
 */
export const gateAnswerOf = async (
  asks: Pick<AsksApiV2, 'show'>,
  answer: ApplyingAnswer,
): Promise<GateAnswer | undefined> => {
  const ask = await asks.show(answer.ask);
  if (ask === undefined) return undefined;
  return {
    answerId: answer.answerId,
    ask: { ferret: ask.from ?? '', id: answer.ask },
    entry: entryOfKey(answer.raiseKey ?? ask.raiseKey ?? ''),
    ...(answer.answer.choice === undefined ? {} : { choice: answer.answer.choice }),
    ...(answer.answer.text === undefined ? {} : { text: answer.answer.text }),
    human: isOwner(answer.by),
    caller: answer.by === 'host' ? { kind: 'owner', via: 'admin-token' } : { kind: 'owner' },
  };
};
