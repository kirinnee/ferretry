import { createHash } from 'node:crypto';
import {
  type AgendaCreate,
  type AskId,
  type AsksApiV2,
  AskIdSchema,
  clipAtWord,
} from '@ferretry/core-asks/contract/v2';
import { type AskRef, formatTaskRef, type Task } from '../../contract/index.ts';
import { nextQuestion, ROUNDS_GO_ON, ROUNDS_LEAVE, roundsEntry } from '../lib/work/rounds-choice.ts';
import type { AskedAbout } from '../lib/work/rounds-step.ts';
import { boardKeyOf } from './asks.ts';

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

type Round = AgendaCreate['agenda']['rounds'][number];

const LEAVE = {
  id: ROUNDS_LEAVE,
  label: 'Leave it',
  detail: 'Its rounds do not start by themselves for this version of the plan.',
} as const;

/** What the owner can pick. A ferret that is gone cannot go on, so there is nothing to pick: the words say what helps. */
const ROUNDS: Readonly<Record<AskedAbout, Round>> = {
  lead: {
    action: {
      type: 'choice',
      options: [{ id: ROUNDS_GO_ON, label: 'Go on', detail: 'Its ferret is started again, then its rounds.' }, LEAVE],
      recommended: ROUNDS_GO_ON,
      why: 'You approved this plan, and its ferret knows it best. Leave it if you stopped it on purpose.',
    },
    after: 'Go on starts its ferret again, then its rounds, when there is room and money. Leave it changes nothing.',
  },
  start: {
    action: {
      type: 'choice',
      options: [{ id: ROUNDS_GO_ON, label: 'Try again', detail: 'Its rounds are started once more.' }, LEAVE],
      recommended: ROUNDS_GO_ON,
      why: 'You approved this plan, and what was in the way may be over by now.',
    },
    after: 'Try again starts its rounds when there is room and money. Leave it changes nothing.',
  },
  gone: {
    action: { type: 'got-it' },
    after: 'Nothing starts by this answer. Ask any ferret to take over this task: it goes on from where it stands.',
  },
};

/** The question about rounds that did not start by themselves: one at a time for each task and version, however often it is raised. */
export class RoundsAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'close'>) {}

  async ask(task: Task, version: number, topic: AskRef, why: string, about: AskedAbout): Promise<void> {
    const key = boardKeyOf(roundsEntry(nextQuestion(task, version)));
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
   * The open question about the rounds of this version: it holds nothing back by itself, since what it asks about may be over without an answer (its
   * ferret runs again).
   */
  async open(task: Task, version: number): Promise<ReadonlySet<AskId>> {
    const key = boardKeyOf(roundsEntry(nextQuestion(task, version)));
    return new Set((await this.asks.find({ key, state: ['open'] })).rows.map(row => row.id));
  }

  /** The rounds run: an open question about them is closed. */
  async answered(task: Task, version: number): Promise<void> {
    for (const id of await this.open(task, version))
      await this.asks.close(id, { reason: 'superseded' }, { requestId: requestIdOf('rounds-close', id) });
  }
}
