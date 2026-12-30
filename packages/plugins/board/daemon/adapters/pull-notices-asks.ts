import { createHash } from 'node:crypto';
import { ASK_STATES, type AsksApiV2, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { PullNoticeLeft } from '../../contract/index.ts';
import { allRows, boardKeyOf } from './asks.ts';

const KEY = boardKeyOf('pull-notices');
/** How many pull requests the item names. */
const LISTED = 12;
/** Quiet: it stands on the agenda and never buzzes a phone. */
const URGENCY = 1;

/** THE ONE ITEM for pull requests nobody took, where no Warden keeps the list: it says what is left now and closes when nothing is. */
export class PullNoticesAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'>) {}

  async keep(left: readonly PullNoticeLeft[]): Promise<void> {
    if (left.length === 0) return await this.close();
    const hidden = left.length - LISTED;
    const input = {
      kind: 'notice' as const,
      title: left.length === 1 ? 'A pull request waits for nobody' : `${String(left.length)} pull requests wait for nobody`,
      why: 'The ferret it waits for was told twice and its lead once, and none of them took it.',
      howToResolve: 'Open the ferret of the task and ask it to go on, or tell another ferret to take it over. A line goes away by itself once it is taken or no longer true.',
      context: [
        ...left.slice(0, LISTED).map(each => `- ${clipAtWord(each.line, 300)}`),
        ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : []),
      ].join('\n'),
      raisedBy: 'daemon' as const,
      urgency: URGENCY,
      about: { kind: 'machine' as const },
    };
    const [latest] = (await this.asks.find({ key: KEY, state: [...ASK_STATES], limit: 1 })).rows;
    const version = latest === undefined ? 0 : ((await this.asks.show(latest.id))?.version ?? 0);
    const mark = createHash('sha256')
      .update(JSON.stringify([latest?.id, latest?.state, version, input]))
      .digest('hex');
    await this.asks.raise(input, {
      requestId: `board.pull-notices.${mark.slice(0, 40)}`,
      raiseKey: KEY,
      mode: 'standing',
    });
  }

  private async close(): Promise<void> {
    for (const { id } of await allRows(this.asks, { key: KEY, state: ['open'] }))
      await this.asks.close(id, { reason: 'source-gone' }, { requestId: `board.pull-notices-close.${id}` });
  }
}
