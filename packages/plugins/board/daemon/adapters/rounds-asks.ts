import { createHash } from 'node:crypto';
import {
  type AgendaCreate,
  type AskId,
  type AsksApiV2,
  AskIdSchema,
  AskStateSchema,
  clipAtWord,
} from '@ferretry/core-asks/contract/v2';
import { type AskRef, formatTaskRef, type Task, type TaskId } from '../../contract/index.ts';
import {
  parseRoundsEntry,
  picksOf,
  ROUNDS_ENTRIES,
  ROUNDS_GO_ON,
  ROUNDS_LEAVE,
  ROUNDS_MINE,
  ROUNDS_START,
  roundsEntry,
  roundsOfTask,
  roundsOfVersion,
  type RoundsQuestion,
} from '../lib/work/rounds-choice.ts';
import type { AskedAbout, Trouble } from '../lib/work/rounds-step.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

type Round = AgendaCreate['agenda']['rounds'][number];

const LEAVE = {
  id: ROUNDS_LEAVE,
  label: 'Leave it',
  detail: 'Its rounds do not start by themselves for this version of the plan.',
} as const;
const LEFT = 'Leave it: its rounds stay unstarted. Its ferret can still start them, or a new version of the plan does.';

/**
 * What the owner can pick. A ferret only they can start is never offered "Go on": Ferrets would refuse it, and the same question would come back. One that
 * is gone cannot go on, so there is nothing to pick: the words say what helps.
 */
const ROUNDS: Readonly<Record<AskedAbout, Round>> = {
  lead: {
    action: {
      type: 'choice',
      options: [{ id: ROUNDS_GO_ON, label: 'Go on', detail: 'Its ferret is started again, then its rounds.' }, LEAVE],
      recommended: ROUNDS_GO_ON,
      why: 'You approved this plan, and its ferret knows it best. Leave it if you stopped it on purpose.',
    },
    after: `Go on starts its ferret again, then its rounds, when there is room and money. ${LEFT}`,
  },
  own: {
    action: {
      type: 'choice',
      options: [
        {
          id: ROUNDS_MINE,
          label: 'I start it myself',
          detail: 'Nothing starts now. Its rounds follow once its ferret runs.',
        },
        LEAVE,
      ],
      recommended: ROUNDS_MINE,
      why: 'You approved this plan, and nobody but you can start its ferret again.',
    },
    after: `Start its ferret on its own page: its rounds then start by themselves, when there is room and money. ${LEFT}`,
  },
  start: {
    action: {
      type: 'choice',
      options: [{ id: ROUNDS_GO_ON, label: 'Try again', detail: 'Its rounds are started once more.' }, LEAVE],
      recommended: ROUNDS_GO_ON,
      why: 'You approved this plan, and what was in the way may be over by now.',
    },
    after: `Try again starts its rounds when there is room and money. ${LEFT}`,
  },
  gone: {
    action: { type: 'got-it' },
    after: 'Nothing starts by this answer. Ask any ferret to take over this task: it goes on from where it stands.',
  },
};

/** The same question where a press can count: it starts the ferret as the owner. */
const START: Round = {
  action: {
    type: 'choice',
    options: [{ id: ROUNDS_START, label: 'Start', detail: 'Its ferret is started now, then its rounds.' }, LEAVE],
    recommended: ROUNDS_START,
    why: 'You approved this plan, and nobody but you can start its ferret again.',
  },
  after: `Start starts its ferret, whoever stopped it, then its rounds, when there is room and money. ${LEFT}`,
};

interface Item {
  readonly id: AskId;
  readonly open: boolean;
  /** When the owner closed it themselves (an answer, "Got it", a dismissal), never when the board did. */
  readonly closedByOwner?: string;
  readonly asked: RoundsQuestion;
}

/** Whether the owner did something on the task since. */
const ownerActedSince = (task: Pick<Task, 'history'>, at: string): boolean =>
  task.history.some(event => event.actor.kind === 'owner' && Date.parse(event.at) > Date.parse(at));

/** The most tasks an item about all of them names. */
const NAMED = 5;
const unreadKey = (since: string): string => boardKeyOf(`rounds-unread:${String(Date.parse(since))}`);

/**
 * The question about rounds that did not start by themselves: ONE open one for each task and version, however often it is raised. Asks hands back the item
 * it knows for a key, open or closed, so what is asked, and for which trouble, is part of the key, and a question whose item was closed takes the next number.
 *
 * One the owner closed without a pick stays closed: a note a ferret writes on the task makes the board look again, and it must not put the same question back.
 * Only the owner's own act on the task, or a new trouble, does.
 */
export class RoundsAsks {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>,
    /** Whether a press on Start can count here: Asks says of an answer whether its device may start ferrets. */
    private readonly press: () => Promise<boolean>,
  ) {}

  async ask(task: Task, version: number, topic: AskRef, { why, about, code, at }: Trouble): Promise<void> {
    const since = at === undefined ? undefined : Date.parse(at);
    const known = await this.items(roundsOfVersion(task.id, version), AskStateSchema.options);
    const same = known.filter(({ asked }) => asked.about === about && asked.code === code && asked.at === since);
    if (same.some(each => each.open)) return;
    const picked = picksOf(task.work, version);
    const last = same.reduce<Item | undefined>(
      (a, b) => (a === undefined || b.asked.nth > a.asked.nth ? b : a),
      undefined,
    );
    if (last?.closedByOwner !== undefined && last.asked.nth > picked && !ownerActedSince(task, last.closedByOwner))
      return;
    const open = known.filter(each => each.open);
    // What it asked is not what stands in the way now: its words and its buttons would be wrong.
    for (const each of open) await this.close(each.id);
    const nth = Math.max(picked, ...known.map(each => each.asked.nth)) + 1;
    const key = boardKeyOf(
      roundsEntry({ task: task.id, version, nth, about, code, ...(since === undefined ? {} : { at: since }) }),
    );
    const name = `“${clipAtWord(task.title, 60)}”`;
    await this.asks.raiseAgenda?.(
      {
        agenda: {
          title: `Start the rounds of ${clipAtWord(task.title, 28)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: `You approved the plan of ${name}, but its rounds did not start by themselves.`,
          context: `Task: ${formatTaskRef(task)}\nWhy: ${why}.`,
          whereWeAre: `${name} waits: ${why}.`,
          rounds: [about === 'own' && (await this.press()) ? START : ROUNDS[about]],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('rounds', key), raiseKey: key },
    );
  }

  /**
   * The open questions about the rounds of this task, of ANY version: they hold nothing back by themselves, since what they ask about may be over without an
   * answer (its ferret runs again, its plan has a newer version).
   */
  async open(task: TaskId): Promise<ReadonlySet<AskId>> {
    const rows = await allRows(this.asks, { keyPrefix: boardKeyOf(roundsOfTask(task)), state: ['open'] });
    return new Set(rows.map(row => row.id));
  }

  /** Something the board must read before any start cannot be read, for a day now: ONE item for all the tasks that wait for it. */
  async askUnread(tasks: readonly Task[], topic: AskRef, reasons: readonly string[], since: string): Promise<void> {
    const named = tasks.slice(0, NAMED);
    const more = tasks.length - named.length;
    const names = `${named.map(formatTaskRef).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
    const key = unreadKey(since);
    await this.asks.raiseAgenda?.(
      {
        agenda: {
          title: 'Approved tasks cannot start their rounds',
          topic: AskIdSchema.parse(topic.id),
          premise: 'You approved these plans, but the board cannot read what it must know before it starts anything.',
          context: `Tasks: ${names}\nWhy: ${reasons.join('; ')}.`,
          whereWeAre: `They wait for a day now: ${names}.`,
          rounds: [
            {
              action: { type: 'got-it' },
              after:
                'Nothing starts by this answer. They start by themselves once it can be read again; their ferrets can start them by hand.',
            },
          ],
          links: { tasks: named.map(task => task.id), artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('rounds-unread', key), raiseKey: key },
    );
  }

  async closeUnread(since: string): Promise<void> {
    for (const { id } of await allRows(this.asks, { key: unreadKey(since), state: ['open'] })) await this.close(id);
  }

  /** Closes every open question that is `over`. Looked up in Asks each time, so one a crash or a start by hand left behind is found too. */
  async closeOver(over: (asked: RoundsQuestion) => Promise<boolean>): Promise<void> {
    for (const { id, asked } of await this.items(ROUNDS_ENTRIES, ['open'])) if (await over(asked)) await this.close(id);
  }

  private async close(id: AskId): Promise<void> {
    await this.asks.close(id, { reason: 'superseded' }, { requestId: requestIdOf('rounds-close', id) });
  }

  private async items(prefix: string, state: Parameters<AsksApiV2['find']>[0]['state']): Promise<readonly Item[]> {
    const items: Item[] = [];
    for (const { id } of await allRows(this.asks, { keyPrefix: boardKeyOf(prefix), state })) {
      const ask = await this.asks.show(id);
      const asked = parseRoundsEntry(entryOfKey(ask?.raiseKey ?? ''));
      if (ask === undefined || asked === undefined) continue;
      const own = ask.state === 'answered' || ask.closeReason === 'dismissed' ? ask.closedAt : undefined;
      items.push({ id, open: ask.state === 'open', asked, ...(own === undefined ? {} : { closedByOwner: own }) });
    }
    return items;
  }
}
