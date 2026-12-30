import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../contract/index.ts';
import { parseDesignEntry } from '../lib/work/design-rules.ts';
import type { NotShownPorts, YesQuestion } from '../lib/work/not-shown.ts';
import { parseSpecEntry } from '../lib/work/spec-service.ts';
import { allRows, boardKeyOf, entryOfKey, leadOf, type LeadsAbove, seenOnItemOf } from './asks.ts';

const NOTICES = 'not-shown:';
/** Whether an answer is to the notice about a question nobody showed. It offers "Got it" only, so there is nothing to apply. */
export const isNotShownEntry = (entry: string): boolean => entry.startsWith(NOTICES);

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** The open questions for a yes, and the closing of the notices of before: the Board raises no notice about one nobody showed any more. */
export class NotShownAsks implements Pick<NotShownPorts, 'questions'> {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'readAgenda' | 'leadsNow' | 'find' | 'show'>,
    private readonly above?: LeadsAbove,
  ) {}

  readonly questions: NotShownPorts['questions'] = {
    open: async () => [...(await this.open('spec', parseSpecEntry)), ...(await this.open('design', parseDesignEntry))],
    ledBy: async (question, task) => await this.ledBy(question, task),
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
}
