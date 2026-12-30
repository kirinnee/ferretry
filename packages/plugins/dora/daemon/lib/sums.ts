/** Money and tokens added up. A price nobody knows never becomes 0: it leaves the sum a floor that says why. Pure. */
import type { BetweenSpend, TimeBetween } from '@ferretry/plugin-usage/contract';
import type { Spend, WishPart } from '../../contract/index.ts';
import type { Range } from './clock.ts';

/** `undefined` with nothing in it: "nothing was read" and "it cost 0" are two things. */
export function addUp(rows: readonly Spend[]): Spend | null {
  if (rows.length === 0) return null;
  const priced = rows.flatMap(({ usdMicros }) => (usdMicros === null ? [] : [usdMicros]));
  const why = rows.find(row => row.why !== undefined)?.why;
  const sum = (key: 'inputTokens' | 'cachedInputTokens' | 'outputTokens'): number =>
    rows.reduce((total, row) => total + row[key], 0);
  return {
    usdMicros: priced.length === 0 ? null : Math.round(priced.reduce((total, micros) => total + micros, 0)),
    ...(why === undefined ? {} : { why }),
    inputTokens: sum('inputTokens'),
    cachedInputTokens: sum('cachedInputTokens'),
    outputTokens: sum('outputTokens'),
  };
}

const NO_PRICE = 'Some of it has no known price.';
const spendOf = (
  { usdMicros, why, inputTokens, cachedInputTokens, outputTokens }: BetweenSpend,
  doubt?: string,
): Spend => {
  const reason = why ?? (usdMicros === null ? NO_PRICE : undefined) ?? doubt;
  return {
    usdMicros: usdMicros === null ? null : Math.max(0, Math.round(usdMicros)),
    ...(reason === undefined ? {} : { why: reason }),
    inputTokens: Math.max(0, inputTokens),
    cachedInputTokens: Math.max(0, cachedInputTokens),
    outputTokens: Math.max(0, outputTokens),
  };
};

const covers = (ranges: readonly Range[], { from, to }: Range): boolean =>
  ranges.some(range => range.from <= from && to <= range.to);
const touches = (ranges: readonly Range[], { from, to }: Range): boolean =>
  ranges.some(range => range.from < to && from < range.to);

const OLD_TURNS = 'Its oldest turns are kept only as one sum, and not all of them were on this task.';

/** What one ferret's turns cost here, by what the task was at when a turn began, and what belongs to several tasks at once. */
export interface FerretSpend {
  readonly here: Spend | null;
  readonly several: Spend | null;
  readonly byPart: readonly { readonly part: WishPart; readonly spend: Spend }[];
}

export function spendOfFerret(
  read: TimeBetween,
  here: readonly Range[],
  several: readonly Range[],
  partAt: (when: number) => WishPart,
): FerretSpend {
  const within = (ranges: readonly Range[], when: number): boolean =>
    ranges.some(({ from, to }) => when >= from && when < to);
  const mine: Spend[] = [];
  const shared: Spend[] = [];
  const byPart: { part: WishPart; spend: Spend }[] = [];
  let doubt = read.costWhy;
  for (const turn of read.turns) {
    if (within(several, turn.at)) shared.push(spendOf(turn, read.costWhy));
    else if (within(here, turn.at)) {
      const spend = spendOf(turn, read.costWhy);
      mine.push(spend);
      byPart.push({ part: partAt(turn.at), spend });
    }
  }
  const { older } = read;
  if (older !== undefined) {
    if (covers(here, older)) mine.push(spendOf(older, read.costWhy));
    else if (touches(here, older) || touches(several, older)) {
      // The one sum cannot be cut to the part that was here: it is said apart, and what is counted is a floor.
      shared.push(spendOf(older, OLD_TURNS));
      doubt ??= OLD_TURNS;
    }
  }
  const total = addUp(mine);
  return {
    // Nothing priced and a reason why is "not known", which is not the same as a ferret that asked no model anything.
    here:
      total === null
        ? doubt === undefined
          ? null
          : { usdMicros: null, why: doubt, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
        : total.why === undefined && doubt !== undefined
          ? { ...total, why: doubt }
          : total,
    several: addUp(shared),
    byPart,
  };
}
