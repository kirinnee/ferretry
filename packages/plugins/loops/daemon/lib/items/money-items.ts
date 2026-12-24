/** One durable question for a money scope. Day holds never disappear automatically at midnight. */
import { clipAtWord, NOTICE_LINE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import type { MoneyStop } from '../rounds/money-store.ts';

export function moneyItems(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  readonly displayZone: () => string | undefined;
}): { reconcile(stops: readonly MoneyStop[]): Promise<void> } {
  return {
    reconcile: async stops => {
      const asks = input.asks();
      if (asks === undefined) return;
      for (const stop of stops) {
        const key = `loops.money:${stop.key}`;
        if ((await asks.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 })).rows.length > 0)
          continue;
        const day = stop.scope.endsWith('-day');
        const context = [
          stop.sentence,
          ...stop.runs.map(run => `Task ${run.task}: work is kept in \`${run.folder}\`.`),
          ...(day
            ? [
                `The day turns ${zonedWords(stop.resetsAtMs, input.displayZone() ?? stop.timeZone, true)}. It stays stopped until you choose.`,
              ]
            : []),
          'Raise the limit in Settings, then allow more money from the app on a paired device.',
          'Or choose New spec or Drop it on the task. More rounds keeps the money already used today.',
        ].join('\n');
        await asks.raise(
          {
            kind: 'reply',
            title: 'Loops stopped at their money limit',
            why: clipAtWord(stop.sentence, NOTICE_LINE_LENGTH),
            context,
            urgency: 2,
            about: { kind: 'task', ref: stop.runs[0]?.task ?? stop.subject },
            raisedBy: 'daemon',
          },
          { requestId: `money-item:${stop.key}`, raiseKey: key },
        );
      }
      const wanted = new Set(stops.map(stop => `loops.money:${stop.key}`));
      const open = await asks.find({ keyPrefix: 'loops.money:', state: ['open'], limit: 100 });
      for (const item of open.rows) {
        const full = await asks.show(item.id);
        if (full?.raiseKey !== undefined && !wanted.has(full.raiseKey))
          await asks.close(item.id, { reason: 'approved' }, { requestId: `money-closed:${full.raiseKey}` });
      }
    },
  };
}
