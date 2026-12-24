import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { type AskRef, formatTaskRef, type Task, type TaskId } from '../../contract/index.ts';
import { boardKeyOf } from './asks.ts';

const PREFIX = 'rounds:';
const entryOf = (task: TaskId, version: number): string => `${PREFIX}${task}:v${String(version)}`;
/** Whether a board question is one about rounds that did not start: the owner's answer to it moves nothing by itself. */
export const isRoundsEntry = (entry: string): boolean => entry.startsWith(PREFIX);

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** The one question about rounds that cannot start by themselves: one for each task and version, however often it is raised. */
export class RoundsAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'close'>) {}

  async ask(task: Task, version: number, topic: AskRef, why: string): Promise<void> {
    const key = boardKeyOf(entryOf(task.id, version));
    const name = `“${clipAtWord(task.title, 60)}”`;
    await this.asks.raiseAgenda?.(
      {
        agenda: {
          title: `Start the rounds of ${clipAtWord(task.title, 28)}`,
          topic: AskIdSchema.parse(topic.id),
          premise: `You approved the plan of ${name}, but its rounds did not start by themselves.`,
          context: `Task: ${formatTaskRef(task)}\nWhy: ${why}.`,
          whereWeAre: `${name} waits: ${why}.`,
          rounds: [
            {
              action: { type: 'got-it' },
              after:
                'Nothing starts by this answer. Start its rounds on the task, or write its ferret a line to go on.',
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('rounds', key), raiseKey: key },
    );
  }

  /** The rounds run: an open question about them is closed. */
  async answered(task: TaskId, version: number): Promise<void> {
    const found = await this.asks.find({ key: boardKeyOf(entryOf(task, version)), state: ['open'] });
    for (const row of found.rows)
      await this.asks.close(row.id, { reason: 'superseded' }, { requestId: requestIdOf('rounds-close', row.id) });
  }
}
