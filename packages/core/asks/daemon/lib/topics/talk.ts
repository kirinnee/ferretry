import {
  type AgendaRound,
  type AskRef,
  type ItemTalk,
  type ItemTalkEntry,
  MAX_KEPT_ANSWERS,
} from '../../../contract/v2/index.ts';
import { planAskRow, type Plan } from '../store/queries.ts';
import type { AskDb } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';
import { type StoredAgenda, numberOf } from './service-parts.ts';
import type { ObjectDb } from './statements.ts';
import { planObject } from './statements.ts';
import { roundsWithReply } from './rounds-with-reply.ts';

/** What a version said, whole or cut down: one row each, oldest first. */
const SAID = `SELECT v, at,
    json_extract(content_json, '$.document.whereWeAre') AS words,
    coalesce(json_extract(content_json, '$.document.page.need'), json_extract(content_json, '$.said.need')) AS need,
    coalesce(json_extract(content_json, '$.said.round'), json_array_length(content_json, '$.document.rounds') - 1) AS round,
    json_extract(content_json, '$.by') AS by
  FROM ask_versions WHERE ask_id = ?`;

/** So many rows at once: a read of the store carries at most 256 KiB. */
const ROWS = 40;
const planSaid = (id: number, after: number): Plan => ({
  sql: `${SAID} AND v > ? ORDER BY v LIMIT ${String(ROWS)}`,
  params: [id, after],
});

export interface SaidRow {
  readonly v: number;
  readonly at: string;
  readonly words: string | null;
  readonly need: string | null;
  readonly round: number | null;
  readonly by: string | null;
}

/** How many different answers stand in each round: what the number on "History" is made of, without reading a word of them. */
export const planSaidCounts = (id: number): Plan => ({
  sql: `SELECT round, count(*) AS n FROM (
      SELECT round, words, need,
        lag(words) OVER (PARTITION BY round ORDER BY v) AS words_before,
        lag(need) OVER (PARTITION BY round ORDER BY v) AS need_before,
        row_number() OVER (PARTITION BY round ORDER BY v) AS nth
      FROM (${SAID}))
    WHERE nth = 1 OR words IS NOT words_before OR need IS NOT need_before
    GROUP BY round`,
  params: [id],
});
export interface SaidCount {
  readonly round: number | null;
  readonly n: number;
}

/** A Got it asks for the press alone; that sentence is no part of an answer. */
const ONLY_THE_PRESS = /^\s*press got it\.?\s*$/iu;

/** What the ferret said, as one text: the need stands under it, unless it is in it already or asks for the press alone. */
const wordsOf = ({ words, need }: SaidRow): string => {
  const said = words ?? '';
  return need === null || ONLY_THE_PRESS.test(need) || said.includes(need) ? said : `${said}\n\n${need}`.trim();
};

type Rounds = readonly Pick<AgendaRound, 'reply'>[];

/** A round the owner answered; one put away (dismissed) gave no answer. */
const answeredRound = (rounds: Rounds, round: number): boolean => {
  const reply = rounds[round - 1]?.reply;
  return reply !== undefined && (reply.answer as { readonly effect?: string } | undefined)?.effect !== 'dismiss';
};

/**
 * The talk in order: what was written before the first reply, then each reply and what was written after it. A reply with a later round and no words
 * kept says so. An item nobody replied to and that was written once has no history: everything of it stands above.
 */
export function talkOf(rows: readonly SaidRow[], rounds: Rounds): readonly ItemTalkEntry[] {
  const entries: ItemTalkEntry[] = [];
  for (let round = 0; round <= rounds.length; round += 1) {
    if (round > 0 && answeredRound(rounds, round)) entries.push({ kind: 'reply', round });
    let last: SaidRow | undefined;
    for (const row of rows) {
      if (row.round !== round) continue;
      // Word for word the same again is one answer: a write that moved a link or a tab said nothing new.
      if (last === undefined || last.words !== row.words || last.need !== row.need)
        entries.push({
          kind: 'answer',
          round,
          at: row.at,
          ...(row.by === null ? {} : { by: row.by }),
          words: wordsOf(row),
        });
      last = row;
    }
    if (last === undefined && round > 0 && round < rounds.length) entries.push({ kind: 'not-kept', round });
  }
  return entries.length === 1 && entries[0]?.kind === 'answer' ? [] : entries;
}

/** How many entries {@link talkOf} gives, from the counts alone. */
export function talkCount(counts: readonly SaidCount[], rounds: Rounds): number {
  const said = new Map(counts.map(each => [each.round, each.n] as const));
  let total = 0;
  for (let round = 0; round <= rounds.length; round += 1) {
    if (round > 0 && answeredRound(rounds, round)) total += 1;
    total += said.get(round) ?? (round > 0 && round < rounds.length ? 1 : 0);
  }
  return total === 1 && !rounds.some((_, at) => answeredRound(rounds, at + 1)) ? 0 : total;
}

/** The talk of an item, or `undefined`: no such item. Read only when History is opened. */
export async function readTalk(ctx: TopicsContext, ref: AskRef): Promise<ItemTalk | undefined> {
  const id = numberOf(ref);
  const [rows, objects] = await ctx.deps.store.together([planAskRow(id), planObject(id)]);
  const row = (rows as readonly AskDb[])[0];
  const object = (objects as readonly ObjectDb[])[0];
  if (row?.kind !== 'agenda' || object === undefined) return undefined;
  const said: SaidRow[] = [];
  for (;;) {
    const page = await ctx.deps.store.rows<SaidRow>(planSaid(id, said.at(-1)?.v ?? 0));
    said.push(...page);
    if (page.length < ROWS || said.length >= MAX_KEPT_ANSWERS) break;
  }
  return { entries: talkOf(said, roundsWithReply(row, JSON.parse(object.body_json) as StoredAgenda)), older: (said[0]?.v ?? 1) > 1 };
}
