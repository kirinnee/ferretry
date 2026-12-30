import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, type Task } from '../../contract/index.ts';
import { parseDesignEntry } from '../lib/work/design-rules.ts';
import type { NotShownPorts, YesQuestion } from '../lib/work/not-shown.ts';
import { parseSpecEntry } from '../lib/work/spec-service.ts';
import { wholeName } from '../lib/work/whole-words.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

const NOTICES = 'not-shown:';
/** Whether an answer is to the notice about a question nobody showed. It offers "Got it" only, so there is nothing to apply. */
export const isNotShownEntry = (entry: string): boolean => entry.startsWith(NOTICES);

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** What the first line takes of the task's name: a longer one is left out, never cut. */
const NAME_ROOM = 90;
const TITLE_TASK = 24;

/** The open questions for a yes, and the one notice about each that nobody showed. */
export class NotShownAsks implements Pick<NotShownPorts, 'questions'> {
  constructor(private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'readAgenda' | 'find' | 'show' | 'close'>) {}

  readonly questions: NotShownPorts['questions'] = {
    open: async () => [...(await this.open('spec', parseSpecEntry)), ...(await this.open('design', parseDesignEntry))],
    notice: async (question, task, runs) => await this.notice(question, task, runs),
    keepOnly: async questions => await this.keepOnly(questions),
  };

  private async open(
    of: YesQuestion['of'],
    parse: (entry: string) => { readonly id: Task['id']; readonly version: number } | undefined,
  ): Promise<readonly YesQuestion[]> {
    const open: YesQuestion[] = [];
    for (const row of await allRows(this.asks, { keyPrefix: boardKeyOf(`${of}:`), state: ['open'] })) {
      const about = parse(entryOfKey((await this.asks.show(row.id))?.raiseKey ?? ''));
      if (about === undefined) continue;
      const read = await this.asks.readAgenda?.(row.id);
      const seen = read?.onItemOnly !== true || read.on !== undefined;
      open.push({ id: row.id, of, task: about.id, version: about.version, askedAt: Date.parse(row.at), seen });
    }
    return open;
  }

  private async notice(question: YesQuestion, task: Task, runs: boolean): Promise<void> {
    if (this.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
    const key = boardKeyOf(`${NOTICES}${question.id}`);
    const name = wholeName(task.title, NAME_ROOM) ?? 'a task';
    const ref = formatTaskRef(task);
    const why = runs ? 'its ferret has not shown it to you' : 'its ferret does not run';
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `A ${question.of} waits: ${clipAtWord(task.title, TITLE_TASK)}`,
          ...(task.work.topic === undefined ? {} : { topic: AskIdSchema.parse(task.work.topic.id) }),
          premise: `The ${question.of} of ${name} waits for your yes, and ${why}.`,
          context: `Open ${ref}: the whole ${question.of} and Approve stand on its page.`,
          whereWeAre: `Nothing happens with ${ref} until you decide.`,
          rounds: [
            {
              action: { type: 'got-it' },
              after: `Got it closes only this line. The ${question.of} goes on waiting on the page of ${ref}.`,
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('not-shown', key), raiseKey: key },
    );
  }

  private async keepOnly(questions: ReadonlySet<string>): Promise<void> {
    for (const row of await allRows(this.asks, { keyPrefix: boardKeyOf(NOTICES), state: ['open'] })) {
      const entry = entryOfKey((await this.asks.show(row.id))?.raiseKey ?? '');
      if (isNotShownEntry(entry) && !questions.has(entry.slice(NOTICES.length)))
        await this.asks.close(row.id, { reason: 'superseded' }, { requestId: requestIdOf('not-shown-close', row.id) });
    }
  }
}
