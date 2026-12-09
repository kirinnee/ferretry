import type { EventsPort } from '@ferretry/kernel/contract';
import { AskAnswered, AsksChanged, type AskId } from '../../contract/index.ts';
import type { AgendaBoardChange, AgendaChangeObserver } from '../lib/agenda/service.ts';
import { answersOn } from './asks-port.ts';
import type { V2Announcement } from './v2-bridge.ts';

/** The repository delivers committed changes (also after recovery); events wake consumers of the public port. */
export class AskEvents implements AgendaChangeObserver {
  /** `announce`: TRAIN-ONLY, the v2 bridge's wake-up for an answered ask (deleted with the bridge by A1). */
  constructor(
    private readonly events: EventsPort,
    private readonly announce?: (note: V2Announcement) => void,
    /** `changed`: TRAIN-ONLY, the bridge's `AsksChangedV2` for every change this fires `asks.changed` for. */
    private readonly changedV2?: (change: { readonly ferret: string; readonly item: string }) => void,
  ) {}

  async changed(ferret: string, change: AgendaBoardChange): Promise<void> {
    const item = change.item ?? change.addressed;
    if (item === undefined) return;
    const answered = change.change === 'answered' || (change.change === 'resolved' && change.actor.kind === 'human');
    const latest = item.history?.at(-1);
    const taskAnswers = new Set(
      (item.cardAsks ?? []).flatMap(ask => (ask.answer === undefined ? [] : [`an_${ask.answer.receipt.slice(0, 24)}`])),
    );
    if (answered) {
      for (const answer of answersOn(ferret, item)) {
        // A daemon task answer names the precise obligation in its history; older answers are already published.
        if (change.actor.kind === 'daemon' && answer.entry !== latest?.note) continue;
        if (change.actor.kind === 'human' && taskAnswers.has(answer.id)) continue;
        this.events.publish(AskAnswered, {
          ferret,
          askId: item.id as AskId,
          answerId: answer.id,
          source: answer.source,
          entry: answer.entry,
        });
        this.announce?.({ ferret, item: item.id, answerId: answer.id, entry: answer.entry });
      }
    }
    this.changedV2?.({ ferret, item: item.id });
    this.events.publish(AsksChanged, {
      ferret,
      askId: item.id as AskId,
      state:
        change.addressed === undefined ? 'open' : change.actor.kind === 'human' && answered ? 'answered' : 'closed',
    });
  }
}
