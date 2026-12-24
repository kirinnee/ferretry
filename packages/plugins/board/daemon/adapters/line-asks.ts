import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  type AskRef,
  CardIdSchema,
  formatTaskRef,
  type HeldLine,
  type Task,
  type TaskId,
} from '../../contract/index.ts';
import type { LineTrouble } from '../lib/work/line-rule.ts';
import { allRows, boardKeyOf } from './asks.ts';

export const LINE_START = 'start';
export const LINE_LEAVE = 'leave';

const ENTRY = /^lead-line:([^:]+):v([1-9][0-9]*):[a-z-]+(?::[0-9]+)?$/u;
export const parseLineEntry = (entry: string): { readonly task: TaskId; readonly version: number } | undefined => {
  const found = ENTRY.exec(entry);
  const task = CardIdSchema.safeParse(found?.[1]);
  return found === null || !task.success ? undefined : { task: task.data, version: Number(found[2]) };
};

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** The one question about a ferret that is stopped while the owner's answer waits for it. */
export class LineAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'close'>) {}

  /** `press`: whether a press on Start can count here; else the item shows the way by the ferret's own page. */
  async ask(task: Task, held: HeldLine, topic: AskRef, trouble: LineTrouble, press: boolean): Promise<string> {
    const when = trouble.at === undefined ? '' : `:${String(Date.parse(trouble.at))}`;
    const key = boardKeyOf(`lead-line:${held.task}:v${String(held.version)}:${trouble.code}${when}`);
    if (this.asks.raiseAgenda === undefined) throw new Error('there is no agenda');
    const name = `“${clipAtWord(task.title, 60)}”`;
    const did = held.verb === 'approve' ? 'You approved the plan of' : 'You asked for changes to the plan of';
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `Start the ferret of ${clipAtWord(task.title, 28)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: `${did} ${name}, but its ferret does not run.`,
          context: `Task: ${formatTaskRef(task)}\nWhy: ${trouble.why}.`,
          whereWeAre: `${name} waits: ${trouble.why}.`,
          rounds: [
            press && trouble.code !== 'gone'
              ? {
                  action: {
                    type: 'choice',
                    options: [
                      { id: LINE_START, label: 'Start', detail: 'Its ferret is started now and gets your answer.' },
                      { id: LINE_LEAVE, label: 'Leave it', detail: 'It stays stopped. Your answer waits for it.' },
                    ],
                    recommended: LINE_START,
                    why: 'You answered its plan, and it cannot go on while it is stopped. Leave it if you stopped it on purpose.',
                  },
                  after:
                    'Start starts its ferret, whoever stopped it. It also gets your answer if you start it on its own page.',
                }
              : {
                  action: { type: 'got-it' },
                  after:
                    trouble.code === 'gone'
                      ? 'Nothing starts by this answer. Ask any ferret to take over this task: it goes on from where it stands.'
                      : 'Nothing starts by this answer. Start its ferret on its own page: it then gets your answer and goes on.',
                },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('lead-line', key), raiseKey: key },
    );
    return key;
  }

  async close(key: string): Promise<void> {
    for (const { id } of await allRows(this.asks, { key, state: ['open'] }))
      await this.asks.close(id, { reason: 'superseded' }, { requestId: requestIdOf('lead-line-close', id) });
  }
}
