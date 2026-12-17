import { AskIdSchema, type AskRow, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { InstantSchema } from '@ferretry/std';
import { instantMs, type RawWork, askKey } from '../lib/documents.ts';
import type { WorkSource, WorkSourceAnswer, WorkSourceSearch, WorkSourceTexts } from '../../../contract/index.ts';

/** What work search needs of Asks: one page of summary rows at a time. */
export type AsksSourcePort = Pick<AsksApiV2, 'find' | 'show' | 'search'>;

/** A query that is an ask's own reference (`^A12`, `A12`, `!A12`): it names ONE ask. */
const NAMED = /^[!^]?A([1-9][0-9]{0,8})$/iu;

/** The states work search lists: every ask the owner may still look for. */
const STATES = ['open', 'answered', 'dismissed', 'archived'] as const;

/** The most pages one listing reads (200 rows each): work search indexes recent asks, never the whole history. */
const MAX_PAGES = 25;

/** Where an ask stands, in the words the Inbox uses. */
const standing = (ask: AskRow): string =>
  ask.state === 'open' ? 'open' : ask.state === 'answered' ? 'answered' : 'closed';

/** An ask as work: its title and the one-line summary its row carries (the body is a point read, never a list's). */
const asWork = (ask: AskRow, found: RawWork['fields'] = [], touchedAt: string = ask.at): RawWork => ({
  key: askKey(ask.id),
  kind: 'ask',
  updatedAtMs: instantMs(touchedAt),
  identity: {
    kind: 'ask',
    id: ask.id,
    ferret: ask.from ?? 'owner',
    title: ask.title,
    state: ask.state === 'open' ? 'open' : 'closed',
    standing: standing(ask),
    updatedAt: InstantSchema.parse(touchedAt),
  },
  fields: [
    ['id', ask.id],
    ['title', ask.title],
    ...(ask.summary === undefined ? [] : [['summary', ask.summary] as const]),
    ...found,
  ],
});

/**
 * Every page of asks, newest first, up to the bound. DECLARED GAP: only the newest 5,000 asks are listed (and
 * their text is the title and summary): an older ask is found by its reference, which is a point `show`, not by words.
 */
async function listed(asks: AsksSourcePort): Promise<readonly AskRow[]> {
  const rows: AskRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const read = await asks.find({
      state: [...STATES],
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    });
    rows.push(...read.rows);
    if (read.next === null) break;
    cursor = read.next;
  }
  return rows;
}

/**
 * The asks as a work source, read through the Asks port. The port hands back fresh rows each time, so a piece of work is
 * kept as the same object while its row reads the same: the service re-indexes by identity.
 */
export function asksSource(asks: AsksSourcePort): WorkSource {
  const kept = new Map<string, { readonly signature: string; readonly work: RawWork }>();
  const search = asks.search?.bind(asks);
  return {
    id: 'asks',
    holds: 'ask',
    // The agenda's own full-text index finds the candidates, in a bounded read: a search never lists the asks.
    ...(search === undefined
      ? {}
      : {
          // read-scoped: none — Asks answers masked text; the service masks every candidate again before it shows or ranks it
          search: async (request: WorkSourceSearch): Promise<WorkSourceAnswer> => {
            const answer = await search(
              {
                q: request.q,
                state: request.state,
                limit: request.limit,
                ...(request.closedSince === undefined ? {} : { closedSince: request.closedSince }),
                ...(request.olderOnly === true ? { olderOnly: true } : {}),
                ...(request.named === undefined ? {} : { named: request.named }),
                ...(request.topic === undefined ? {} : { topic: request.topic }),
                ...(request.caller === undefined ? {} : { caller: request.caller }),
              },
              { deadline: request.deadline },
            );
            return {
              works: answer.hits.map(hit => ({
                work: asWork(
                  hit.ask,
                  [
                    ['body', hit.body],
                    ['note', hit.tabs],
                  ],
                  // The one instant the window and the answer both use (when the ask closed, else when it was raised).
                  hit.updatedAt,
                ),
                relevance: hit.relevance,
                ...(hit.named === true ? { named: true as const } : {}),
                ...(hit.long === true ? { long: true as const } : {}),
              })),
              more: answer.more,
              partial: answer.partial,
            };
          },
        }),
    // The texts a candidate did not carry, whole, for the answer's page: the same search, for these asks, judged and authorized alike.
    ...(search === undefined
      ? {}
      : {
          // read-scoped: none — Asks answers masked text; the service masks it again before it cuts a line from it
          texts: async (request: WorkSourceTexts): Promise<ReadonlyMap<string, RawWork['fields'] | null>> => {
            const answer = await search(
              {
                q: request.q,
                state: 'all',
                limit: request.ids.length,
                whole: [...request.ids],
                ...(request.caller === undefined ? {} : { caller: request.caller }),
              },
              { deadline: request.deadline },
            );
            return new Map(
              answer.hits.map(hit => [
                hit.ask.id,
                // Masked, the ask no longer holds the words: it reads like an ask that never matched.
                hit.gone === true
                  ? null
                  : [
                      ['body', hit.body],
                      ['note', hit.tabs],
                    ],
              ]),
            );
          },
        }),
    lookup: async query => {
      const number = NAMED.exec(query.trim())?.[1];
      if (number === undefined) return [];
      const ask = await asks.show(AskIdSchema.parse(`A${number}`));
      return ask === undefined ? [] : [asWork(ask)];
    },
    list: async () => {
      const present = new Set<string>();
      const works = (await listed(asks)).map(ask => {
        const work = asWork(ask);
        const signature = JSON.stringify(ask);
        const before = kept.get(work.key);
        present.add(work.key);
        if (before?.signature === signature) return before.work;
        kept.set(work.key, { signature, work });
        return work;
      });
      for (const key of [...kept.keys()]) if (!present.has(key)) kept.delete(key);
      return works;
    },
  };
}
