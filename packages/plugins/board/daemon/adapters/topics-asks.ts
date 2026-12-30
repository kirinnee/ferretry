/**
 * Asks' two objects as the board reads them (Work wiring E7b): a topic, an agenda, and the agendas that wait on the owner. Read-only;
 * Asks owns every fact here and the board stores no copy. A build of Asks with no topics answers nothing, and the board says so.
 */
import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { allRows } from './asks.ts';
import type { OpenAgenda } from '../lib/work/decision-cards.ts';
import type { TopicsAsks } from '../lib/work/topics-service.ts';

/** The most open agendas one ranking reads: each is one read of Asks, and an owner with more than this waiting has a larger problem than their order. */
export const MAX_OPEN_AGENDAS = 200;

export class AsksTopics implements TopicsAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'find' | 'readTopic' | 'readAgenda' | 'topicsJoinedAll'>) {}

  /** The topic and every topic joined into it, from Asks' ONE function; an Asks that has none (an older build) joins nothing. */
  async joinedAll(id: string): Promise<readonly string[]> {
    const ask = AskIdSchema.safeParse(id);
    return ask.success ? ((await this.asks.topicsJoinedAll?.(ask.data)) ?? [id]) : [id];
  }

  /** `undefined` for an id that is no topic, and for an id that is not even an ask id. */
  async topic(id: string) {
    const ask = AskIdSchema.safeParse(id);
    return ask.success ? await this.asks.readTopic?.(ask.data) : undefined;
  }

  async agenda(id: string) {
    const ask = AskIdSchema.safeParse(id);
    return ask.success ? await this.asks.readAgenda?.(ask.data) : undefined;
  }

  /** Whether this Asks has topics at all (an older build has none). */
  get available(): boolean {
    return this.asks.readTopic !== undefined && this.asks.readAgenda !== undefined;
  }

  async openAgendas(): Promise<readonly OpenAgenda[]> {
    const rows = (await allRows(this.asks, { type: ['agenda'], state: ['open'], sort: '-urgency' }))
      .filter(row => row.waiting === 'owner')
      .slice(0, MAX_OPEN_AGENDAS);
    const read = await Promise.all(
      rows.map(async row => {
        const agenda = await this.agenda(row.id);
        return agenda === undefined
          ? []
          : [
              {
                id: row.id,
                title: agenda.agenda.title,
                topic: agenda.topic,
                urgency: row.urgency,
                at: row.at,
                tasks: agenda.agenda.links.tasks,
              } satisfies OpenAgenda,
            ];
      }),
    );
    return read.flat();
  }
}
