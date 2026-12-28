/**
 * THE TOPIC CARDS (`GET /v1/topic-overview`): the open topics with where each stands and what waits for the owner, in ONE read that never
 * loads a topic whole. The door is the one every list uses (`asks.find` with the caller), so who may see a topic is decided there.
 *
 * Four small reads, none a read per topic: the open topics (Find), the open items on them (columns only), the closed ones counted by
 * topic (a count of its own: a topic's own read stops at the latest twenty), and the status line of each topic, taken inside SQL from the
 * document and kept in MEMORY by id and version (no stored column), so a second read parses nothing.
 */
import {
  TOPIC_CARD_LINE,
  TOPIC_CARDS_LIMIT,
  type TopicCard,
  type TopicCards,
  type AskRow,
} from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { idNumber, waitingOf } from '../store/rows.ts';
import { TOLD_SQL } from '../../find/plans.ts';
import { onItemSql } from '../hung/statements.ts';
import { markOf } from '../../../contract/v2/index.ts';
import { clipAtWord } from './clip-at-word.ts';
import type { TopicsContext } from './context.ts';

/** The open items of one topic, counted by what decides whose turn it is: a handful of rows per topic, never a row per item (a read answers at most 1 MiB). */
interface OpenGroupDb {
  readonly topic: number;
  readonly waiting: 'owner' | 'ferret';
  readonly snoozed: number;
  /** An item that only says "Got it" asks nothing: it is told, never a question (maleigha and castiel, 2026-12-27). */
  readonly told: number;
  readonly raiser: string;
  /** A ferret's own item with no Request: only that may rest on its lead; a Request or a part's question waits for the owner whoever raised it. */
  readonly may_rest: number;
  readonly n: number;
  readonly changed_at: string;
}
interface DecisionDb {
  readonly topic: number;
  readonly decisions: number;
  readonly last_closed: string | null;
}
interface VersionDb {
  readonly id: number;
  /** The topic's row version: it moves with every write, so a line is kept by it and never read stale (an instant could repeat). */
  readonly version: number;
  /** When the topic's own document was last written. */
  readonly updated_at: string;
}
interface LineDb {
  readonly id: number;
  readonly premise: string | null;
  readonly status: string | null;
}

/**
 * The open items of every open topic, in groups: columns only. WHOSE TURN a group is stays the daemon's one rule ({@link waitingOf}), applied
 * to the group's columns; SQL only counts.
 */
const openItems = (now: string): Plan => ({
  sql: `SELECT o.topic_id AS topic, a.waiting AS waiting, (a.snoozed_until IS NOT NULL AND a.snoozed_until > ?) AS snoozed, ${TOLD_SQL} AS told, COALESCE(a.from_ferret, a.raiser) AS raiser,
          (a.raised_by = 'agent' AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.ask_id = a.id)) AS may_rest,
          count(*) AS n, max(o.updated_at) AS changed_at
        FROM asks t JOIN ask_objects o ON o.topic_id = t.id JOIN asks a ON a.id = o.ask_id
        WHERE t.kind = 'topic' AND t.state = 'open' AND a.state = 'open' AND NOT ${onItemSql('a.id')}
        GROUP BY o.topic_id, a.waiting, (a.snoozed_until IS NOT NULL AND a.snoozed_until > ?), told, COALESCE(a.from_ferret, a.raiser), may_rest`,
  params: [now, now],
});
/** The items the OWNER's answer closed, counted by topic: not dismissed, not a Got it, not a notice read. */
const DECISIONS: Plan = {
  sql: `SELECT o.topic_id AS topic, count(*) AS decisions, max(a.closed_at) AS last_closed
        FROM asks t JOIN ask_objects o ON o.topic_id = t.id JOIN asks a ON a.id = o.ask_id
        WHERE t.kind = 'topic' AND t.state = 'open' AND a.state <> 'open' AND a.answer_json IS NOT NULL
          AND NOT (o.action = 'got-it' AND COALESCE(CASE WHEN json_valid(o.body_json) THEN json_extract(o.body_json, '$.page.type') END, '') <> 'todo')
          AND COALESCE(json_extract(a.answer_json, '$.effect'), '') NOT IN ('dismiss', 'ask-again')
        GROUP BY o.topic_id`,
  params: [],
};
const VERSIONS: Plan = {
  sql: `SELECT t.id AS id, t.version AS version, o.updated_at AS updated_at FROM asks t JOIN ask_objects o ON o.ask_id = t.id WHERE t.kind = 'topic' AND t.state = 'open'`,
  params: [],
};
/** How much of a status tab is read for its first sentence: a topic's tabs may weigh 400,000 characters and a read answers at most 1 MiB. */
/** Topics read at a time for their lines: a portion's answer stays far below the 1 MiB cap. */
const PORTION = 100;
const SCAN = 4 * TOPIC_CARD_LINE;
const linesOf = (ids: readonly number[]): Plan => ({
  sql: `SELECT o.ask_id AS id, t.why AS premise,
          (SELECT substr(json_extract(j.value, '$.body'), 1, ${String(SCAN)}) FROM json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.tabs') j WHERE json_extract(j.value, '$.type') = 'status' LIMIT 1) AS status
        FROM ask_objects o JOIN asks t ON t.id = o.ask_id WHERE o.ask_id IN (${ids.map(() => '?').join(',')})`,
  params: [...ids],
});

/** The first sentence of a text, plain: marks of the writing left out, at most {@link TOPIC_CARD_LINE} characters, cut at a word. */
const firstSentence = (text: string): string => {
  const plain = text
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s+)/gmu, '')
    .replace(/[`*_]/gu, '')
    .trim();
  if (plain === '') return '';
  const end = /[.!?](?:\s|$)|\n/u.exec(plain);
  const sentence = (end === null ? plain : plain.slice(0, end.index + (end[0].startsWith('\n') ? 0 : 1))).trim();
  return sentence.length <= TOPIC_CARD_LINE ? sentence : clipAtWord(sentence, TOPIC_CARD_LINE, '…');
};

/** The line a card shows, kept by topic id and the version it was read at. */
const kept = new WeakMap<
  object,
  Map<number, { readonly version: number; readonly premise: string; readonly status: string }>
>();

/** One walk over every open topic Find shows this caller (200 a page). */
async function openTopics(ctx: TopicsContext, caller: string): Promise<readonly AskRow[]> {
  const rows: AskRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.deps.asks.find(caller, {
      type: ['topic'],
      requests: 'none',
      state: ['open'],
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    });
    rows.push(...page.rows);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return rows;
}

export async function topicCards(
  ctx: TopicsContext,
  caller: string,
  query: { readonly ferret?: string },
): Promise<TopicCards> {
  const now = ctx.deps.clock.now();
  const seen = (await openTopics(ctx, caller)).filter(
    row => query.ferret === undefined || row.from === query.ferret || row.raiser === query.ferret,
  );
  const [items, decided, versions] = (await ctx.deps.store.together([openItems(now), DECISIONS, VERSIONS])) as [
    readonly OpenGroupDb[],
    readonly DecisionDb[],
    readonly VersionDb[],
  ];
  const cache =
    kept.get(ctx) ?? new Map<number, { readonly version: number; readonly premise: string; readonly status: string }>();
  kept.set(ctx, cache);
  const stamp = new Map(versions.map(each => [each.id, each.version] as const));
  const written = new Map(versions.map(each => [each.id, each.updated_at] as const));
  const missing = seen.map(row => idNumber(row.id)).filter(id => cache.get(id)?.version !== stamp.get(id));
  for (let from = 0; from < missing.length; from += PORTION) {
    const [read] = (await ctx.deps.store.together([linesOf(missing.slice(from, from + PORTION))])) as [
      readonly LineDb[],
    ];
    // Only the raw words are kept (the vault can change), and only the newest version of each.
    for (const each of read)
      cache.set(each.id, { version: stamp.get(each.id) ?? 0, premise: each.premise ?? '', status: each.status ?? '' });
  }
  // Masked BEFORE the cut, on every read: a saved secret never reaches a list, and a newly saved one is hidden at once.
  const shown = new Map<number, TopicCard['line']>();
  const ids = seen.map(row => idNumber(row.id));
  const raw = ids.flatMap(id => [cache.get(id)?.status ?? '', cache.get(id)?.premise ?? '']);
  const masked = ctx.deps.mask === undefined ? raw : await ctx.deps.mask(raw);
  ids.forEach((id, at) => {
    // A status read to the full cut may end in half a word, or in half a secret the masking could not see whole: its last word is dropped.
    const cut = (cache.get(id)?.status.length ?? 0) >= SCAN;
    const status = firstSentence(cut ? (masked[at * 2] ?? '').replace(/\s*\S*$/u, '') : (masked[at * 2] ?? ''));
    const premise = firstSentence(masked[at * 2 + 1] ?? '');
    shown.set(
      id,
      status !== '' ? { text: status, kind: 'status' } : premise !== '' ? { text: premise, kind: 'premise' } : null,
    );
  });
  const waiting = new Map<number, number>();
  const changed = new Map<number, string>();
  const note = (topic: number, at: string): void => {
    if (at > (changed.get(topic) ?? '')) changed.set(topic, at);
  };
  const helper = new Map<string, boolean>();
  for (const each of items) {
    if (!helper.has(each.raiser)) helper.set(each.raiser, (await ctx.deps.isHelper?.(each.raiser)) === true);
    // A snoozed group: its time lies ahead, so `waitingOf` reads it as nobody's turn: markOf (the one rule) says owner, owner-later or lead.
    const turn = waitingOf(
      { state: 'open', waiting: each.waiting, snoozed_until: each.snoozed === 1 ? '9999' : null },
      now,
    );
    const mark = markOf({
      waiting: each.snoozed === 1 ? 'snoozed' : each.waiting,
      raisedByHelper: each.may_rest === 1 && helper.get(each.raiser) === true,
      told: each.told === 1,
    });
    if (turn === 'owner' && mark === 'owner') waiting.set(each.topic, (waiting.get(each.topic) ?? 0) + each.n);
    note(each.topic, each.changed_at);
  }
  const decisions = new Map(decided.map(each => [each.topic, each.decisions] as const));
  for (const each of decided) if (each.last_closed !== null) note(each.topic, each.last_closed);
  const cards = seen.map((row): TopicCard => {
    const id = idNumber(row.id);
    note(id, written.get(id) ?? row.at);
    return {
      id: row.id,
      title: row.title,
      line: shown.get(id) ?? null,
      waiting: waiting.get(id) ?? 0,
      decisions: decisions.get(id) ?? 0,
      changedAt: changed.get(id) ?? row.at,
      lead: row.from === undefined ? null : { id: row.from },
    };
  });
  // What waits for the owner is first, so a cut never loses it; then the newest change.
  cards.sort(
    (a, b) =>
      Number(b.waiting > 0) - Number(a.waiting > 0) ||
      (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0) ||
      idNumber(b.id) - idNumber(a.id),
  );
  return {
    cards: cards.slice(0, TOPIC_CARDS_LIMIT),
    more: cards.length > TOPIC_CARDS_LIMIT,
    total: cards.length,
    asOf: now,
  };
}
