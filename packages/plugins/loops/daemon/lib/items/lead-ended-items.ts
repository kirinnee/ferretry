/**
 * B7: ONE item for each lead that has ended while its rounds have something to tell it. The owner reads only the agenda, so the item is the
 * way to learn that a ferret stopped and a pass, a stop or a held item reached nobody. The press that starts the ferret is the Board's
 * (`askToStart`, optional until it exists): when it answers the Board raises (or keeps) the one item and this fallback closes its own,
 * so the owner never has two for one lead. Without it (absent, or it throws) the fallback says what happened and links the ferret's page.
 */
import { clipAtWord, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { EndedLead } from '../rounds/ended-leads.ts';

const LEAD_ENDED_PREFIX = 'loops.lead-ended:';

/** The one sentence for an ended lead: what happened, and the one thing that starts it again. */
export const leadEndedSentence = (name: string): string =>
  `${name} led this task and has ended. Press Resume on its page to start it again.`;

export interface AskToStart {
  (need: {
    readonly lead: string;
    readonly tasks: readonly string[];
    readonly why: string;
    readonly key: string;
  }): Promise<'asked' | 'running'>;
}

export function leadEndedItems(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  /** The Board's press "Start <name>", when it exists. */
  readonly askToStart?: AskToStart | undefined;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
}): { reconcile(leads: readonly EndedLead[]): Promise<void> } {
  const keyOf = (lead: string): string => `${LEAD_ENDED_PREFIX}${lead}`;
  return {
    reconcile: async leads => {
      const asks = input.asks();
      if (asks === undefined) return;
      const wanted = new Set<string>();
      for (const each of leads) {
        const key = keyOf(each.lead);
        wanted.add(key);
        try {
          const answer = await input.askToStart?.({
            lead: each.lead,
            tasks: each.tasks,
            why: `The rounds of ${each.tasks.join(', ')} wait.`,
            key,
          });
          // The Board holds the item and the press: this fallback is not needed, and one that is open is closed below.
          if (answer === 'asked' || answer === 'running') {
            wanted.delete(key);
            continue;
          }
        } catch (error) {
          input.warn?.('the press to start an ended lead could not be asked for', {
            lead: each.lead,
            error: String(error),
          });
        }
        try {
          const known = await asks.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 });
          if (known.rows.length > 0) continue;
          const sentence = leadEndedSentence(each.name);
          await asks.raise(
            {
              kind: 'reply',
              title: clipAtWord(`${each.name} has ended`, NOTICE_TITLE_LENGTH),
              why: clipAtWord(sentence, NOTICE_LINE_LENGTH),
              context: [
                sentence,
                `What waits for it: the rounds of ${each.tasks.join(', ')}.`,
                `Open :${each.name} and press Resume.`,
              ].join('\n'),
              urgency: 2,
              ...(each.tasks[0] === undefined ? {} : { about: { kind: 'task' as const, ref: each.tasks[0] } }),
              raisedBy: 'daemon',
            },
            { requestId: `lead-ended:${each.lead}`, raiseKey: key },
          );
        } catch (error) {
          input.warn?.('an ended-lead item could not be raised', { lead: each.lead, error: String(error) });
        }
      }
      try {
        const open = await asks.find({ keyPrefix: LEAD_ENDED_PREFIX, state: ['open'], limit: 100 });
        for (const item of open.rows) {
          const full = await asks.show(item.id);
          if (full?.raiseKey === undefined || wanted.has(full.raiseKey)) continue;
          await asks.close(
            item.id,
            { reason: 'approved' },
            { requestId: `lead-ended-closed:${full.raiseKey}:${item.id}` },
          );
        }
      } catch (error) {
        input.warn?.('an ended-lead item could not be settled', { error: String(error) });
      }
    },
  };
}
