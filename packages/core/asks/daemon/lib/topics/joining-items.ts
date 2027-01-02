/**
 * JOINING AGENDA ITEMS. Items of ONE ferret are joined into one, by that ferret or a lead above it, and the join can be taken back; items of two ferrets
 * only by the owner. The old item is never written again:
 *
 *  - it closes (`archived`, the word every build reads) with ONE fact, kind `joined` of the key `tidy` every tidy-up shares (`tidy.ts`), in its newest
 *    `ask_versions` row; its document, versions, answers and lines stay as they are, and its number leads to the END of the chain;
 *  - the other item gains ONE tab with its words, the owner's replies and its links (`joined-words.ts`); when they do not fit, the tab says where they
 *    are and no word is cut. The tab stands in the plain text too, so an older build reads it;
 *  - WHAT WAITS FOR THE OWNER STAYS OPEN: a Request, a question of the program, an item such a question stands on, and an item whose own question the
 *    owner has not answered. Nothing of it is written but the topic it stands on; the two name each other (`item-keys.ts`), and its version does not
 *    move, so a press that is on its way still counts. Only `same` closes a question of the ferret's own, and only while the other still asks it.
 *
 * An item belongs to its ferret: none joins one of a ferret that is not below it (`mayJoin`). What an older build joined so (`standing-items.ts`) goes on being answered to both.
 *
 * WHERE A LINE FINDS IT: an item the owner answered ended when they answered, and that time is their reply's too, so it is left alone and says
 * nothing of the join. The mark is `ask_objects.verify_pending` (`joined:<instant>`), a column with an index in every build, which every build reads
 * for topics only. The Undo empties it.
 *
 * No act holds two items' queues at once (an answer that is being applied may itself write another item): each commit is guarded by what it was
 * decided on (both versions, no answer on its way, no line or tick since) and is decided again when one of them moved.
 */
import { randomUUID } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import {
  type AgendaReplyInput,
  type AnswerInput,
  answerOfReply,
  AskForbiddenError,
  type AskId,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  askReference,
  clipText,
  digestOf,
  isOwner,
  type ItemJoin,
  type ItemJoinResult,
  type ItemUnjoinResult,
  MAX_CONTEXT,
  MAX_ITEM_TABS,
  joinedIntoMark,
  moreSendId,
  saidOnJoinedHead,
  type RequestMeta,
  topicReference,
} from '../../../contract/v2/index.ts';
import { receiptKey, replyPayload } from '../agenda-answers.ts';
import { openActsSql, planOpenActs } from '../hung/statements.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { planOwnerSpoke } from '../store/queries.ts';
import { insertMessage } from '../store/statements.ts';
import type { Told } from '../service.ts';
import type { TopicsContext } from './context.ts';
import { type Beside, itemKeysOf, planItemKeys, writeItemKey } from './item-keys.ts';
import {
  joinedBody,
  type MessageDb,
  pointerBody,
  replyWords,
  sectionOf,
  tabIdOf,
  tabTitleOf,
  withoutSection,
  withSection,
} from './joined-words.ts';
import { mark, numberOf, type StoredAgenda } from './service-parts.ts';
import { type ObjectDb, type ObjectWrite, planObject, rewriteObject, sizeProblem } from './statements.ts';
import { tellHearer, tellTo } from './hearer.ts';
import { tellWhileStopped } from './tidied-while-stopped.ts';
import { tidyFact, tidyFactOf, tidyFactsOf, writeTidy } from './tidy.ts';

/** The longest chain of joins followed. */
const MAX_CHAIN = 32;
/** How often an act is decided again when an item moved under it. */
const ATTEMPTS = 5;
/** The most lines and characters written on an item that are read for its tab: past it they would not fit in one. */
const MAX_LINES = 500;
const MAX_LINE_CHARS = 40_000;

/** What a join keeps for its Undo: states, times and digests, never a word of an item. */
export interface Moved {
  readonly was: 'open' | 'answered' | 'dismissed' | 'archived';
  readonly closedAt: string | null;
  readonly reason: string | null;
  /** The tab the other gained: its id, a digest of its text, how long that is, and whether the item said before that it has no tabs. */
  readonly tab?: { readonly id: string; readonly sha: string; readonly length: number; readonly noTabs?: true };
}

const shaOf = (text: string): string => digestOf('joined-tab', text).slice(0, 24);
export const refOf = (id: number): string => askReference(idText(id));
const stateOf = (row: Pick<AskDb, 'state'>): Moved['was'] => row.state as Moved['was'];

const moving = (): AskRefusedError =>
  new AskRefusedError('the items kept changing while they were joined: read them and say it again', 'busy');

// ─── reads ────────────────────────────────────────────────────────────────────────────────────────────────────

interface ItemJoinFact {
  readonly into: number;
  readonly by: string;
  readonly at: string;
  readonly until: string;
  readonly moved: Moved;
  /** The question of the item stands with the other's, or did until it was answered. */
  readonly stands: boolean;
  /** That has ended: it was answered there, or the owner put away all its ferret has. */
  readonly over: boolean;
  /** It only tells, and asks nothing. */
  readonly tells: boolean;
}

/** The join of this item that still counts, or `undefined`. */
async function joinOf(
  ctx: TopicsContext,
  row: Pick<AskDb, 'id' | 'kind' | 'state'>,
): Promise<ItemJoinFact | undefined> {
  if (row.kind !== 'agenda' || row.state !== 'archived') return undefined;
  const fact = await tidyFactOf(ctx, row.id);
  if (fact?.kind !== 'joined' || fact.what !== 'item' || fact.into === undefined || fact.moved === undefined)
    return undefined;
  return {
    into: numberOf(fact.into),
    by: fact.by,
    at: fact.at,
    until: fact.until,
    moved: fact.moved as Moved,
    stands: fact.stands !== undefined,
    over: fact.stands?.done === true,
    tells: fact.stands?.tells === true,
  };
}

/** Where an item's number leads: the END of the chain; the number itself when it was never joined. */
async function itemEnd(ctx: TopicsContext, start: number): Promise<number> {
  let at = start;
  const seen = new Set([start]);
  for (let hop = 0; hop < MAX_CHAIN; hop += 1) {
    const row = await ctx.deps.store.ask(at);
    const fact = row === undefined ? undefined : await joinOf(ctx, row);
    if (fact === undefined || seen.has(fact.into)) return at;
    at = fact.into;
    seen.add(at);
  }
  return at;
}

/** What a read of an item says of the items joined with it; nothing for an item that has none. */
export async function joinsOfRead(
  ctx: TopicsContext,
  row: AskDb,
): Promise<{
  readonly joinedInto?: AskId;
  readonly joinedHere?: readonly AskId[];
  readonly beside?: readonly AskId[];
}> {
  const keys = itemKeysOf(await ctx.deps.store.one(planItemKeys(row.id)));
  const end = row.state === 'archived' ? await itemEnd(ctx, row.id) : row.id;
  const joined = await tidyFactsOf(ctx, keys.joinedFrom);
  const here = keys.joinedFrom.filter(id => joined.get(id)?.into === idText(row.id));
  const beside = new Set<number>(keys.beside === undefined ? [] : [await itemEnd(ctx, keys.beside.into)]);
  for (const id of keys.besideFrom) {
    const other = itemKeysOf(await ctx.deps.store.one(planItemKeys(id)));
    if (other.beside?.into === row.id && joined.get(id) === undefined) beside.add(id);
  }
  beside.delete(row.id);
  return {
    ...(end === row.id ? {} : { joinedInto: idText(end) }),
    ...(here.length === 0 ? {} : { joinedHere: here.map(idText) }),
    ...(beside.size === 0 ? {} : { beside: [...beside].map(idText) }),
  };
}

/** What a ferret reads when it writes on an item that was joined: where to write now. `undefined`: it was not joined. */
export async function joinedItemSentence(ctx: TopicsContext, ref: AskRef): Promise<string | undefined> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  const join = row === undefined ? undefined : await joinOf(ctx, row);
  if (row === undefined || join === undefined) return undefined;
  const end = idText(await itemEnd(ctx, row.id));
  const there = join.over ? await ctx.deps.store.ask(numberOf(end)) : undefined;
  // Never the way to ask again beside an answer: the owner would be asked twice.
  if (there !== undefined && !waits(there))
    return `${refOf(row.id)} was asked with ${askReference(end)} of another ferret, and that one does not wait for the owner any more. What came of it: fy topic agenda show ${end}`;
  if (join.over)
    return `${refOf(row.id)} was asked with ${askReference(end)} of another ferret, and that is over. To ask it on its own again: fy agenda merge --undo ${idText(row.id)}`;
  if (join.stands)
    return `${refOf(row.id)} stands with ${askReference(end)} of another ferret: the owner's answer there comes to you too. To ask it on its own again: fy agenda merge --undo ${idText(row.id)}`;
  return `${refOf(row.id)} was joined into ${askReference(end)}: write there (fy agenda show ${end} --yaml), or take the join back with fy agenda merge --undo ${idText(row.id)}`;
}

/** Runs a write of an item; one refused because the item was joined is refused with where to write instead. */
export async function orWhereItWent<T>(ctx: TopicsContext, ref: AskRef, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof AskRefusedError)) throw error;
    const sentence = await joinedItemSentence(ctx, ref);
    throw sentence === undefined ? error : new AskRefusedError(sentence, 'closed');
  }
}

// ─── who ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whose an item is: its ferret's; what the program asks is the ferret's it is about. */
const leadOf = (row: AskDb): string | undefined =>
  row.from_ferret ??
  (row.raised_by === 'daemon' && row.about_kind === 'ferret' && row.about_ref !== null ? row.about_ref : undefined);

/** Answers the ferret that acts, or `undefined` for the owner; throws the sentence that says whom to write to. */
export async function mayJoin(ctx: TopicsContext, by: string, row: AskDb): Promise<string | undefined> {
  if (isOwner(by)) return undefined;
  const ref = refOf(row.id);
  const lead = leadOf(row);
  if (lead === undefined || isOwner(lead))
    throw new AskForbiddenError(`${ref} is the owner's, not a ferret's: ask the owner`);
  if (lead === by) return by;
  if ((await ctx.deps.isHelper?.(by)) === true)
    throw new AskForbiddenError(`${ref} is not yours, and a helper joins only its own items: ask your lead to do it`);
  if ((await ctx.deps.isLeadOf?.(by, lead)) !== true)
    throw new AskForbiddenError(
      `${ref} is another ferret's, and an item belongs to its ferret: look only for doubles of your own`,
    );
  return by;
}

/** An item belongs to its ferret: those of two ferrets are joined by nobody but the owner, a lead above both neither. */
function requireOneFerret(by: string, from: AskDb, into: AskDb): void {
  if (isOwner(by) || leadOf(from) === leadOf(into)) return;
  throw new AskForbiddenError(
    `${refOf(from.id)} and ${refOf(into.id)} are of two ferrets, and an item belongs to its ferret: only items of one ferret are joined. One that is over is closed: fy agenda dismiss ${idText(from.id)} --note "<why>"`,
  );
}

/** Whether the owner wrote or answered on an item: what a lead that closes it tells its ferret to read. */
export async function hasOwnersWords(ctx: TopicsContext, row: AskDb): Promise<boolean> {
  return (await ctx.deps.store.one(planOwnerSpoke(row.id))) !== undefined;
}

/** What the owner put away themselves, only the owner touches. */
async function refuseOwnersClose(ctx: TopicsContext, by: string, row: AskDb, what = 'may join it'): Promise<void> {
  if (isOwner(by) || row.state === 'open' || row.close_reason !== 'dismissed') return;
  const last = await ctx.deps.store.one<{ by: string }>({
    sql: `SELECT by FROM ask_acts WHERE ask_id = ? AND effect = 'dismiss' ORDER BY seq DESC LIMIT 1`,
    params: [row.id],
  });
  if (last !== undefined && isOwner(last.by))
    throw new AskForbiddenError(`${refOf(row.id)} was closed by the owner: only the owner ${what}`);
}

// ─── what a commit is decided on ──────────────────────────────────────────────────────────────────────────────

export interface Side {
  readonly row: AskDb;
  readonly object: ObjectDb;
  readonly stored: StoredAgenda;
  /** The number of the last line written on it. */
  readonly lines: number;
}

export async function sideOf(ctx: TopicsContext, id: number): Promise<Side> {
  const [rows, objects, lines] = await ctx.deps.store.together([
    { sql: 'SELECT * FROM asks WHERE id = ? LIMIT 1', params: [id] },
    planObject(id),
    { sql: 'SELECT coalesce(max(seq), 0) AS n FROM ask_messages WHERE ask_id = ? LIMIT 1', params: [id] },
  ]);
  const row = (rows as readonly AskDb[])[0];
  const object = (objects as readonly ObjectDb[])[0];
  if (row === undefined) throw new AskNotFoundError(idText(id));
  if (row.kind !== 'agenda' || object === undefined)
    throw new AskRefusedError(
      row.kind === 'topic'
        ? `${topicReference(idText(id))} is a topic: fy topic merge joins topics`
        : `${refOf(id)} is no agenda item: only items are joined`,
      'invalid',
    );
  return {
    row,
    object,
    stored: JSON.parse(object.body_json) as StoredAgenda,
    lines: (lines as readonly { n: number }[])[0]?.n ?? 0,
  };
}

/**
 * Changes nothing, and fails when the item moved since it was read: its version, an answer on its way, a line or a tick of the owner. `closes`: also
 * when a question that waits was put on it since, which moves no version: it would stand on a closed item, where nobody looks.
 */
export const holds = (side: Side, closes = false): Statement => ({
  sql: `UPDATE asks SET version = version WHERE id = ? AND version = ?
          AND (SELECT coalesce(max(seq), 0) FROM ask_messages WHERE ask_id = asks.id) = ?
          AND EXISTS (SELECT 1 FROM ask_objects o WHERE o.ask_id = asks.id AND o.answering IS NULL AND json_extract(o.body_json, '$.page.ticks.at') IS ?)${
            closes ? `\n          AND ${openActsSql('asks.id')} = 0` : ''
          }`,
  params: [side.row.id, side.row.version, side.lines, side.stored.page?.ticks.at ?? null],
  expectChanges: 1,
});

/** One commit, decided again while something moved. `decide` reads everything anew each time. */
export async function committed<T>(
  ctx: TopicsContext,
  verb: string,
  decide: () => Promise<{
    readonly statements: readonly Statement[];
    readonly touched: readonly number[];
    readonly result: T;
    /** Words to a ferret, in the same commit. */
    readonly outbox?: readonly { readonly effectId: string; readonly kind: string; readonly payload: string }[];
  }>,
): Promise<T> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const { statements, touched, result, outbox } = await decide();
    if (statements.length === 0) return result;
    const done = await ctx.deps.store.commit({
      request: { caller: 'asks', requestId: `${verb}:${randomUUID()}`, digest: digestOf(verb, touched), result: '{}' },
      statements,
      changes: touched.map(mark),
      ...(outbox === undefined ? {} : { outbox }),
    });
    if (!done.ok && done.error.kind === 'stale') continue;
    unwrap(done);
    for (const id of touched) ctx.deps.publish.changed({ ask: idText(id) });
    return result;
  }
  throw moving();
}

/** An answer a restart left half way is settled with who asked first, and one on its way is waited for: the owner's press comes before the join. */
export const settled = async (ctx: TopicsContext, id: number): Promise<void> =>
  await ctx.deps.asks.exclusive(idText(id), async () => undefined);

// ─── the tab ──────────────────────────────────────────────────────────────────────────────────────────────────

const writeOf = (side: Side, context: string, document: StoredAgenda): ObjectWrite => ({
  kind: 'agenda',
  title: side.row.title,
  premise: side.row.why,
  context,
  document,
  topicId: side.object.topic_id,
  urgency: side.row.urgency,
});

/** The lines written on an item, or `undefined`: more than a tab holds. */
async function linesOf(ctx: TopicsContext, id: number): Promise<readonly MessageDb[] | undefined> {
  const size = await ctx.deps.store.one<{ n: number; chars: number }>({
    sql: 'SELECT count(*) AS n, coalesce(sum(length(text)), 0) AS chars FROM ask_messages WHERE ask_id = ? LIMIT 1',
    params: [id],
  });
  if ((size?.n ?? 0) === 0) return [];
  if ((size?.n ?? 0) > MAX_LINES || (size?.chars ?? 0) > MAX_LINE_CHARS) return undefined;
  return await ctx.deps.store.rows<MessageDb>({
    sql: `SELECT who, text, at FROM ask_messages WHERE ask_id = ? ORDER BY seq LIMIT ${String(MAX_LINES)}`,
    params: [id],
  });
}

/** The other item with the tab: whole when it fits, else the tab that says where the words are, else nothing (`undefined`). */
function withTab(
  from: Side,
  into: Side,
  whole: string | undefined,
  at: string,
): { readonly write: ObjectWrite; readonly tab: NonNullable<Moved['tab']>; readonly whole: boolean } | undefined {
  const { page } = into.stored;
  if (page !== undefined && page.tabs.length >= MAX_ITEM_TABS) return undefined;
  const taken = new Set(page?.tabs.map(tab => tab.id) ?? []);
  let id = tabIdOf(from.row);
  for (let n = 2; taken.has(id); n += 1) id = `${tabIdOf(from.row)}-${String(n)}`;
  for (const body of whole === undefined ? [pointerBody(from.row)] : [whole, pointerBody(from.row)]) {
    const tab = { id, title: tabTitleOf(from.row), body };
    const section = sectionOf(tab);
    const context = withSection(into.row.context ?? '', section);
    const document: StoredAgenda =
      page === undefined
        ? into.stored
        : {
            ...into.stored,
            page: { ...page, leftOut: page.leftOut.filter(part => part !== 'tabs'), tabs: [...page.tabs, tab] },
          };
    const write = writeOf(into, context, document);
    if (context.length > MAX_CONTEXT || sizeProblem(write, at) !== undefined) continue;
    return {
      write,
      whole: body === whole,
      tab: {
        id,
        sha: shaOf(section),
        length: section.length,
        ...(page?.leftOut.includes('tabs') === true ? { noTabs: true as const } : {}),
      },
    };
  }
  return undefined;
}

/** The other item without the tab, when it is still as the join wrote it; `kept`: it was written on since, so it stays. */
export function withoutTab(
  from: Side,
  into: Side,
  tab: Moved['tab'],
): { readonly write?: ObjectWrite; readonly kept?: true } {
  if (tab === undefined) return {};
  const { page } = into.stored;
  const context = into.row.context ?? '';
  if (page === undefined) {
    // No pages: the section stands in the context alone, found by its heading and its length.
    const start = context.lastIndexOf(`## ${tabTitleOf(from.row)}\n\n`);
    if (start < 0) return {};
    const section = context.slice(start, start + tab.length);
    if (shaOf(section) !== tab.sha) return { kept: true };
    return { write: writeOf(into, withoutSection(context, section) ?? context, into.stored) };
  }
  const found = page.tabs.find(each => each.id === tab.id);
  if (found === undefined) return {};
  const section = 'body' in found ? sectionOf(found) : '';
  if (shaOf(section) !== tab.sha) return { kept: true };
  const tabs = page.tabs.filter(each => each.id !== tab.id);
  const document: StoredAgenda = {
    ...into.stored,
    page: {
      ...page,
      leftOut: tab.noTabs === true && tabs.length === 0 ? [...page.leftOut, 'tabs'] : page.leftOut,
      tabs,
    },
  };
  return { write: writeOf(into, withoutSection(context, section) ?? context, document) };
}

// ─── the join ─────────────────────────────────────────────────────────────────────────────────────────────────

export const isRequest = (side: Side): boolean => side.object.request_json !== null;
/** It still wants something of the owner. */
const waits = (row: AskDb): boolean => row.state === 'open' && row.waiting === 'owner';

/**
 * Open, and what it asked is not answered, whoever has the turn. Only a result its ferret told (a Got it that waits for no press) asks nothing. What the
 * owner answered in words of their own is answered: it sleeps, on no list of theirs.
 */
const unanswered = (side: Side): boolean =>
  side.row.state === 'open' && (waits(side.row) || side.stored.rounds.at(-1)?.action.type !== 'got-it');

/** Why an item is not closed by a join, in one sentence; `undefined`: it closes. */
async function whyItStays(ctx: TopicsContext, from: Side, into: Side, same: boolean): Promise<string | undefined> {
  const [ref, other] = [refOf(from.row.id), refOf(into.row.id)];
  if (isRequest(from)) return `${ref} is a Request: it stays as it is, and ${other} and ${ref} name each other`;
  if (from.row.raised_by === 'daemon')
    return `${ref} is a question of the program: it stays as it is, and ${other} and ${ref} name each other`;
  if (((await ctx.deps.store.one<{ n: number }>(planOpenActs(from.row.id)))?.n ?? 0) > 0)
    return `a question that waits for the owner stands on ${ref}: it stays open, and ${other} and ${ref} name each other`;
  if (!unanswered(from)) return undefined;
  if (!same)
    return `${ref} is not answered yet: it stays open, and ${other} and ${ref} name each other. If both ask the same thing, say it again with --same`;
  if (!waits(into.row))
    return `${ref} is not answered yet and ${other} does not wait for the owner: it stays open, or its question would be lost`;
  return undefined;
}

/** Whether the owner said anything on it: a reply to a round or a line. More lines than are read count as yes. */
async function ownerSpoke(ctx: TopicsContext, { row, stored }: Side): Promise<boolean> {
  if (stored.rounds.some(round => round.reply !== undefined && isOwner(round.reply.by))) return true;
  const lines = await linesOf(ctx, row.id);
  return lines === undefined || lines.some(line => isOwner(line.who));
}

/**
 * The topic an open item goes to: the other's, when that is an open topic and not its own already. What the owner says on an item that names no task
 * counts for the work of its TOPIC (docs/board.md), so a ferret's own item moves only when it names its task and the owner said nothing on it yet:
 * a join never makes a word of theirs count for more. The program's own questions are no such word and move.
 */
async function topicMove(
  ctx: TopicsContext,
  from: Side,
  into: Side,
): Promise<{ was: number; set: number } | undefined> {
  const [was, set] = [from.object.topic_id, into.object.topic_id];
  if (was === null || set === null || was === set || set === into.row.id) return undefined;
  const names = from.stored.links.tasks.length > 0 || from.row.about_kind === 'task';
  if (from.row.raised_by !== 'daemon' && (!names || (await ownerSpoke(ctx, from)))) return undefined;
  const topic = await ctx.deps.store.ask(set);
  return topic?.kind === 'topic' && topic.state === 'open' ? { was, set } : undefined;
}

const withNumber = (list: readonly number[], id: number): readonly number[] => [
  ...list.filter(each => each !== id),
  id,
];

type Step = {
  readonly kind: 'joined' | 'open' | 'already';
  readonly tab: boolean;
  readonly notes: readonly string[];
  readonly until: string;
  readonly tell?: () => Promise<void>;
};

async function joinOne(ctx: TopicsContext, by: string, fromId: number, asked: number, input: ItemJoin): Promise<Step> {
  return await committed<Step>(ctx, 'join-item', async () => {
    const intoId = await itemEnd(ctx, asked);
    const from = await sideOf(ctx, fromId);
    const into = await sideOf(ctx, intoId);
    const nothing = (notes: readonly string[] = []) => ({
      statements: [],
      touched: [],
      result: { kind: 'already' as const, tab: false, notes, until: '' },
    });
    const ferret = await allowed(ctx, by, from, into, input);
    const before = await joinOf(ctx, from.row);
    if (before !== undefined)
      return nothing([`${refOf(fromId)} was joined into ${refOf(await itemEnd(ctx, fromId))} already`]);
    if (from.object.answering !== null || into.object.answering !== null)
      throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
    const at = ctx.deps.clock.now();
    const byName = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
    const why = input.why === undefined || input.why.trim() === '' ? undefined : input.why.trim();
    const shared = { by: ferret ?? 'owner', byName, ...(why === undefined ? {} : { why }), at };
    const [fromKeys, intoKeys] = [
      itemKeysOf(await ctx.deps.store.one(planItemKeys(fromId))),
      itemKeysOf(await ctx.deps.store.one(planItemKeys(intoId))),
    ];
    const stays = await whyItStays(ctx, from, into, input.same === true);
    if (stays !== undefined) {
      if (fromKeys.beside?.into === intoId) return nothing([stays]);
      const moved = await topicMove(ctx, from, into);
      const { until } = tidyFact({ kind: 'joined', what: 'item', ...shared, v: from.row.version });
      // Joined with a second item before the first was taken back: the topic it first stood on is what an Undo gives back.
      const topic =
        moved === undefined
          ? fromKeys.beside?.topic
          : { was: fromKeys.beside?.topic?.was ?? moved.was, set: moved.set };
      const beside: Beside = { into: intoId, ...shared, until, ...(topic === undefined ? {} : { topic }) };
      return {
        statements: [
          holds(from),
          holds(into),
          writeItemKey(fromId, 'beside', beside),
          writeItemKey(intoId, 'besideFrom', withNumber(intoKeys.besideFrom, fromId)),
          ...(moved === undefined ? [] : [moveTopic(fromId, moved.was, moved.set)]),
        ],
        touched: [fromId, intoId],
        result: {
          kind: 'open' as const,
          tab: false,
          notes: [stays],
          until,
          // Both items stay open: only the ferret that keeps the item they go together with hears of it.
          tell: async () =>
            await tellHearer(ctx, into.row.from_ferret, {
              text: `${refOf(fromId)} and ${refOf(intoId)} go together now (${byName}${why === undefined ? '' : `: ${why}`}). ${refOf(fromId)} stays as it is.`,
              sendId: told => `beside:${String(fromId)}:${at}:${told}`,
              actor: ferret,
              tidy: ferret,
            }),
        },
      };
    }
    return await joinedNow(ctx, { ferret, byName, why, from, into, at, same: input.same === true });
  });
}

/** The join itself, decided on two items as they were read: the statements, what it answers, and whom to tell. */
async function joinedNow(
  ctx: TopicsContext,
  input: {
    readonly ferret: string | undefined;
    readonly byName: string;
    readonly why: string | undefined;
    readonly from: Side;
    readonly into: Side;
    readonly at: string;
    readonly same: boolean;
  },
): Promise<{ readonly statements: readonly Statement[]; readonly touched: readonly number[]; readonly result: Step }> {
  const { ferret, byName, why, from, into, at } = input;
  const [fromId, intoId] = [from.row.id, into.row.id];
  const shared = { by: ferret ?? 'owner', byName, ...(why === undefined ? {} : { why }), at };
  const intoKeys = itemKeysOf(await ctx.deps.store.one(planItemKeys(intoId)));
  const lines = await linesOf(ctx, fromId);
  const whole =
    lines === undefined
      ? undefined
      : joinedBody({
          row: from.row,
          stored: from.stored,
          messages: lines,
          by: byName,
          at,
          why,
          same: input.same,
        });
  const gained = withTab(from, into, whole, at);
  const fact = tidyFact({
    kind: 'joined',
    what: 'item',
    ...shared,
    v: from.row.version + 1,
    into: idText(intoId),
    moved: {
      was: stateOf(from.row),
      closedAt: from.row.closed_at,
      reason: from.row.close_reason,
      ...(gained === undefined ? {} : { tab: gained.tab }),
    } satisfies Moved,
  });
  const notes = [
    ...(gained === undefined
      ? [
          `${refOf(intoId)} has no room for another tab: the words of ${refOf(fromId)} stay whole under ${refOf(fromId)}, and ${refOf(intoId)} names it`,
        ]
      : gained.whole
        ? []
        : [
            `the words of ${refOf(fromId)} did not fit in one tab, so the tab says where they are: whole under ${refOf(fromId)}`,
          ]),
  ];
  return {
    statements: [
      holds(from, true),
      holds(into),
      writeTidy(fromId, fact),
      {
        // The end of an answered item is the owner's reply time too: only one that was open ends now.
        sql: `UPDATE asks SET state = 'archived'${from.row.state === 'open' ? ", closed_at = ?, close_reason = 'withdrawn'" : ''}, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ?`,
        params: [...(from.row.state === 'open' ? [at] : []), fromId, from.row.version],
        expectChanges: 1,
      },
      markJoined(fromId, `joined:${at}`),
      ...(gained === undefined
        ? []
        : rewriteObject({
            id: intoId,
            version: into.row.version,
            write: gained.write,
            reopen: false,
            at,
            by: ferret ?? 'owner',
          })),
      writeItemKey(intoId, 'joinedFrom', withNumber(intoKeys.joinedFrom, fromId)),
    ],
    touched: [fromId, intoId],
    result: {
      kind: 'joined' as const,
      tab: gained !== undefined,
      notes,
      until: fact.until,
      tell: async () => {
        const sendId = (told: string) => `item-joined:${String(fromId)}:${at}:${told}`;
        const [actor, tidy] = [ferret, ferret];
        // Its own question ends by the join: that ferret itself is told where to write, whoever stands above it.
        await tellTo(ctx, from.row.from_ferret, {
          text: `${refOf(fromId)} was joined into ${refOf(intoId)} by ${byName}${why === undefined ? '' : `: ${why}`}. Write there from now on.`,
          sendId,
          actor,
          tidy,
        });
        // The item that stays is the only news: its ferret hears of it, and only when that is another ferret than the one just told.
        if (into.row.from_ferret !== from.row.from_ferret)
          await tellHearer(ctx, into.row.from_ferret, {
            text: `${refOf(fromId)} was joined into your ${refOf(intoId)} by ${byName}${why === undefined ? '' : `: ${why}`}. Its words stand in a tab: read ${refOf(intoId)} again before you write it.`,
            sendId,
            actor,
            tidy,
            except: from.row.from_ferret ?? undefined,
          });
      },
    },
  };
}

export const markJoined = (id: number, value: string | null): Statement => ({
  sql: 'UPDATE ask_objects SET verify_pending = ? WHERE ask_id = ?',
  params: [value, id],
  expectChanges: 1,
});

const moveTopic = (id: number, was: number, set: number): Statement => ({
  sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ? AND topic_id = ?',
  params: [set, id, was],
  expectChanges: 1,
});

/** Every check that refuses a join: who, one ferret, the owner's own closes, itself, and what cannot take another item. */
async function allowed(
  ctx: TopicsContext,
  by: string,
  source: Side,
  target: Side,
  input: ItemJoin,
): Promise<string | undefined> {
  const { row: from } = source;
  const into = target.row;
  if (from.id === into.id) throw new AskRefusedError(`${refOf(from.id)} cannot be joined into itself`, 'invalid');
  const ferret = await mayJoin(ctx, by, from);
  await mayJoin(ctx, by, into);
  if (ferret !== undefined && (input.why === undefined || input.why.trim() === ''))
    throw new AskRefusedError('say why: joining items takes --why', 'invalid');
  requireOneFerret(by, from, into);
  await refuseOwnersClose(ctx, by, from);
  await refuseOwnersClose(ctx, by, into);
  // A yes is given to its words as they stand: nothing is added to a question of the program, nor to what a lead made a Request.
  if (into.raised_by === 'daemon' || isRequest(target))
    throw new AskRefusedError(
      `${refOf(into.id)} is ${isRequest(target) ? 'a Request' : 'a question of the program'}, and its words stay as they are: join it into ${refOf(from.id)} instead`,
      'invalid',
    );
  return ferret;
}

/** The ferrets of the items are told once and quietly, except the one that did it. A failure to tell never undoes the join. */
export async function tellLeads(
  ctx: TopicsContext,
  by: string | undefined,
  rows: readonly AskDb[],
  sendId: string,
  sentence: (lead: string) => string,
): Promise<void> {
  const leads = new Set(
    rows.flatMap(row => (row.from_ferret === null || isOwner(row.from_ferret) ? [] : [row.from_ferret])),
  );
  for (const lead of leads) {
    if (lead === by || ctx.deps.tell === undefined) continue;
    // A lead that was stopped hears ONE line for all that other ferrets did meanwhile, not one for each (`tidied-while-stopped.ts`).
    if (await tellWhileStopped(ctx, lead, by)) continue;
    try {
      await ctx.deps.tell(lead, sentence(lead), `${sendId}:${lead}`);
    } catch {
      // What was done stays done; its next write on the old number says where to go.
    }
  }
}

/** Joins the items `input.from` into the item `ref`. All checks of the call come first; then each item is a commit of its own, with an Undo of its own. */
export async function joinItems(ctx: TopicsContext, by: string, ref: AskRef, input: ItemJoin): Promise<ItemJoinResult> {
  const asked = numberOf(ref);
  const names = [...new Set(input.from.map(numberOf))];
  const end = await itemEnd(ctx, asked);
  const into = await sideOf(ctx, end);
  for (const id of names) await allowed(ctx, by, await sideOf(ctx, id), into, input);
  for (const id of [end, ...names]) await settled(ctx, id);
  const notes = end === asked ? [] : [`${refOf(asked)} was joined into ${refOf(end)}: everything went there`];
  const result = { joined: [] as AskId[], open: [] as AskId[], already: [] as AskId[] };
  let tabs = 0;
  let undoUntil = '';
  for (const id of names) {
    const step = await joinOne(ctx, by, id, asked, input).catch((error: unknown) => {
      const done = [...result.joined, ...result.open];
      if (!(error instanceof AskRefusedError) || done.length === 0) throw error;
      throw new AskRefusedError(`${error.message} (already joined: ${done.map(askReference).join(', ')})`, error.code);
    });
    result[step.kind].push(idText(id));
    notes.push(...step.notes);
    if (step.tab) tabs += 1;
    if (step.until !== '') undoUntil = step.until;
    await step.tell?.();
  }
  return { into: idText(await itemEnd(ctx, asked)), ...result, tabs, notes, undoUntil };
}

// ─── Undo ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Takes the join of `ref` back: it is open, answered or closed as it was, the tab comes off the other unless it was written on since, and an item
 * that stayed open stands on its own topic again. What came in after the join stays with the other. Chains go backwards.
 */
export async function unjoinItem(ctx: TopicsContext, by: string, ref: AskRef): Promise<ItemUnjoinResult> {
  const id = numberOf(ref);
  const { tell, ...result } = await committed(ctx, 'unjoin-item', async () => {
    const from = await sideOf(ctx, id);
    const ferret = await mayJoin(ctx, by, from.row);
    const now = ctx.deps.clock.now();
    const fact = await joinOf(ctx, from.row);
    const keys = itemKeysOf(await ctx.deps.store.one(planItemKeys(id)));
    const join = fact ?? keys.beside;
    if (join === undefined || join.until <= now)
      throw new AskRefusedError(
        `there is no join of ${refOf(id)} to take back: it was not joined, or the 30 days have passed`,
        'invalid',
      );
    if (ferret !== undefined && join.by === 'owner')
      throw new AskForbiddenError(`the join of ${refOf(id)} was made by the owner: only the owner takes it back`);
    const into = await sideOf(ctx, join.into);
    // Its own question that stood with another ferret's, or that it joined itself, comes back whoever holds the other one now.
    const own = ferret !== undefined && leadOf(from.row) === ferret && (fact?.stands === true || join.by === ferret);
    if (!own) await mayJoin(ctx, by, into.row);
    const further = await joinOf(ctx, into.row);
    if (fact !== undefined && further !== undefined)
      throw new AskRefusedError(`undo ${refOf(into.row.id)} into ${refOf(further.into)} first`, 'invalid');
    // The tab would come off what the owner closed; an item that only stands beside it takes nothing off it.
    if (fact !== undefined) await refuseOwnersClose(ctx, by, into.row, 'takes this join back');
    if (into.object.answering !== null)
      throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
    const intoKeys = itemKeysOf(await ctx.deps.store.one(planItemKeys(into.row.id)));
    const without = (list: readonly number[]) => list.filter(each => each !== id);
    const answer = (notes: readonly string[]) => ({
      undone: true,
      item: idText(id),
      from: idText(into.row.id),
      notes: [...notes],
      // Only the ferret whose item comes back on its own hears of it: the one that kept the other item has nothing to do.
      tell: async () =>
        await tellHearer(ctx, from.row.from_ferret, {
          text: `${refOf(id)} stands on its own again: the join with ${refOf(into.row.id)} was taken back.`,
          sendId: told => `item-unjoined:${String(id)}:${now}:${told}`,
          actor: ferret,
          tidy: ferret,
        }),
    });
    if (fact === undefined) {
      const topic = keys.beside?.topic;
      const back = topic !== undefined && from.object.topic_id === topic.set;
      return {
        statements: [
          holds(from),
          holds(into),
          writeItemKey(id, 'beside', undefined),
          writeItemKey(into.row.id, 'besideFrom', without(intoKeys.besideFrom)),
          ...(back ? [moveTopic(id, topic.set, topic.was)] : []),
        ],
        touched: [id, into.row.id],
        result: answer([]),
      };
    }
    const { moved } = fact;
    const off = withoutTab(from, into, moved.tab);
    return {
      statements: [
        holds(from),
        holds(into),
        // The fact ends with the version; the key goes too, so the row reads as it did before the join.
        {
          sql: `UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy')
                WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
          params: [id, id],
          expectChanges: 1,
        },
        {
          sql: `UPDATE asks SET state = ?, closed_at = ?, close_reason = ?, version = version + 1
                WHERE id = ? AND kind = 'agenda' AND version = ? AND state = 'archived'`,
          params: [moved.was, moved.closedAt, moved.reason, id, from.row.version],
          expectChanges: 1,
        },
        markJoined(id, null),
        ...(off.write === undefined
          ? []
          : rewriteObject({
              id: into.row.id,
              version: into.row.version,
              write: off.write,
              reopen: false,
              at: now,
              by: ferret ?? 'owner',
            })),
        writeItemKey(into.row.id, 'joinedFrom', without(intoKeys.joinedFrom)),
      ],
      touched: [id, into.row.id],
      result: answer(
        off.kept === true
          ? [`the tab "${tabTitleOf(from.row)}" was changed after the join, so it stays on ${refOf(into.row.id)}`]
          : [],
      ),
    };
  });
  await tell();
  return result;
}

// ─── the owner's words on the old number ──────────────────────────────────────────────────────────────────────

/** Refuses one more line on a joined item inside its own queue, so the caller takes it to where the item went. */
export class ItemWasJoined extends Error {
  override readonly name = 'ItemWasJoined';
}
export async function refuseIfJoined(ctx: TopicsContext, row: AskDb): Promise<void> {
  if ((await joinOf(ctx, row)) !== undefined) throw new ItemWasJoined();
}

/** The longest old title a message names; it is cut before the bracket that says where the item went. */
const MAX_NAMED_TITLE = 200;
/** The old title and where the item went: every reader takes a title off what the owner said. */
export const titleAfterJoin = (title: string, into: AskId): string =>
  `${title.length <= MAX_NAMED_TITLE ? title : `${clipText(title, MAX_NAMED_TITLE - 1).trimEnd()}…`}${joinedIntoMark(askReference(into))}`;

/** Whom the words went to and the send they go as: the device that gave them stands them in that ferret's chat before they arrive. */
export type Sent = Told & { readonly send?: string };

/** What the owner said on the old number: one more line, or the reply to its round. */
type Said = { readonly words: string } | { readonly answer: AnswerInput };

/** What stands on the other item: a line of the program's that says where it was said and what was pressed, then only what the owner typed, as theirs. */
function linesAfterJoin(from: Side, into: Side, by: string, said: Said, at: string): readonly Statement[] {
  const answer = 'answer' in said ? said.answer : undefined;
  const typed = 'answer' in said ? said.answer.text : said.words;
  const { text: _typed, ...pressed } = answer ?? { effect: 'clarify' as const };
  const head = saidOnJoinedHead(
    refOf(from.row.id),
    pressed.effect === 'clarify' ? undefined : replyWords(pressed, from.stored.rounds.at(-1)?.action),
  );
  return [
    insertMessage(into.row.id, 'daemon', head, at),
    ...(typed === undefined || typed === '' ? [] : [insertMessage(into.row.id, by, typed, at)]),
  ];
}

/**
 * What the owner wrote on an item that was joined goes to the end of the chain and to its ferret: never lost, never refused, and never an answer to
 * the question that stands there. The ferret gets the ordinary reply about the OLD item, with where it went in its title. It is stamped with the
 * request it came by, so a retry is the same. `undefined`: it was not joined.
 */
async function sayAtEnd(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  stamp: { readonly key: string; readonly digest: string; readonly requestId: string },
  said: Said,
): Promise<Sent | undefined> {
  const id = numberOf(ref);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const from = await sideOf(ctx, id);
    const join = await joinOf(ctx, from.row);
    if (join === undefined) return undefined;
    const into = await sideOf(ctx, await itemEnd(ctx, id));
    const at = ctx.deps.clock.now();
    const end = idText(into.row.id);
    const ferret = into.row.from_ferret ?? from.row.from_ferret;
    const text = await ctx.deps.asks.replyText(from.row, said, by, titleAfterJoin(from.row.title, end));
    const send = moreSendId(ref, stamp.requestId);
    const sent: Sent = { told: ferret, ...(ferret === null ? {} : { send }) };
    // Its own ferret asked this: when the question stands with another's, it hears the words whole and not only that there were some.
    const asker = join.stands && from.row.from_ferret !== ferret ? from.row.from_ferret : null;
    const done = await ctx.deps.store.commit({
      request: { caller: by, requestId: stamp.key, digest: stamp.digest, result: JSON.stringify(sent) },
      statements: [holds(from), standsAt(into.row), ...linesAfterJoin(from, into, by, said, at)],
      changes: [mark(into.row.id)],
      outbox:
        ferret === null
          ? []
          : [
              {
                effectId: send,
                kind: 'deliver',
                payload: JSON.stringify({ ferret, text, at }),
              },
              ...(asker === null
                ? []
                : [
                    {
                      effectId: `stands:${idText(id)}:${send}`,
                      kind: 'deliver',
                      payload: JSON.stringify({ ferret: asker, text, hold: true, from: ferret }),
                    },
                  ]),
            ],
    });
    if (!done.ok && done.error.kind === 'stale') continue;
    const stored = unwrap(done);
    // Sent again: the answer it first had, whatever the chain says now.
    if (stored.replayed) return JSON.parse(stored.result) as Sent;
    ctx.deps.publish.changed({ ask: end });
    // The ferret that asked there hears of it too, where it is another one.
    if (from.row.from_ferret !== ferret && asker === null)
      await tellHearer(ctx, from.row.from_ferret, {
        text: `The owner wrote on ${refOf(id)}, which was joined into ${askReference(end)}: it stands there, and went to its ferret.`,
        sendId: told => `item-said:${String(id)}:${stamp.requestId}:${told}`,
        // The ferret the words went to has them whole already.
        except: ferret ?? undefined,
      });
    return sent;
  }
  throw moving();
}

/** Only its version: an answer that is being applied to it, or another line, changes nothing of where these words go. */
const standsAt = (row: AskDb): Statement => ({
  sql: 'UPDATE asks SET version = version WHERE id = ? AND version = ?',
  params: [row.id, row.version],
  expectChanges: 1,
});

/** One more line on a joined item, taken to where it went. */
export const lineAtEnd = async (
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  words: string,
  meta: RequestMeta,
): Promise<Sent | undefined> =>
  await sayAtEnd(
    ctx,
    by,
    ref,
    { key: meta.requestId, digest: digestOf('more', [ref, { words }]), requestId: meta.requestId },
    { words },
  );

/** A reply to the round of an item that was joined, taken to where it went. A Later says nothing and is not taken. */
export async function replyAtEnd(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  input: AgendaReplyInput,
  meta: RequestMeta,
): Promise<Sent | undefined> {
  const { reply, etag } = input;
  if (reply.type === 'later') return undefined;
  const answer = answerOfReply(reply, Number(etag.slice(etag.indexOf('.v') + 2)));
  const stamp = {
    key: receiptKey(ref, meta.requestId),
    digest: digestOf('answer', [ref, replyPayload(answer, etag)]),
    requestId: meta.requestId,
  };
  return await sayAtEnd(ctx, by, ref, stamp, { answer });
}
