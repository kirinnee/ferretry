import { createHash } from 'node:crypto';
import {
  type AsksApiV2,
  AskIdSchema,
  AskStateSchema,
  clipAtWord,
  NOTICE_BUZZ_URGENCY,
} from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, type Task } from '../../contract/index.ts';
import { parseDesignEntry } from '../lib/work/design-rules.ts';
import type { NotShownPorts, YesQuestion } from '../lib/work/not-shown.ts';
import { parseSpecEntry } from '../lib/work/spec-service.ts';
import { wholeName } from '../lib/work/whole-words.ts';
import { allRows, boardKeyOf, entryOfKey, leadOf, type LeadsAbove, seenOnItemOf } from './asks.ts';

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
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'readAgenda' | 'leadsNow' | 'find' | 'show' | 'close'>,
    private readonly above?: LeadsAbove,
  ) {}

  readonly questions: NotShownPorts['questions'] = {
    open: async () => [...(await this.open('spec', parseSpecEntry)), ...(await this.open('design', parseDesignEntry))],
    notice: async (question, task, runs) => await this.notice(question, task, runs),
    ledBy: async (question, task) => await this.ledBy(question, task),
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
      const stands =
        read?.on !== undefined
          ? read.rests === true
            ? 'rests'
            : 'seen'
          : read?.onItemOnly === true
            ? 'alone'
            : 'seen';
      const askedAt = Date.parse(row.at);
      open.push({ id: row.id, of, task: about.id, version: about.version, askedAt, stands });
    }
    return open;
  }

  private async ledBy(question: YesQuestion, task: Task): Promise<boolean> {
    const ferret = leadOf(task);
    const key = (await this.asks.show(AskIdSchema.parse(question.id)))?.raiseKey;
    // A person who has the task shows nothing on an item: the notice says it.
    if (ferret === undefined || key === undefined || this.asks.leadsNow === undefined) return false;
    let leads: readonly string[];
    try {
      leads = (await this.above?.(ferret)) ?? [];
    } catch {
      // Who stands above is not known now: said without them, the question would leave the item of a lead above, where the owner may be reading it.
      return false;
    }
    const { alsoOn } = await seenOnItemOf(ferret, async () => leads);
    return await this.asks.leadsNow(key, { ferret, ...(alsoOn === undefined ? {} : { alsoOn }) });
  }

  /**
   * The key of the notice to raise now; nothing while one is open, or once the owner closed one. A raise key is used once, also when its item is closed: after a
   * notice that went by itself, because the question was seen again, the next one has a number of its own.
   */
  private async nextNotice(question: string): Promise<string | undefined> {
    const trunk = boardKeyOf(`${NOTICES}${question}:n`);
    const rows = await allRows(this.asks, { keyPrefix: trunk, state: AskStateSchema.options });
    for (const { id, state } of rows)
      if (state === 'open' || (await this.asks.show(id))?.closeReason !== 'superseded') return undefined;
    return `${trunk}${String(rows.length + 1)}`;
  }

  private async notice(question: YesQuestion, task: Task, runs: boolean): Promise<void> {
    if (this.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
    const key = await this.nextNotice(question.id);
    if (key === undefined) return;
    const name = wholeName(task.title, NAME_ROOM) ?? 'a task';
    const why = !runs
      ? 'its ferret does not run'
      : question.stands === 'rests'
        ? 'its ferret has not put it up again since you answered its item'
        : 'its ferret has not shown it to you';
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `A ${question.of} waits: ${clipAtWord(task.title, TITLE_TASK)}`,
          ...(task.work.topic === undefined ? {} : { topic: AskIdSchema.parse(task.work.topic.id) }),
          premise: `The ${question.of} of ${name} waits for your yes, and ${why}.`,
          context: `Open ${formatTaskRef(task)}: the whole ${question.of} and Approve stand on its page.`,
          whereWeAre: 'Nothing happens with this task until you decide.',
          rounds: [
            {
              action: { type: 'got-it' },
              after: `Got it closes only this line. The ${question.of} goes on waiting on the task's page.`,
            },
          ],
          links: { tasks: [task.id], artifacts: [] },
        },
        // Work stands still and nobody showed why: this one rings the phone, as a plan that waits always did.
        urgency: NOTICE_BUZZ_URGENCY,
      },
      { requestId: requestIdOf('not-shown', key), raiseKey: key },
    );
  }

  private async keepOnly(questions: ReadonlySet<string>): Promise<void> {
    for (const row of await allRows(this.asks, { keyPrefix: boardKeyOf(NOTICES), state: ['open'] })) {
      const entry = entryOfKey((await this.asks.show(row.id))?.raiseKey ?? '');
      if (isNotShownEntry(entry) && !questions.has(entry.slice(NOTICES.length).split(':')[0] ?? ''))
        await this.asks.close(row.id, { reason: 'superseded' }, { requestId: requestIdOf('not-shown-close', row.id) });
    }
  }
}
