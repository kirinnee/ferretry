import type { AsksApiV2 } from './api.ts';
import { ASK_STATES, type AskKind, type CloseInput } from './input.ts';
import type { AskId } from './ids.ts';
import { oneOffKey, oneOffProducerKey } from './topics.ts';

/** What a producer of one-off requests holds of Asks to find its own requests again and end them. */
export type OneOffAsks = Pick<AsksApiV2, 'find' | 'show' | 'close'>;

/** One request still open: the ask that carries it, and the producer's own key it was made for. */
export interface OpenRequest {
  readonly id: AskId;
  readonly key: string;
  /** The ferret the ask names, or `''`. */
  readonly ferret: string;
}

/**
 * The highest ask number there is NOW, over every state: the line a restart sweep draws before it lists anything. An ask numbered above
 * it was raised after the line was drawn (ask numbers only grow), so it belongs to work this process is doing now, never to one that
 * ended while the daemon was down, and the sweep leaves it alone. `0` when there is none. A clock that stepped back can only make the
 * line LOWER than the newest ask, which leaves a request open until the next sweep and never closes a live one.
 */
export async function askCutoff(asks: Pick<AsksApiV2, 'find'>): Promise<number> {
  let highest = 0;
  for (const state of ASK_STATES) {
    const [row] = (await asks.find({ state: [state], sort: '-at', limit: 1 })).rows;
    if (row !== undefined) highest = Math.max(highest, Number(row.id.slice(1)));
  }
  return highest;
}

/**
 * A producer's line, drawn when it is built (before it can raise anything) and used by every sweep it runs: the requests it raised
 * itself since are never swept. A line that could not be drawn then is drawn when the sweep asks, which is later but still before the
 * sweep lists anything.
 */
export class SweepLine {
  readonly #drawn: Promise<number | undefined>;

  constructor(private readonly asks: Pick<AsksApiV2, 'find'>) {
    this.#drawn = askCutoff(asks).catch(() => undefined);
  }

  async cutoff(): Promise<number> {
    return (await this.#drawn) ?? (await askCutoff(this.asks));
  }
}

/** A restart sweep reads at most this many pages of one request kind (each at most 200): a producer holds far fewer. */
const MAX_PAGES = 25;

/**
 * Every request a producer still has open under its keys that start with `prefix`: the asks themselves (of `kinds`) AND the one-off
 * agendas made for them, found by key and never through each other, so a request whose notice was dismissed, or whose agenda was
 * closed, is still found by the half that is left. One entry per producer key (the ask wins over its agenda). The producer closes the
 * ones whose thing has ended. With a `cutoff` (see {@link askCutoff}) only a request that existed BEFORE it is returned: one with a
 * half raised after it is a request somebody is making now.
 */
export async function openRequests(
  asks: Pick<AsksApiV2, 'find' | 'show'>,
  prefix: string,
  kinds: readonly AskKind[],
  cutoff?: number,
): Promise<readonly OpenRequest[]> {
  const found = new Map<string, OpenRequest>();
  const after = new Set<string>();
  const walk = async (keyPrefix: string, type?: readonly AskKind[]): Promise<void> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix,
        ...(type === undefined ? {} : { type: [...type] }),
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await asks.show(row.id);
        const key = oneOffProducerKey(full?.raiseKey) ?? full?.raiseKey;
        if (full !== undefined && key !== undefined && cutoff !== undefined && Number(full.id.slice(1)) > cutoff)
          after.add(key);
        if (full !== undefined && key !== undefined && !found.has(key))
          found.set(key, { id: full.id, key, ferret: full.from ?? '' });
      }
      if (page.next === null) return;
      cursor = page.next;
    }
  };
  await walk(prefix, kinds);
  await walk(oneOffKey(prefix));
  return [...found.values()].filter(request => !after.has(request.key));
}

/**
 * Ends one request wherever it is still open: its ask (by the producer's key) and its one-off agenda (by `oneOffKey`). Idempotent and
 * total: a half already closed, or never made, is left alone, so either interrupted order of a close finishes on the next call.
 */
export async function closeRequest(asks: OneOffAsks, key: string, close: CloseInput, requestId: string): Promise<void> {
  for (const [name, raiseKey] of [
    ['ask', key],
    ['agenda', oneOffKey(key)],
  ] as const) {
    const page = await asks.find({ key: raiseKey, state: ['open'], limit: 1 }).catch(() => undefined);
    const [row] = page?.rows ?? [];
    if (row !== undefined)
      await asks.close(row.id, close, { requestId: `${requestId}:${name}` }).catch(() => undefined);
  }
}
