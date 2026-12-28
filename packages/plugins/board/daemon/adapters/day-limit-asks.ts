import { createHash } from 'node:crypto';
import { ASK_STATES, type AsksApiV2, clipAtWord, idInWords } from '@ferretry/core-asks/contract/v2';
import type { NoPriceToday } from '../../contract/index.ts';
import {
  DAY_LIMIT,
  dayOfEntry,
  type DayLimitItems,
  type DayStanding,
  GO_ON,
  noPriceWords,
  uncertainWords,
  WAIT,
} from '../lib/work/day-limit.ts';
import { allRows, boardKeyOf, entryOfKey } from './asks.ts';

const requestIdOf = (verb: string, key: string): string =>
  `board.${verb}.${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

/** The most ferrets an item names: every project may bring its own ten, and the item says how many more there are. */
const MOST_NAMED = 10;

/** A model by its own name: a list writes some as `maker/name`, which reads as a path. */
const modelWords = (model: string): string => clipAtWord(model.slice(model.lastIndexOf('/') + 1), 60);

/** How the question ends for good, said only when prices are all that is missing: no price helps a ferret whose use could not be read. */
const endsWith = (found: NoPriceToday): readonly string[] => {
  if (found.onlyPricesMissing !== true) return [];
  const one = found.count === found.ferrets.length && new Set(found.ferrets.map(each => each.model)).size === 1;
  return [
    `- To stop this question, set a price for ${one ? 'that model' : 'each of their models'} under Settings › Model pricing.`,
  ];
};

/** The day's one question about a limit that cannot be checked. The answer is kept in the item: the board has no second copy. */
export class DayLimitAsks implements DayLimitItems {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raiseAgenda' | 'find' | 'show' | 'close'>,
    /** What a ferret is called, or nothing when nobody knows a name. */
    private readonly nameOf: (ferret: string) => Promise<string | undefined>,
  ) {}

  async standing(day: string): Promise<DayStanding> {
    return (await this.asked(day)).standing;
  }

  async raise(day: string, found: NoPriceToday): Promise<void> {
    if (this.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
    const { standing, count } = await this.asked(day);
    if (standing !== 'none') return;
    const key = boardKeyOf(`${DAY_LIMIT}${day}:n${String(count + 1)}`);
    const words = noPriceWords(found.count);
    const uncertain = uncertainWords(found.uncertain);
    await this.asks.raiseAgenda(
      {
        agenda: {
          title: `${words}: go on today?`,
          premise: `${words}, so the limit cannot be checked. You set it for what one day may cost.`,
          context: [
            ...(await this.named(found)),
            ...(uncertain === '' ? [] : [`- ${uncertain}.`]),
            ...endsWith(found),
          ].join('\n'),
          whereWeAre: 'Tasks wait: the Board starts nothing more by itself. A task you start yourself always starts.',
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  {
                    id: GO_ON,
                    label: 'Go on for today',
                    detail: 'Work starts again. The costs that are known still count toward your limit.',
                  },
                  { id: WAIT, label: 'Wait until tomorrow', detail: 'The Board starts nothing more by itself today.' },
                ],
                recommended: GO_ON,
                why: 'Your limit still stops the work once the known costs reach it.',
              },
              after: 'Your answer holds for today only, also when another ferret has no known price later today.',
            },
          ],
          links: { tasks: [], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: requestIdOf('day-limit', key), raiseKey: key },
    );
  }

  async withdraw(keep: string | undefined): Promise<void> {
    for (const { id } of await allRows(this.asks, { keyPrefix: boardKeyOf(DAY_LIMIT), state: ['open'] })) {
      const day = dayOfEntry(entryOfKey((await this.asks.show(id))?.raiseKey ?? ''));
      if (day === undefined || day === keep) continue;
      await this.asks.close(
        id,
        { reason: 'withdrawn', note: 'Nothing is left to answer: every cost is known again, or that day is over.' },
        { requestId: requestIdOf('day-limit-close', id) },
      );
    }
  }

  /** The day's questions: how many there were, and how the day stands. One the board took back itself decides nothing. */
  private async asked(day: string): Promise<{ readonly standing: DayStanding; readonly count: number }> {
    const rows = await allRows(this.asks, { keyPrefix: boardKeyOf(`${DAY_LIMIT}${day}:`), state: [...ASK_STATES] });
    let standing: DayStanding = 'none';
    for (const { id } of rows) {
      const ask = await this.asks.show(id);
      if (ask === undefined || ask.closeReason === 'withdrawn') continue;
      const answer = ask.answer as { readonly choice?: unknown } | undefined;
      if (answer?.choice === GO_ON) return { standing: 'go-on', count: rows.length };
      standing = ask.state === 'open' ? 'open' : 'left';
    }
    return { standing, count: rows.length };
  }

  /** One line for each ferret that is named, with its model, and how many more there are. */
  private async named(found: NoPriceToday): Promise<readonly string[]> {
    const lines: string[] = [];
    for (const { ferret, model } of found.ferrets.slice(0, MOST_NAMED)) {
      const known = (await this.nameOf(ferret).catch(() => undefined)) ?? '';
      // One whose name is only an id is as good as unnamed.
      const name = known === '' || idInWords(known) !== undefined ? 'A ferret' : clipAtWord(known, 60);
      lines.push(model === undefined ? `- ${name}` : `- ${name}, on the model ${modelWords(model)}`);
    }
    const more = found.count - lines.length;
    return more > 0 ? [...lines, `- and ${String(more)} more`] : lines;
  }
}
