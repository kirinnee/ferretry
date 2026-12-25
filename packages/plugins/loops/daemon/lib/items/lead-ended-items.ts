/**
 * B7: ONE item for each END of a lead while its rounds have something to tell it. The owner reads only the agenda, so the item is the way to
 * learn that a ferret stopped and a pass, a stop or a held item reached nobody. The key carries WHICH end (the record's stop), so the same
 * end never comes twice (a restart, a dismissed item) and a lead that is resumed and ends again is a new item. An open item stays until the
 * truth closes it: the lead runs again, is gone, or stopped again at another moment (or the owner closes it). "Cannot be read" closes nothing.
 * The Board's press "Start <name>" (`askToStart`, optional until it exists) takes the item when it answers, and this fallback closes its own.
 */
import { clipAtWord, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { EndedLead, LeadNow } from '../rounds/ended-leads.ts';
import { titledItem } from './texts.ts';

const LEAD_ENDED_PREFIX = 'loops.lead-ended:';

export interface AskToStart {
  (need: {
    readonly lead: string;
    readonly tasks: readonly string[];
    readonly why: string;
    readonly key: string;
  }): Promise<'asked' | 'running'>;
}

/** The key of one END of one lead. */
const keyOf = (lead: string, stop: string): string => `${LEAD_ENDED_PREFIX}${lead}:${stop}`;

/** The same end asked again after Loops itself withdrew the item (it stopped being true and then was again): the next number. */
const numbered = (end: string, time: number): string => `${end}:${String(time)}`;
/** How many times one end may be asked for (a bound, never reached in practice). */
const MAX_ASKED = 20;

/** The owner reads no task id (the item links its first task): one task is "its task", more are counted. */
const tasksIn = (tasks: readonly string[]): string =>
  tasks.length === 1 ? 'its task is' : `${String(tasks.length)} tasks are`;

export function leadEndedItems(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  /** The task's own title, for the item's title (never its id); a read that fails or finds none leaves the plain sentence. */
  readonly titleOf?: (task: string) => Promise<string | undefined>;
  /** Where a lead stands now: an open item is closed only by a positive answer. */
  readonly leadNow: (lead: string) => Promise<LeadNow>;
  /** The Board's press "Start <name>", when it exists. */
  readonly askToStart?: AskToStart | undefined;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
}): {
  reconcile(found: {
    readonly leads: readonly EndedLead[];
    /** The look was complete: a lead that is not named then has nothing waiting for it. */
    readonly complete?: boolean;
  }): Promise<void>;
} {
  return {
    reconcile: async ({ leads, complete }) => {
      const named = new Set(leads.map(each => keyOf(each.lead, each.stop)));
      const asks = input.asks();
      if (asks === undefined) return;
      const boardHolds = new Set<string>();
      for (const each of leads) {
        const key = keyOf(each.lead, each.stop);
        try {
          const answer = await input.askToStart?.({
            lead: each.lead,
            tasks: each.tasks,
            why: `The rounds of ${each.tasks.join(', ')} wait.`,
            key,
          });
          // The Board holds the item and the press: this fallback is not needed, and one that is open is closed below.
          if (answer === 'asked' || answer === 'running') {
            boardHolds.add(key);
            continue;
          }
        } catch (error) {
          input.warn?.('the press to start an ended lead could not be asked for', {
            lead: each.lead,
            error: String(error),
          });
        }
        try {
          // An item Loops itself withdrew is never reopened: the same end asked again is the next number. One that is open, or that the owner
          // put away, is the end of it.
          let free: number | undefined;
          for (let time = 1; time <= MAX_ASKED && free === undefined; time += 1) {
            const row = (
              await asks.find({
                key: numbered(key, time),
                state: ['open', 'answered', 'dismissed', 'archived'],
                limit: 1,
              })
            ).rows[0];
            if (row === undefined) free = time;
            else if (row.state === 'open' || (await asks.show(row.id))?.closeReason !== 'withdrawn') break;
          }
          if (free === undefined) continue;
          const why = `Resume ${each.name} so that it gets the result of the last round.`;
          await asks.raise(
            {
              kind: 'reply',
              // One task is named by its own title (never its id); several are counted, as before.
              title: clipAtWord(
                each.tasks.length === 1 && each.tasks[0] !== undefined
                  ? titledItem(
                      await input.titleOf?.(each.tasks[0]).catch(() => undefined),
                      ` waits: ${each.name} has ended`,
                      `${each.name} has ended, and ${tasksIn(each.tasks)} waiting for it`,
                    )
                  : `${each.name} has ended, and ${tasksIn(each.tasks)} waiting for it`,
                NOTICE_TITLE_LENGTH,
              ),
              why: clipAtWord(why, NOTICE_LINE_LENGTH),
              context: ['The result of the last round waits for it.', `Open :${each.name}, then press Resume.`].join(
                '\n',
              ),
              urgency: 2,
              ...(each.tasks[0] === undefined ? {} : { about: { kind: 'task' as const, ref: each.tasks[0] } }),
              raisedBy: 'daemon',
            },
            { requestId: `lead-ended:${each.lead}:${each.stop}:${String(free)}`, raiseKey: numbered(key, free) },
          );
        } catch (error) {
          input.warn?.('an ended-lead item could not be raised', { lead: each.lead, error: String(error) });
        }
      }
      try {
        const open = await asks.find({ keyPrefix: LEAD_ENDED_PREFIX, state: ['open'], limit: 100 });
        for (const item of open.rows) {
          const full = await asks.show(item.id);
          const key = full?.raiseKey;
          if (key === undefined) continue;
          // loops.lead-ended:<lead>:<stop>:<number>
          const end = key.slice(0, key.lastIndexOf(':'));
          const cut = end.lastIndexOf(':');
          const lead = end.slice(LEAD_ENDED_PREFIX.length, cut);
          const stop = end.slice(cut + 1);
          // Only the truth closes it: the lead runs again, is gone, or stopped again at another moment. Not readable, or still the same end: it stays.
          const now = await input.leadNow(lead);
          const over =
            now.state === 'running' || now.state === 'gone' || (now.state === 'stopped' && now.stop !== stop);
          // Nothing waits any more (a complete look that does not name this end): "X is waiting for it" would be untrue.
          const nothingWaits = complete === true && !named.has(end);
          if (!over && !nothingWaits && !boardHolds.has(end)) continue;
          await asks.close(item.id, { reason: 'withdrawn' }, { requestId: `lead-ended-closed:${key}:${item.id}` });
        }
      } catch (error) {
        input.warn?.('an ended-lead item could not be settled', { error: String(error) });
      }
    },
  };
}
