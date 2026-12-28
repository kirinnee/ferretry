import {
  type AgendaRound,
  type AskRef,
  type ItemTalk,
  type ItemTalkEntry,
  MAX_KEPT_ANSWERS,
  MAX_TALK_CHARS,
} from '../../../contract/v2/index.ts';
import { planAskRow, type Plan } from '../store/queries.ts';
import type { AskDb } from '../store/rows.ts';
import { AskUnavailableError } from '../store/ports.ts';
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

/** So many rows at once, and half as many each time they weigh more than one read of the store carries (256 KiB). */
const ROWS = 40;
const planSaid = (id: number, before: number, rows: number): Plan => ({
  sql: `${SAID} AND v < ? ORDER BY v DESC LIMIT ${String(rows)}`,
  params: [id, before],
});
const isTooLarge = (error: unknown): boolean =>
  error instanceof AskUnavailableError && error.failure.kind === 'too-large';

/** All that is kept of what was said, oldest first: `keep-words.ts` bounds it to {@link MAX_KEPT_ANSWERS} versions and the last one of every round. */
async function saidOf(ctx: TopicsContext, id: number): Promise<readonly SaidRow[]> {
  const said: SaidRow[] = [];
  let rows = ROWS;
  for (;;) {
    try {
      const page = await ctx.deps.store.rows<SaidRow>(planSaid(id, said.at(-1)?.v ?? Number.MAX_SAFE_INTEGER, rows));
      said.push(...page);
      if (page.length < rows) break;
    } catch (error) {
      if (!isTooLarge(error) || rows === 1) throw error;
      rows = Math.ceil(rows / 2);
    }
  }
  return said.reverse();
}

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
    GROUP BY round ORDER BY round LIMIT ${String(MAX_ROUNDS)}`,
  params: [id],
});
/** More rounds than an item can have: the store wants a list to say its end. */
const MAX_ROUNDS = 10_000;
export interface SaidCount {
  readonly round: number | null;
  readonly n: number;
}

/** A Got it asks for the press alone; that sentence is no part of an answer, by itself or as the last paragraph of one. */
const ONLY_THE_PRESS = /^\s*press got it\.?\s*$/iu;
const PRESS_AT_END = /\n\n[ \t]*press got it\.?\s*$/iu;

/** What the ferret said, as one text: the need stands under it, unless it is in it already or asks for the press alone. */
const wordsOf = ({ words, need }: SaidRow): string => {
  const said = (words ?? '').replace(PRESS_AT_END, '');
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
export function talkOf(
  rows: readonly SaidRow[],
  rounds: Rounds,
  /** Whose item it is: who wrote what was kept before a version said it. */
  lead: string,
  /** The item is a Request for a code: what was typed is nobody's to read. */
  held = false,
): readonly ItemTalkEntry[] {
  const entries: ItemTalkEntry[] = [];
  for (let round = 0; round <= rounds.length; round += 1) {
    if (round > 0 && answeredRound(rounds, round))
      entries.push({ kind: 'reply', round, ...(held ? { held: true as const } : {}) });
    let last: SaidRow | undefined;
    for (const row of rows) {
      if (row.round !== round) continue;
      // Word for word the same again is one answer: a write that moved a link or a tab said nothing new.
      if (last === undefined || last.words !== row.words || last.need !== row.need)
        entries.push({
          kind: 'answer',
          round,
          at: row.at,
          by: row.by ?? lead,
          words: wordsOf(row),
        });
      last = row;
    }
    if (last === undefined && round > 0 && round < rounds.length) entries.push({ kind: 'not-kept', round, by: lead });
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
  const said = await saidOf(ctx, id);
  const rounds = roundsWithReply(row, JSON.parse(object.body_json) as StoredAgenda);
  const entries = talkOf(said, rounds, row.from_ferret ?? row.raiser, asksForACode(object.request_json));
  const from = fitsFrom(entries);
  // Only what is sent is masked, whole entries of it; a mask that fails fails the read, so no unmasked word leaves.
  return { entries: await masked(ctx, entries.slice(from)), left: from, older: (said[0]?.v ?? 1) > 1 };
}

const asksForACode = (request: string | null): boolean =>
  request !== null && (JSON.parse(request) as { readonly cause?: string }).cause === 'code';

/** A saved secret that a ferret wrote back never leaves with its words, also one saved after they were written. */
async function masked(ctx: TopicsContext, entries: readonly ItemTalkEntry[]): Promise<readonly ItemTalkEntry[]> {
  if (ctx.deps.mask === undefined) return entries;
  const words = await ctx.deps.mask(entries.map(each => (each.kind === 'answer' ? each.words : '')));
  return entries.map((each, at) => (each.kind === 'answer' ? { ...each, words: words[at] ?? '' } : each));
}

/** Where the newest entries begin that fit in one answer. */
export function fitsFrom(entries: readonly ItemTalkEntry[], most: number = MAX_TALK_CHARS): number {
  let chars = 0;
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const each = entries[at];
    chars += each?.kind === 'answer' ? each.words.length : 0;
    if (chars > most) return at + 1;
  }
  return 0;
}
