/** One durable question for a money scope. Day holds never disappear automatically at midnight. */
import { clipAtWord, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { MONEY_SETTLED_ITEM, moneyDayRecovery } from '../../../contract/money-words.ts';
import type { MoneyStop } from '../rounds/money-store.ts';
import { SPEC_MONEY_RECOVERY } from '../rounds/money-words.ts';

export function moneyItems(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  readonly displayZone: () => string | undefined;
  readonly recoveryPending?: (key: string) => Promise<boolean>;
  /** After the owner answered: tells the ferrets of the stop's tasks what follows; `false` while somebody could not be told yet (the item stays open). */
  readonly continuation?: (key: string) => Promise<boolean>;
  /** One item that cannot be raised or settled is said, and the others go on: a damaged first item never keeps the later ones silent. */
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
  /**
   * The stop keys (without the `loops.money:` prefix) that exist only in MEMORY: a stop that is decided but could not be written yet (the database is away). Its item
   * is open and the stop is not in `stops`, so without this the closing loop would close it at once. Read at each reconcile.
   */
  readonly inMemory?: () => ReadonlySet<string>;
}): { reconcile(stops: readonly MoneyStop[]): Promise<void> } {
  return {
    reconcile: async stops => {
      const asks = input.asks();
      if (asks === undefined) return;
      for (const stop of stops)
        try {
          const key = `loops.money:${stop.key}`;
          if (
            (await asks.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 })).rows.length > 0
          )
            continue;
          if (stop.damaged === true) {
            // Its time, amount and folders are unknown and none is made up: only the way out is said.
            const task = stop.runs[0]?.task;
            await asks.raise(
              {
                kind: 'reply',
                title: clipAtWord(`${task ?? 'A task'} stopped`, NOTICE_TITLE_LENGTH),
                why: 'This stop could not be read.',
                context: 'This stop could not be read. Your work is kept. Choose Go on, New spec or Drop it.',
                urgency: 2,
                ...(task === undefined ? {} : { about: { kind: 'task' as const, ref: task } }),
                raisedBy: 'daemon',
              },
              { requestId: `money-item:${stop.key}`, raiseKey: key },
            );
            continue;
          }
          const day = stop.scope.endsWith('-day');
          const unknown = stop.scope === 'unknown';
          const count = new Set(stop.runs.map(run => run.task)).size;
          const settings = stop.because === 'settings';
          const suffix = settings
            ? ' stopped: settings cannot be read'
            : unknown
              ? ' stopped: its spend could not be read'
              : stop.usedUsd !== undefined && stop.limitUsd !== undefined && stop.usedUsd < stop.limitUsd
                ? ' stopped: too little money left'
                : day
                  ? ' stopped: day limit reached'
                  : ' reached its money limit';
          const title =
            count > 1
              ? `${count} tasks ${settings ? 'stopped: settings cannot be read' : unknown ? 'stopped: spend could not be read' : day ? 'stopped: day limit reached' : 'reached a money limit'}`
              : `${clipAtWord(stop.runs[0]?.title ?? 'A task', NOTICE_TITLE_LENGTH - suffix.length)}${suffix}`;
          const context = [
            stop.sentence,
            ...stop.runs.map(run => `Task ${run.task}: work is kept in \`${run.folder}\`.`),
            ...(stop.setBy === 'spec'
              ? [SPEC_MONEY_RECOVERY]
              : stop.because === 'settings' ||
                  stop.because === 'record-unread' ||
                  stop.because === 'inner-agents' ||
                  stop.because === 'agents-unread'
                ? [] // The sentence above names the ferret and the way on; Usage has nothing to show for it.
                : stop.because === 'earlier-conversation'
                  ? [MONEY_SETTLED_ITEM] // Nothing in Usage or its price list helps a floor that is final: the card has the way on.
                  : unknown
                    ? [
                        'Open Usage and check the transcript and the model’s price in the price list, then allow the run again from the app on a paired device.',
                        'If it cannot be read at all, take that ferret out of the run there: then the task can go on at once.',
                      ]
                    : day
                      ? [
                          moneyDayRecovery(stop.resetsAtMs, input.displayZone() ?? stop.timeZone),
                          'It stays stopped until you choose.',
                        ]
                      : [
                          'Allow more money from the app on a paired device, or approve a new spec with a higher amount.',
                        ]),
            'Or choose New spec or Drop it on the task. More rounds keeps the money already used today.',
          ].join('\n');
          await asks.raise(
            {
              kind: 'reply',
              title,
              why: clipAtWord(stop.sentence, NOTICE_LINE_LENGTH),
              context,
              urgency: 2,
              ...(stop.runs[0] === undefined ? {} : { about: { kind: 'task' as const, ref: stop.runs[0].task } }),
              raisedBy: 'daemon',
            },
            { requestId: `money-item:${stop.key}`, raiseKey: key },
          );
        } catch (error) {
          input.warn?.('a money item could not be raised', { stop: stop.key, error: String(error) });
        }
      const wanted = new Set(stops.map(stop => `loops.money:${stop.key}`));
      const open = await asks.find({ keyPrefix: 'loops.money:', state: ['open'], limit: 100 });
      const memory = input.inMemory?.() ?? new Set<string>();
      for (const item of open.rows)
        try {
          const full = await asks.show(item.id);
          // An item of a stop that only memory holds is not "settled": it stays open until the record is written.
          if (full?.raiseKey !== undefined && memory.has(full.raiseKey.slice('loops.money:'.length))) continue;
          if (
            full?.raiseKey !== undefined &&
            !(await (input.continuation?.(full.raiseKey.slice('loops.money:'.length)) ?? true))
          )
            continue;
          if (
            full?.raiseKey !== undefined &&
            !(input.recoveryPending === undefined
              ? wanted.has(full.raiseKey)
              : await input.recoveryPending(full.raiseKey.slice('loops.money:'.length)))
          )
            await asks.close(item.id, { reason: 'approved' }, { requestId: `money-closed:${full.raiseKey}` });
        } catch (error) {
          input.warn?.('a money item could not be settled', { item: item.id, error: String(error) });
        }
    },
  };
}
