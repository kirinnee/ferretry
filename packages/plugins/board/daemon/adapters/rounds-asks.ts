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
  roundsEntry,
  roundsOfTask,
  roundsOfVersion,
  type RoundsQuestion,
} from '../lib/work/rounds-choice.ts';
import type { AskedAbout } from '../lib/work/rounds-step.ts';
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

interface Item {
  readonly id: AskId;
  readonly open: boolean;
  readonly asked: RoundsQuestion;
}

/**
 * The question about rounds that did not start by themselves: ONE open one for each task and version, however often it is raised. Asks hands back the item
 * it knows for a key, open or closed, so what is asked, and why, is part of the key, and a question whose item was closed takes the next number.
 */
export class RoundsAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>) {}

  async ask(task: Task, version: number, topic: AskRef, why: string, about: AskedAbout): Promise<void> {
    const mark = createHash('sha256').update(why).digest('hex').slice(0, 12);
    const known = await this.items(roundsOfVersion(task.id, version), AskStateSchema.options);
    const open = known.filter(each => each.open);
    if (open.some(({ asked }) => asked.about === about && asked.why === mark)) return;
    // What it asked is not what stands in the way now: its words and its buttons would be wrong.
    for (const each of open) await this.close(each.id);
    const nth = Math.max(picksOf(task.work, version), ...known.map(each => each.asked.nth)) + 1;
    const key = boardKeyOf(roundsEntry({ task: task.id, version, nth, about, why: mark }));
    const name = `“${clipAtWord(task.title, 60)}”`;
    await this.asks.raiseAgenda?.(
      {
        agenda: {
          title: `Start the rounds of ${clipAtWord(task.title, 28)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: `You approved the plan of ${name}, but its rounds did not start by themselves.`,
          context: `Task: ${formatTaskRef(task)}\nWhy: ${why}.`,
          whereWeAre: `${name} waits: ${why}.`,
          rounds: [ROUNDS[about]],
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
      if (ask !== undefined && asked !== undefined) items.push({ id, open: ask.state === 'open', asked });
    }
    return items;
  }
}
