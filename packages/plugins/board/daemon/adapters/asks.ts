import {
  AnswerInputSchema,
  type AskFull,
  type AskId,
  AskIdSchema,
  type AskRow,
  type AsksApiV2,
  isOwner,
  type RaiseMeta,
} from '@ferretry/core-asks/contract/v2';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { Task, TaskId } from '../../contract/index.ts';
import type {
  AnsweredAsk,
  AskThread,
  BoardOptIn,
  BoardThreads,
  OpenTaskAsk,
  TaskAskReader,
} from '../lib/board/index.ts';
import { saysBuild } from '../lib/work/his-press.ts';
import type { SeenNow } from '../lib/work/seen-words.ts';

/** Every raise key the board makes starts with its plugin id; the board reads and closes only keys in its own namespace. */
const BOARD_KEY_NAMESPACE = 'board.';
export const isBoardKey = (key: string): boolean => key.startsWith(BOARD_KEY_NAMESPACE);
/** The raise key of an entry (a spec's `spec:…`, a topic's `autonomy:…`): `board.<entry>`. */
export const boardKeyOf = (entry: string): string => `${BOARD_KEY_NAMESPACE}${entry}`;
/** The ferret that leads a task: whose chat has the board's question about it. Nobody, where a person or a device holds it. */
export const leadOf = ({ owner }: Partial<Pick<Task, 'owner'>>): string | undefined =>
  FerretIdSchema.safeParse(owner).success ? owner : undefined;
/** The leads above a ferret, nearest first. */
export type LeadsAbove = (ferret: string) => Promise<readonly string[]>;
/** The most leads above one that are named. */
const MAX_ABOVE = 8;
/**
 * Where a question for a yes is seen: on an open item of the ferret that leads the task, or of a lead above it, whom the person may be talking to. A task
 * that no ferret leads has nobody to show it, and with the Agenda off no ferret has an item (`items` says no): there the question stands alone. Leads that cannot be read are left out: the ferret's own item is enough.
 */
export const seenOnItemOf = async (
  ferret: string | undefined,
  above: LeadsAbove | undefined,
  items: () => boolean = () => true,
): Promise<Pick<RaiseMeta, 'onItemOnly' | 'alsoOn'>> => {
  if (ferret === undefined || !items()) return {};
  const leads = ((await above?.(ferret).catch(() => [])) ?? []).slice(0, MAX_ABOVE);
  return { onItemOnly: true, ...(leads.length === 0 ? {} : { alsoOn: [...leads] }) };
};
/** Whether an item sleeps: the owner answered it, and it is off the agenda, with the Approve on it, until its ferret writes it again. */
export const sleeps = async (asks: Pick<AsksApiV2, 'readAgenda'>, item: string): Promise<boolean> =>
  (await asks.readAgenda?.(AskIdSchema.parse(item)))?.waiting === 'ferret';

/** Where the owner sees an open question for a yes now; `undefined`: it stands alone, in sight. One on an item that sleeps is seen by nobody. */
export const seenNow = async (asks: Pick<AsksApiV2, 'readAgenda'>, question: string): Promise<SeenNow | undefined> => {
  const read = await asks.readAgenda?.(AskIdSchema.parse(question));
  if (read?.on !== undefined && !(await sleeps(asks, read.on))) return { item: read.on };
  return read?.onItemOnly === true ? 'nowhere' : undefined;
};
/** The "Build it" an item asks of its own beside the plan on it: Asks takes it off where the ferret marked it as the same question, so what is left is told. */
export const buildAskedOn = async (asks: Pick<AsksApiV2, 'readAgenda'>, item: string): Promise<string | undefined> => {
  const action = (await asks.readAgenda?.(AskIdSchema.parse(item)))?.action;
  return action?.type === 'choice' ? action.options.find(option => saysBuild(option.label))?.label : undefined;
};
/** The entry a raise key names; empty for a key that is not the board's. */
export const entryOfKey = (key: string): string => (isBoardKey(key) ? key.slice(BOARD_KEY_NAMESPACE.length) : '');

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
 * What a task carries in Asks: every open ask a ferret raised ABOUT a task (`links: {tasks: [F9]}` in its file, or an old item's own task): rows of kind
 * other than a notice, raised by an agent, naming the task.
 * (GAP: an ask names one task; v1's `relatedTasks` extras after a merge are not read.)
 */
export class AsksTaskAskReader implements TaskAskReader {
  constructor(private readonly asks: Pick<AsksApiV2, 'find'> & Partial<Pick<AsksApiV2, 'openTaskLinks'>>) {}

  async mentioned(): Promise<readonly OpenTaskAsk[]> {
    // The newer Asks gives every open question that names a task (an agenda on a topic names it in its links) in ONE paged read, with who it waits on.
    if (this.asks.openTaskLinks !== undefined) return await this.linked(this.asks.openTaskLinks.bind(this.asks));
    const rows = await allRows(this.asks, { in: 'machine', state: ['open'] });
    return rows.flatMap(row =>
      row.raisedBy !== 'agent' || row.type === 'notice' || row.about.kind !== 'task'
        ? []
        : [{ ferret: row.from ?? '', id: row.id, cardId: row.about.ref as TaskId }],
    );
  }

  /** Every pair, page by page, until the end; a page that fails fails the whole read (it is then not kept, and read again). */
  private async linked(read: NonNullable<AsksApiV2['openTaskLinks']>): Promise<readonly OpenTaskAsk[]> {
    const found: OpenTaskAsk[] = [];
    let after: { readonly id: number; readonly task: string } | undefined;
    do {
      const page = await read(after, 200);
      for (const link of page.links)
        if (TASK_ID.test(link.task))
          found.push({
            ferret: link.from ?? '',
            id: link.ask,
            cardId: link.task as TaskId,
            mark: link.mark,
            ...(link.from === undefined ? { program: true } : {}),
          });
      after = page.next ?? undefined;
    } while (after !== undefined);
    return found;
  }
}

/** A task id as the board writes it; a damaged document may name any text, which is never an id here. */
const TASK_ID = /^[BFIC][1-9][0-9]{0,8}$/u;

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
  constructor(private readonly asks: Pick<AsksApiV2, 'show' | 'readAgenda'>) {}

  /** The answered ask `id` (machine-wide, `A12`); `ferret` is not needed to find it, the caller's own check reads `raisedByFerret`. */
  async answered(_ferret: string, id: string): Promise<AnsweredAsk | undefined> {
    const ref = askIdOf(id);
    const ask = ref === undefined ? undefined : await this.asks.show(ref);
    if (ref === undefined || ask === undefined || ask.state === 'open') return undefined;
    return ask.type === 'agenda' ? await this.answeredItem(ref, ask) : answeredAsk(ask);
  }

  /**
   * An item (`fy agenda add --file`) keeps its question and the reply in its last ROUND, and the reply names an option by its id. Only the last
   * round is read: anything the ferret wrote after the reply is a round of its own, so a Yes to one question never stands under another's title.
   */
  private async answeredItem(ref: AskId, ask: AskFull): Promise<AnsweredAsk> {
    const round = (await this.asks.readAgenda?.(ref))?.agenda.rounds.at(-1);
    const base = {
      raisedBy: raisedByOf(ask),
      ...(ask.raisedBy === 'agent' && ask.from !== undefined ? { raisedByFerret: ask.from } : {}),
      subject: ask.title,
    };
    if (round?.action.type !== 'choice') return { ...base, options: [] };
    const { options } = round.action;
    const picked = options.find(option => option.id === round.reply?.answer.choice)?.label;
    return {
      ...base,
      options: options.map(option => option.label),
      ...(round.reply === undefined
        ? {}
        : {
            answer: {
              by: isOwner(round.reply.by) ? ('owner' as const) : ('other' as const),
              ...(picked === undefined ? {} : { choice: picked }),
            },
          }),
    };
  }

  /** Composes the switch/name half (from the lanes) with the answered-ask half (from Asks). */
  with(board: Pick<BoardOptIn, 'isOn' | 'nameOf' | 'agendaOn'>): BoardOptIn {
    return {
      isOn: async project => await board.isOn(project),
      nameOf: async project => await board.nameOf(project),
      ...(board.agendaOn === undefined ? {} : { agendaOn: () => board.agendaOn?.() ?? true }),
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
    const topicId = ask.type === 'agenda' && ref !== undefined ? await this.topicOf(ref, ask.from) : undefined;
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

  /**
   * The topic an agenda is on, when it is on one of its own (an old item names itself and is no topic) and its `maker` LEADS that topic: what the
   * owner said about how a topic runs was said to its lead, so a task made from an item that stands on another ferret's topic is put on none. A
   * read that fails is no topic.
   */
  private async topicOf(agenda: AskId, maker: string | undefined): Promise<string | undefined> {
    try {
      const read = await this.asks.readAgenda?.(agenda);
      if (read === undefined || read.topic === agenda) return undefined;
      const topic = await this.asks.show(read.topic);
      return maker !== undefined && topic?.from === maker ? read.topic : undefined;
    } catch {
      return undefined;
    }
  }

  /** The thread's topic was carried onto the task when it was made: there is nothing more to write in Asks. */
  async link(): Promise<{ readonly ok: true }> {
    return { ok: true };
  }
}
