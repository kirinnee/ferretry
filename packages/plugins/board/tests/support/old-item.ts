/** An item as the Board raised it before it stopped (docs/board.md "The program raises nothing by itself"): it can stand open in a home, and what is answered on it still counts. */
import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { Task } from '../../contract/index.ts';
import { boardKeyOf } from '../../daemon/adapters/asks.ts';
import { type BoardDoor, boardDoor } from '../../daemon/board-door.ts';

export interface OldItem {
  readonly task: Pick<Task, 'id' | 'title' | 'owner'>;
  readonly title?: string;
  readonly topic?: string;
  readonly premise?: string;
  readonly context?: string;
  readonly presses?: readonly { readonly id: string; readonly label: string; readonly detail: string }[];
  readonly after?: string;
}

export const raiseOld = async (asks: Pick<AsksApiV2, 'raiseAgenda'>, entry: string, item: OldItem): Promise<string> => {
  const [first, ...more] = item.presses ?? [];
  const id = await asks.raiseAgenda?.(
    {
      agenda: {
        title: item.title ?? 'Done: something',
        ...(item.topic === undefined ? {} : { topic: AskIdSchema.parse(item.topic) }),
        premise: item.premise ?? 'It is finished.',
        context: item.context ?? '',
        whereWeAre: 'It is finished.',
        rounds: [
          {
            action:
              first === undefined || more.length === 0
                ? { type: 'got-it' }
                : { type: 'choice', options: [first, ...more], recommended: first.id, why: 'It is the usual way.' },
            after: item.after ?? 'It goes away.',
          },
        ],
        links: { tasks: [item.task.id], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: `old.${entry.replaceAll(/[^A-Za-z0-9]/gu, '-')}`, raiseKey: boardKeyOf(entry) },
    item.task.owner,
  );
  if (id === undefined) throw new Error('there is no agenda');
  return id;
};

/** The one door over these Asks, with nobody above anybody; what goes the road is noted. */
export const doorTo = (asks: Pick<AsksApiV2, 'raiseAgenda'>, said: string[] = []): BoardDoor =>
  boardDoor({
    asks,
    above: async () => [],
    road: {
      look: async words => {
        said.push(...words.map(word => word.key));
        return new Map(words.map(word => [word.key, 'settled']));
      },
      begun: async () => false,
    },
  });
