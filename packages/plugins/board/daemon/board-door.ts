/**
 * THE ONE DOOR BETWEEN THE BOARD AND THE OWNER'S AGENDA (docs/board.md "The program raises nothing by itself"). An item is a ferret's. Of all the Board has to
 * say, two kinds are written into Asks, and nothing else of the Board can raise anything there:
 *
 *   - `money`: the owner's own limit for one day cannot be checked. No ferret may answer that, so it is the one item the Board raises.
 *   - `yes`: the open question for the owner's yes to a plan or a design. It is no item: it is seen on an item of the ferret that leads the task, and on the
 *     task's page, and while no item shows it, it is in no list and rings nothing.
 *
 * Every other kind goes the `road` (`lib/work/one-road.ts`): its ferret is told once, else the one above it, else it stands on the task. A new kind has no way
 * at all until it has its row here.
 */
import { createHash } from 'node:crypto';
import type { AgendaRaise, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { boardKeyOf, type LeadsAbove, seenOnItemOf } from './adapters/asks.ts';
import type { Road, RoadEnd, RoadWord } from './lib/work/one-road.ts';

/** What the Board has something to say about, by the first word of its key (`spec:F1:v2`), and which way it goes. */
export const BOARD_KINDS = {
  'day-limit': 'money',
  spec: 'yes',
  design: 'yes',
  /** The result of a job nobody told, and what the owner answered on one. */
  result: 'road',
  said: 'road',
  /** Files were changed with no plan or no second look, and the ferret has stopped. */
  'built-first': 'road',
  /** A plan or a design waits for the owner's yes and no item shows it. */
  'not-shown': 'road',
  /** What the owner decided about a plan reached nobody. */
  'lead-line': 'road',
  /** Pull requests that wait for a merge, or that no ferret took. */
  'pull-notices': 'road',
  /** Whether the ferrets of a topic ask the owner each time. */
  autonomy: 'road',
  /** What Loops has to say (`others-words.ts`). */
  'loop-result': 'road',
  'loop-stuck': 'road',
} as const satisfies Record<string, 'money' | 'yes' | 'road'>;

type Kinds = typeof BOARD_KINDS;
export type BoardKind = keyof Kinds;
export type RaisedKind = { [Kind in BoardKind]: Kinds[Kind] extends 'road' ? never : Kind }[BoardKind];
export type RoadKind = Exclude<BoardKind, RaisedKind>;

/** What of Asks the rest of the Board has: everything but the ways to raise something. */
export type BoardAsks = Omit<AsksApiV2, 'raise' | 'raiseAgenda' | 'raiseRequest' | 'notify' | 'oneOff'>;

export interface RaisedItem {
  /** Its key without the Board's own beginning: `spec:F1:v2`. The same entry is one question for ever. */
  readonly entry: string;
  readonly item: AgendaRaise;
  /** Whoever leads the task it is about, a person too: only an item of that one, or of a lead above it, may show a question for a yes. */
  readonly ferret?: string;
}
/** A question for a yes always says who leads its task, or that nobody does: it never stands by itself. */
type RaisedAs<Kind extends RaisedKind> = Kinds[Kind] extends 'yes'
  ? RaisedItem & { readonly ferret: string | undefined }
  : RaisedItem;
/** Whose item shows the question about a task nobody leads: no ferret has this name, so it stays on the task's page. */
const NOBODY = 'nobody';

export interface BoardDoor {
  /** Rejects when it could not be raised: the caller must not say that the owner is asked. */
  readonly raise: <Kind extends RaisedKind>(kind: Kind, item: RaisedAs<Kind>) => Promise<void>;
  /** One look along the road for all that is to be said about one kind now; asked again on the caller's clock while a word is `waiting`. */
  readonly look: (kind: RoadKind, words: readonly RoadWord[]) => Promise<ReadonlyMap<string, RoadEnd>>;
  /** Hands on words that are only to be read, to the end of the road. Rejects when nobody has them yet, so that they come again. */
  readonly hand: (kind: RoadKind, word: RoadWord) => Promise<void>;
  readonly begun: Road['begun'];
}

/** A word that is only to be read is through in a few steps: one for each ferret above it, and the task. */
const MOST_STEPS = 20;

const checked = (kind: BoardKind, key: string): string => {
  if (!key.startsWith(`${kind}:`)) throw new Error(`"${key}" is no key of the Board's ${kind}`);
  return key;
};

export const boardDoor = (needs: {
  readonly asks: Pick<AsksApiV2, 'raiseAgenda'>;
  readonly above: LeadsAbove;
  readonly road: Road;
}): BoardDoor => {
  const look: BoardDoor['look'] = async (kind, words) => {
    for (const { key } of words) checked(kind, key);
    return await needs.road.look(words);
  };
  return {
    raise: async (kind, { entry, item, ferret }: RaisedItem) => {
      if (needs.asks.raiseAgenda === undefined) throw new Error('this build has no agenda to raise it on');
      const raiseKey = boardKeyOf(checked(kind, entry));
      const leads = BOARD_KINDS[kind] === 'yes' ? (ferret ?? NOBODY) : undefined;
      const digest = createHash('sha256').update(raiseKey).digest('hex').slice(0, 40);
      await needs.asks.raiseAgenda(
        item,
        {
          ...{ requestId: `board.${kind}.${digest}`, raiseKey },
          ...(leads === undefined ? {} : await seenOnItemOf(leads, needs.above)),
        },
        leads,
      );
    },
    look,
    hand: async (kind, word) => {
      for (let step = 0; step < MOST_STEPS; step += 1)
        if ((await look(kind, [word])).get(word.key) !== 'waiting') return;
      throw new Error(`what is to be said about ${word.task} could not be handed on yet`);
    },
    begun: needs.road.begun,
  };
};
