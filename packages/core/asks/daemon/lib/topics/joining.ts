/**
 * JOINING TOPICS (the owner, 2026-12-29: "allow them to ... merge topics"). A lead ferret joins topics it leads (and those of ferrets below
 * it) into one, and the join can be taken back. Nothing is rewritten and nothing is deleted:
 *
 *  - the items of the joined topic change the topic they stand on (`ask_objects.topic_id`), whole, with their answers, the owner's words,
 *    links, open Requests and questions of the program, so no word of the owner's can go missing;
 *  - the words of the joined topic (premise, context, tabs) become tabs of the other, each named with where it comes from, copied by value;
 *    when they would not fit the limits of one topic ONE tab says where they are, and no word is cut (the joined topic stays whole under
 *    its number, archived);
 *  - ONE fact, kind `joined` of the key `tidy` every tidy-up shares (`tidy.ts`), is written in the newest `ask_versions` row of the joined topic in
 *    the SAME commit (no table, no column: every build opens the file): who, why, when, the topic it went into, and by number and kind only what moved. It is the redirect (the old number leads
 *    to the END of the chain) and what Undo reads. The target keeps `joinedFrom` (the numbers joined into it) in its newest row, carried to
 *    every later version, so a list of the target finds the topics that lead to it with one read.
 *
 * The fact counts only while the joined topic is archived and still at the version the join made (as a close does): an older build that wakes
 * it and writes it again ends the redirect and the Undo by itself, and everything that moved stays readable where it is.
 */
import { createHash } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import {
  AskForbiddenError,
  AskNotFoundError,
  AskRefusedError,
  type AskId,
  type AskRef,
  digestOf,
  isOwner,
  MAX_TAB_BODY,
  MAX_TOPIC_TABS,
  MAX_TOPIC_TABS_TOTAL,
  type TopicJoin,
  type TopicJoinResult,
  type TopicUnjoinResult,
} from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { closedOf, mayTidy } from './closing.ts';
import { mark, numberOf } from './service-parts.ts';
import { type ObjectDb, type ObjectWrite, planObject, rewriteObject, sizeProblem } from './statements.ts';
import { tellWhileStopped } from './tidied-while-stopped.ts';
import { type TidyFact, tidyFact, tidyFactOf } from './tidy.ts';
import type { TopicsContext } from './context.ts';

/** The board of everything that is in no project (a folder outside a repository): not a project two leads can share. */
const UNFILED = 'unfiled';

/** The longest chain of joins followed (a longer one, or a loop, is not followed any further). */
const MAX_CHAIN = 32;

/** A tab as a topic's document holds it. */
interface StoredTab {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly body: string;
}

/** A topic's document (the part of `ask_objects.body_json` this reads and writes; every other key is kept as it is). */
interface StoredBody {
  readonly tabs?: readonly StoredTab[];
  readonly autonomy?: 'own' | 'ask';
  readonly [key: string]: unknown;
}

/** What a join writes into its line: by number, kind and a digest only, never a word of a topic. */
interface Moved {
  /** The state the joined topic was in (`open` or `archived`): Undo puts it back. */
  readonly was: 'open' | 'archived';
  /** When it was put away, if it was: Undo gives it back (the join itself dates the topic from the join, so its line stands for 30 days from then). */
  readonly closedAt?: string | null;
  /** The joined topic stood closed or deleted: its Undo stamps that again at the new version. */
  readonly closedKept?: boolean;
  /** An open question went along into a topic that only slept: the join woke it, the Undo lets it sleep again (at its own time). */
  readonly woke?: boolean;
  readonly wokeClosedAt?: string | null;
  /** The line with Undo the joined topic had (a ferret closed or deleted it): the join wrote over it, the Undo of the join writes it back with its own dates. */
  readonly line?: TidyFact;
  /** The ask numbers of the items that stood on it (the SQL of the same commit wrote them). */
  readonly items?: readonly number[];
  /** The tabs added to the target: their ids and a digest of what was written, so Undo takes off only what is still as written. */
  readonly tabs: readonly { readonly id: string; readonly sha: string }[];
  /** The target's word before the join and what the join set it to (`null`: none); Undo gives it back unless somebody changed it since. */
  readonly word?: { readonly before: 'own' | 'ask' | null; readonly set: 'own' | 'ask' | null };
}

const shaOf = (tab: Pick<StoredTab, 'title' | 'type' | 'body'>): string =>
  createHash('sha256')
    .update(JSON.stringify([tab.title, tab.type, tab.body]))
    .digest('hex')
    .slice(0, 24);

const text = (id: number): string => `#T${String(id)}`;

const bodyOf = (object: ObjectDb): StoredBody => JSON.parse(object.body_json) as StoredBody;

// ─── reads ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The fact a join writes on the joined topic, as the join reads it: the shared `tidy` fact of kind `joined`, with the topic it went into as a number. */
export interface JoinFact {
  readonly into: number;
  /** `owner`, or the ferret that joined them. */
  readonly by: string;
  readonly name: string;
  readonly why?: string;
  readonly at: string;
  readonly until: string;
  readonly moved: Moved;
}

/** The topics joined into a topic are named in its newest row (`joinedFrom`): only that key is read (a topic's words may weigh 400,000 characters). */
const joinedFromOf = async (ctx: TopicsContext, id: number): Promise<readonly number[]> => {
  const found = await ctx.deps.store.one<{ list: string | null }>({
    sql: `SELECT json_extract(content_json, '$.joinedFrom') AS list FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1`,
    params: [id],
  });
  try {
    const list: unknown = JSON.parse(found?.list ?? '[]');
    return Array.isArray(list) ? list.filter((item): item is number => typeof item === 'number') : [];
  } catch {
    return [];
  }
};

/** The join of `row` that still counts (the shared fact counts only while the topic is archived and still at the version the join made), or `undefined`. */
export async function joinFactOf(
  ctx: TopicsContext,
  row: Pick<AskDb, 'id' | 'kind' | 'state'>,
): Promise<JoinFact | undefined> {
  if (row.kind !== 'topic' || row.state !== 'archived') return undefined;
  const fact = await tidyFactOf(ctx, row.id);
  const into = fact?.into === undefined ? Number.NaN : numberOf(fact.into);
  if (fact?.kind !== 'joined' || fact.what !== 'topic' || !Number.isInteger(into) || fact.moved === undefined)
    return undefined;
  return {
    into,
    by: fact.by,
    name: fact.byName,
    ...(fact.why === undefined ? {} : { why: fact.why }),
    at: fact.at,
    until: fact.until,
    moved: fact.moved as Moved,
  };
}

/**
 * Where a topic number leads: the END of the chain (a topic joined into one that was joined into another goes to the last), as ONE read for a
 * topic that was never joined. A loop or a chain that cannot be read stops where it stands.
 */
export async function endOf(ctx: TopicsContext, start: number): Promise<number> {
  let at = start;
  const seen = new Set<number>([start]);
  for (let hop = 0; ; hop += 1) {
    const row = hop < MAX_CHAIN ? await ctx.deps.store.ask(at) : undefined;
    if (row === undefined) return at;
    const fact = await joinFactOf(ctx, row);
    if (fact === undefined || seen.has(fact.into)) return at;
    at = fact.into;
    seen.add(at);
  }
}

/** The topics that were joined into `target` (directly) and still count: the numbers a board list of the target also holds. */
async function joinedInto(ctx: TopicsContext, target: number): Promise<readonly number[]> {
  const found: number[] = [];
  for (const id of await joinedFromOf(ctx, target)) {
    const row = await ctx.deps.store.ask(id);
    if (row !== undefined && (await joinFactOf(ctx, row))?.into === target) found.push(id);
  }
  return found;
}

/**
 * The word the target had before the joins that stand in it now: the `before` of the earliest of them whose word is still the one it set (the owner
 * spoke since, or none stands: the word it has now).
 */
async function baseWord(
  ctx: TopicsContext,
  target: number,
  current: 'own' | 'ask' | null,
): Promise<'own' | 'ask' | null> {
  const facts: { readonly at: string; readonly word: NonNullable<Moved['word']> }[] = [];
  // Only joins made AFTER the owner last spoke about the word count: what he said stands over everything before it.
  const spoken = await spokenAtOf(ctx, target);
  for (const id of await joinedInto(ctx, target)) {
    const row = await ctx.deps.store.ask(id);
    const fact = row === undefined ? undefined : await joinFactOf(ctx, row);
    if (fact?.moved.word !== undefined && (spoken === undefined || fact.at > spoken))
      facts.push({ at: fact.at, word: fact.moved.word });
  }
  const first = facts.sort((left, right) => left.at.localeCompare(right.at)).find(entry => entry.word.set === current);
  return first === undefined ? current : first.word.before;
}

/** Every topic that leads to `target` through joins, the target first: what a list of the target holds (a chain of joins is followed). */
export async function joinedAll(ctx: TopicsContext, target: number): Promise<readonly number[]> {
  const all = [target];
  for (let index = 0; index < all.length && all.length < 200; index += 1)
    for (const next of await joinedInto(ctx, all[index] as number)) if (!all.includes(next)) all.push(next);
  return all;
}

/** A topic that stands deleted is no topic to join. */
const isDeleted = async (ctx: TopicsContext, id: number): Promise<boolean> =>
  (await tidyFactOf(ctx, id))?.kind === 'deleted';

// ─── who and what ───────────────────────────────────────────────────────────────────────────────────────────

/** The project of a topic: the one named in its standing key, else the one of its lead's record. */
async function projectOfTopic(ctx: TopicsContext, row: AskDb): Promise<string | undefined> {
  const key = row.raise_key ?? '';
  const prefix = 'standing:board.approvals:';
  if (key.startsWith(prefix)) return key.slice(prefix.length);
  const lead = row.from_ferret;
  return lead === null || lead === '' ? undefined : await ctx.deps.projectOf?.(lead).catch((): undefined => undefined);
}

/**
 * Whether two topics may be joined by `by`. The owner: always. One lead on both: yes. Two leads (the caller is above both, or both ended): their
 * projects are both known and the same, else one sentence and only the owner joins them (the words of one would be read by the ferrets of the other).
 * Answers the project of the target for the line.
 */
async function sameProject(ctx: TopicsContext, by: string, from: AskDb, into: AskDb): Promise<string | undefined> {
  const wanted = await projectOfTopic(ctx, into);
  if (isOwner(by) || from.from_ferret === into.from_ferret) return wanted;
  const other = await projectOfTopic(ctx, from);
  // Everything outside a git repository stands on the ONE board `unfiled`: that is no project two leads share.
  if (wanted === undefined || other === undefined || wanted !== other || wanted === UNFILED)
    throw new AskForbiddenError(
      `${text(from.id)} and ${text(into.id)} are not known to be in one project: only the owner joins topics of two projects`,
    );
  return wanted;
}

/** The topic's tabs as the document holds them, and the word. */
const wordOf = (body: StoredBody): 'own' | 'ask' | null => body.autonomy ?? null;

/** What the target says after the join: it goes on by itself only if EVERY topic in it did, by the owner's answer; else it asks. */
const narrowed = (target: 'own' | 'ask' | null, joined: readonly ('own' | 'ask' | null)[]): 'own' | 'ask' | null =>
  target === 'own' && joined.some(word => word !== 'own') ? 'ask' : target;

/**
 * The tabs the target gains: each tab of the joined topic and its words (premise, context) as tabs named with where they come from. Too many for
 * one topic (the count, the characters or the size a read can carry): ONE tab says where the words are and no word is cut. None if even that
 * does not fit.
 */
function tabsFor(
  from: AskDb,
  fromBody: StoredBody,
  target: readonly StoredTab[],
  fits: (tabs: readonly StoredTab[]) => boolean,
): { readonly tabs: readonly StoredTab[]; readonly whole: boolean } {
  const taken = new Set(target.map(tab => tab.id));
  const idFor = (wanted: string): string => {
    const base = wanted.slice(0, 36);
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base.slice(0, 36 - String(n).length - 1)}-${String(n)}`;
    taken.add(id);
    return id;
  };
  const label = text(from.id);
  const heading = (name: string): string => `${label} · ${name}`.slice(0, 80);
  const words = from.context === null || from.context === '' ? from.why : `${from.why}\n\n${from.context}`;
  const whole: StoredTab[] = [
    { id: idFor(`from-t${String(from.id)}`), title: heading(from.title), type: 'joined', body: words },
    ...(fromBody.tabs ?? []).map(tab => ({
      id: idFor(`from-t${String(from.id)}-${tab.id}`),
      title: heading(tab.title),
      type: 'joined',
      body: tab.body,
    })),
  ];
  if (whole.every(tab => tab.body.length <= MAX_TAB_BODY) && fits([...target, ...whole]))
    return { tabs: whole, whole: true };
  const pointer: StoredTab = {
    id: idFor(`from-t${String(from.id)}`),
    title: heading(from.title),
    type: 'joined',
    body: `This topic was joined here. Its words, tabs and answers stay whole under ${label}: open ${label} to read them.`,
  };
  return fits([...target, pointer]) ? { tabs: [pointer], whole: false } : { tabs: [], whole: false };
}

/**
 * What a topic that stands closed or deleted keeps while its version moves in a join or an Undo: its `closed` fact (and the line with Undo
 * beside it) counts only at the version it was made at, so the new version carries it on, in the SAME commit. Run after the statements that
 * move the version: a row that has the key is stamped again, a new words row gets it from the one before.
 */
const standing = (id: number, keys: readonly ('closed' | 'tidy')[]): Statement[] =>
  keys.flatMap(key => {
    const before = `(SELECT p.content_json -> '$.${key}' FROM ask_versions p WHERE p.ask_id = ? AND p.v < ${newestRow} AND json_valid(p.content_json) ORDER BY p.v DESC LIMIT 1)`;
    return [
      {
        sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.${key}', json_set(json(${before}), '$.v', (SELECT version FROM asks WHERE id = ?)))
              WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json) AND json_extract(content_json, '$.${key}') IS NULL AND ${before} IS NOT NULL`,
        params: [id, id, id, id, id, id, id],
      },
      {
        sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.${key}.v', (SELECT version FROM asks WHERE id = ?))
              WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json) AND json_extract(content_json, '$.${key}.v') IS NOT NULL`,
        params: [id, id, id],
      },
    ];
  });

/** What a topic that stands closed or deleted carries to its next version: its `closed` fact, and the line with Undo only when that counts now. */
async function standingKeys(ctx: TopicsContext, row: AskDb): Promise<readonly ('closed' | 'tidy')[]> {
  if ((await closedOf(ctx, row)) === undefined) return [];
  return (await lineOf(ctx, row.id)).line === undefined ? ['closed'] : ['closed', 'tidy'];
}

/** The line with Undo a topic has now (closed or deleted by a ferret), to keep inside the fact of the join. */
async function lineOf(ctx: TopicsContext, id: number): Promise<{ readonly line?: TidyFact }> {
  const fact = await tidyFactOf(ctx, id);
  return fact !== undefined && (fact.kind === 'closed' || fact.kind === 'deleted') ? { line: fact } : {};
}

/** The rewrite of the target with `document` (the version it was read at is the guard). */
function rewriteTarget(
  row: AskDb,
  document: unknown,
  by: string,
  at: string,
  reopen = false,
): { statements: Statement[]; write: ObjectWrite } {
  const write: ObjectWrite = {
    kind: 'topic',
    title: row.title,
    premise: row.why,
    context: row.context ?? '',
    document,
    topicId: null,
    urgency: row.urgency,
  };
  return { write, statements: rewriteObject({ id: row.id, version: row.version, write, reopen, at, by }) };
}

/** Whether tabs fit the limits of one topic: how many, how many characters together, and what the store can read back. */
const fitsOne =
  (row: AskDb, body: StoredBody, at: string) =>
  (tabs: readonly StoredTab[]): boolean =>
    tabs.length <= MAX_TOPIC_TABS &&
    tabs.reduce((sum, tab) => sum + tab.body.length, 0) <= MAX_TOPIC_TABS_TOTAL &&
    sizeProblem(
      {
        kind: 'topic',
        title: row.title,
        premise: row.why,
        context: row.context ?? '',
        document: { ...body, tabs },
        topicId: null,
        urgency: row.urgency,
      },
      at,
    ) === undefined;

// ─── the join ────────────────────────────────────────────────────────────────────────────────────────────────

const newestRow = '(SELECT max(v) FROM ask_versions WHERE ask_id = ?)';

/**
 * Writes the fact on the joined topic's newest row. The items that stand on the topic are listed by the SAME transaction (no item can arrive
 * between the list and the move), so this statement runs BEFORE the one that moves them.
 */
const writeFact = (id: number, fact: ReturnType<typeof tidyFact>): Statement => ({
  sql: `UPDATE ask_versions
        SET content_json = json_set(content_json, '$.tidy',
          json_set(json(?), '$.moved.items', (SELECT json_group_array(ask_id) FROM ask_objects INDEXED BY ask_objects_topic WHERE topic_id = ?)))
        WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json)`,
  params: [JSON.stringify(fact), id, id, id],
  expectChanges: 1,
});

/** The target's newest row says which topics are joined into it (`joinedFrom`); every later version carries it (`versionOf`). */
const writeJoinedFrom = (id: number, list: readonly number[]): Statement => ({
  sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.joinedFrom', json(?))
        WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json)`,
  params: [JSON.stringify(list), id, id],
  expectChanges: 1,
});

/**
 * The owner spoke about a topic's word (an answer to its question, or his own write of it): noted on the topic's newest row, only while topics
 * are joined into it, so an Undo never gives back a wider word than the one he last said. The statement goes into the commit of his word.
 */
export const spokeWord = (id: number, at: string): Statement => ({
  sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.wordSpokenAt', ?)
        WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json) AND json_extract(content_json, '$.joinedFrom') IS NOT NULL`,
  params: [at, id, id],
});

const spokenAtOf = async (ctx: TopicsContext, id: number): Promise<string | undefined> =>
  (
    await ctx.deps.store.one<{ at: string | null }>({
      sql: `SELECT json_extract(content_json, '$.wordSpokenAt') AS at FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1`,
      params: [id],
    })
  )?.at ?? undefined;

/** A guard that changes nothing and fails when the topic moved since it was read: the join and its Undo are written against the version they read. */
const holdsVersion = (id: number, version: number): Statement => ({
  sql: 'UPDATE asks SET version = version WHERE id = ? AND version = ?',
  params: [id, version],
  expectChanges: 1,
});

/** The sentence read when a write, an open or a delete meets a joined topic: where to write, or how to take the join back. */
const joinedSentence = (from: number, into: number): string =>
  `${text(from)} was joined into ${text(into)}: write there, or take the join back with fy topic merge --undo T${String(from)}`;

/**
 * The ONE guard of the doors that would end a join without a word (open it again, delete it, write it whole): a joined topic answers with
 * where it went. `undefined`: it is not joined. The owner's open is the Undo itself (the service takes it).
 */
export async function joinedRefusal(
  ctx: TopicsContext,
  ref: AskRef,
): Promise<{ readonly sentence: string } | undefined> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row === undefined || (await joinFactOf(ctx, row)) === undefined) return undefined;
  return { sentence: joinedSentence(row.id, await endOf(ctx, row.id)) };
}

/** The sentence of a topic that has something joined into it that Undo can still take back (it must stay while that can be undone), else `undefined`. */
export async function joinedIntoRefusal(ctx: TopicsContext, topic: number): Promise<string | undefined> {
  const sentence = (from: number): string =>
    `${text(topic)} has something joined into it that can still be taken back: take that back first with fy topic merge --undo T${String(from)}`;
  const now = ctx.deps.clock.now();
  for (const id of await joinedInto(ctx, topic)) {
    const row = await ctx.deps.store.ask(id);
    const fact = row === undefined ? undefined : await joinFactOf(ctx, row);
    if (fact !== undefined && fact.until > now) return sentence(id);
  }
  // A fact that names the topic whatever else the join wrote (no list on the target, no record of what moved) still counts: it is read as it stands.
  const named = await ctx.deps.store.rows<{ id: number }>({
    sql: `SELECT a.id FROM asks a WHERE a.kind = 'topic' AND a.state = 'archived'
          AND (SELECT CASE WHEN json_valid(v.content_json) THEN json_extract(v.content_json, '$.tidy.into') END FROM ask_versions v WHERE v.ask_id = a.id ORDER BY v.v DESC LIMIT 1) = ? LIMIT 50`,
    params: [idText(topic)],
  });
  for (const { id } of named) {
    const fact = await tidyFactOf(ctx, id);
    if (fact?.kind === 'joined' && fact.until > now) return sentence(id);
  }
  return undefined;
}

/** How many rounds of a topic's question are looked at (each join and Undo that was asked again is one). */
const MAX_ROUNDS = 50;

/**
 * The owner was asked, on a topic, how it runs (`board.autonomy:T9`): that question was about T9 alone. A join withdraws it with one line (the
 * Board asks about the topic it now stands on); an answer to it must never become an answer for the other topic. A failure to withdraw never undoes the join.
 */
async function withdrawWordQuestion(ctx: TopicsContext, topic: number): Promise<void> {
  try {
    // Every round of the question (the first, and `:r2` … asked after an Undo): the one that is open ends.
    for (let round = 1; round <= MAX_ROUNDS; round += 1) {
      const asked = await ctx.deps.store.keyed(
        'board',
        round === 1 ? `board.autonomy:${idText(topic)}` : `board.autonomy:${idText(topic)}:r${String(round)}`,
      );
      if (asked === undefined) return;
      if (asked.state !== 'open') continue;
      await ctx.deps.asks.closeIfRevision(
        'board',
        idText(asked.id),
        asked.version,
        {
          reason: 'superseded',
          note: `${text(topic)} was joined into another topic: you are asked about the topic it stands on now`,
        },
        { requestId: `join-withdraw:${String(asked.id)}:v${String(asked.version)}` },
      );
    }
  } catch {
    // The question stays; the Board withdraws it the next time it asks for the topic.
  }
}

/**
 * Joins the topics `input.from` into the topic `ref`, for the owner or for the lead that may (`mayTidy`) for both. A topic joined into another
 * already is left as it is. Each topic is its own commit and its own fact (so each has its own Undo); the checks of the whole call come first.
 */
export async function joinTopics(
  ctx: TopicsContext,
  by: string,
  ref: AskRef,
  input: TopicJoin,
): Promise<TopicJoinResult> {
  const { store, clock } = ctx.deps;
  const asked = await store.ask(numberOf(ref));
  if (asked?.kind !== 'topic' || (await isDeleted(ctx, asked.id)))
    throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  // Where it goes: the end of the chain, said in the answer.
  const endId = await endOf(ctx, asked.id);
  const notes: string[] = [];
  if (endId !== asked.id) notes.push(`${text(asked.id)} was joined into ${text(endId)}: everything went there`);
  const names = input.from.map(id => numberOf(id));
  // The checks of the whole call, before anything is written.
  for (const id of names) {
    const row = await store.ask(id);
    if (row?.kind !== 'topic' || (await isDeleted(ctx, id)))
      throw new AskRefusedError(`${text(id)} is no topic`, 'not-found');
    if (id === endId) throw new AskRefusedError(`${text(id)} cannot be joined into itself`, 'invalid');
  }
  const joined: AskId[] = [];
  const already: AskId[] = [];
  let items = 0;
  let open = 0;
  let tabs = 0;
  let until = '';
  let word: 'own' | 'ask' | undefined;
  for (const id of names) {
    const from = await store.ask(id);
    const into = await store.ask(endId);
    if (from === undefined || into === undefined) throw new AskNotFoundError(String(id));
    if ((await joinFactOf(ctx, from)) !== undefined) {
      already.push(idText(id));
      continue;
    }
    const ferret = await mayTidy(ctx, by, from, 'Joining topics', input.why);
    await mayTidy(ctx, by, into, 'Joining topics', input.why);
    if (ferret !== undefined) {
      for (const row of [from, into]) {
        const shut = row.state === 'archived' ? await closedOf(ctx, row) : undefined;
        if (shut?.by === 'owner')
          throw new AskForbiddenError(`${text(row.id)} was closed by the owner: only the owner may join it`);
      }
    }
    await sameProject(ctx, by, from, into);
    const at = clock.now();
    const [fromObject, intoObject] = await Promise.all([
      store.one<ObjectDb>(planObject(from.id)),
      store.one<ObjectDb>(planObject(into.id)),
    ]);
    if (fromObject === undefined || intoObject === undefined)
      throw new AskRefusedError(`${text(id)} has no words to join`, 'invalid');
    const fromBody = bodyOf(fromObject);
    const intoBody = bodyOf(intoObject);
    const gained = tabsFor(from, fromBody, intoBody.tabs ?? [], fitsOne(into, intoBody, at));
    if (!gained.whole)
      notes.push(
        `${text(id)}: its words did not fit as tabs, so ${gained.tabs.length === 0 ? 'none was made' : 'one tab says so'}; they stay whole under ${text(id)}`,
      );
    const current = wordOf(intoBody);
    // What the target had before ANY join still standing in it: a second join keeps the first one's word to go back to.
    const before = await baseWord(ctx, into.id, current);
    const set = narrowed(current, [wordOf(fromBody)]);
    if (set !== current)
      notes.push(`${text(endId)} asks before it goes on by itself: ${text(id)} had no word to go on by itself`);
    // An open question goes along into a topic that only SLEPT (nobody closed it): it would be in no list there, so the topic wakes.
    const openOnFrom = await store.one<{ n: number }>({
      sql: `SELECT count(*) AS n FROM ask_objects o JOIN asks a ON a.id = o.ask_id WHERE o.topic_id = ? AND a.kind = 'agenda' AND a.state = 'open'`,
      params: [from.id],
    });
    const wake =
      into.state === 'archived' &&
      (openOnFrom?.n ?? 0) > 0 &&
      (await closedOf(ctx, into)) === undefined &&
      (await tidyFactOf(ctx, into.id)) === undefined;
    if (wake)
      notes.push(
        `${text(endId)} was asleep: it is awake again, because ${String(openOnFrom?.n)} open ${openOnFrom?.n === 1 ? 'question' : 'questions'} came into it`,
      );
    const name = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
    const fact = tidyFact({
      kind: 'joined',
      what: 'topic',
      by: ferret ?? 'owner',
      byName: name,
      ...(input.why === undefined || input.why.trim() === '' ? {} : { why: input.why.trim() }),
      at,
      v: from.version + 1,
      into: idText(into.id),
      moved: {
        was: from.state === 'open' ? 'open' : 'archived',
        closedAt: from.closed_at,
        closedKept: (await closedOf(ctx, from)) !== undefined,
        ...(wake ? { woke: true, wokeClosedAt: into.closed_at } : {}),
        ...(await lineOf(ctx, from.id)),
        tabs: gained.tabs.map(tab => ({ id: tab.id, sha: shaOf(tab) })),
        word: { before, set },
      } satisfies Moved,
    });
    const rewrite =
      gained.tabs.length === 0 && set === current && !wake
        ? undefined
        : rewriteTarget(
            into,
            {
              ...intoBody,
              tabs: [...(intoBody.tabs ?? []), ...gained.tabs],
              ...(set === null || set === current ? {} : { autonomy: set }),
            },
            ferret ?? 'owner',
            at,
            wake,
          );
    const joinedFrom = [...(await joinedFromOf(ctx, into.id)), from.id];
    const done = await store.commit({
      request: {
        caller: 'asks',
        requestId: `join-topic:${ref}:${String(id)}:v${String(from.version)}:${String(into.version)}`,
        digest: digestOf('join-topic', [endId, id]),
        result: '{}',
      },
      statements: [
        holdsVersion(into.id, into.version),
        // The fact first: it lists the items that stand on the topic NOW, in this very transaction.
        writeFact(from.id, fact),
        {
          sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1
                WHERE id = ? AND kind = 'topic' AND version = ? AND state IN ('open', 'archived')`,
          params: [at, from.id, from.version],
          expectChanges: 1,
        },
        { sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [from.id] },
        // The items change the topic they stand on; nothing else of them is touched.
        { sql: 'UPDATE ask_objects SET topic_id = ? WHERE topic_id = ?', params: [into.id, from.id] },
        ...(rewrite?.statements ?? []),
        ...(rewrite !== undefined ? standing(into.id, await standingKeys(ctx, into)) : []),
        ...(wake ? [{ sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [into.id] }] : []),
        writeJoinedFrom(into.id, joinedFrom),
      ],
      changes: [mark(from.id), mark(into.id)],
    });
    if (!done.ok && done.error.kind === 'stale')
      throw new AskRefusedError(
        `${text(id)} or ${text(into.id)} changed while they were joined: read them again and say it again${
          joined.length === 0 ? '' : ` (already joined: ${joined.map(item => text(numberOf(item))).join(', ')})`
        }`,
        'stale',
      );
    const answer = unwrap(done);
    joined.push(idText(id));
    tabs += gained.tabs.length;
    word = set === null ? undefined : set;
    const counts = await itemsOf(
      ctx,
      (await joinFactOf(ctx, { id: from.id, kind: 'topic', state: 'archived' }))?.moved.items,
    );
    items += counts.items;
    open += counts.open;
    await sayWhoseWentAlong(
      ctx,
      notes,
      (await joinFactOf(ctx, { id: from.id, kind: 'topic', state: 'archived' }))?.moved.items,
      into.from_ferret,
    );
    until = fact.until;
    if (!answer.replayed) {
      await withdrawWordQuestion(ctx, from.id);
      ctx.deps.publish.changed({ ask: idText(from.id) });
      ctx.deps.publish.changed({ ask: idText(into.id) });
      await tellLead(
        ctx,
        from,
        ferret,
        `${text(from.id)} was joined into ${text(into.id)} by ${name}${fact.why === undefined ? '' : `: ${fact.why}`}. Write there from now on.`,
        `topic-joined:${String(from.id)}:${at}`,
      );
    }
  }
  return { into: idText(endId), joined, already, items, open, tabs, word, notes, undoUntil: until };
}

/**
 * The open questions that went along and were asked by ANOTHER ferret than the lead of the target: the one who joins reads whose they are.
 * Nothing about them moves: the ferret that asked, the address of its answer, its waiting yes and its entry key stay as they were, so an answer
 * given after the join (or after the Undo) reaches the ferret that asked, never the lead of the topic.
 */
async function sayWhoseWentAlong(
  ctx: TopicsContext,
  notes: string[],
  list: readonly number[] | undefined,
  lead: string | null,
): Promise<void> {
  if (list === undefined || list.length === 0) return;
  const found = await ctx.deps.store.rows<{ id: number; raiser: string }>({
    sql: `SELECT id, raiser FROM asks WHERE id IN (SELECT value FROM json_each(?)) AND state = 'open' AND raised_by = 'agent' AND raiser <> ? ORDER BY id LIMIT 50`,
    params: [JSON.stringify(list), lead ?? ''],
  });
  const by = new Map<string, number[]>();
  for (const row of found) by.set(row.raiser, [...(by.get(row.raiser) ?? []), row.id]);
  for (const [ferret, ids] of by) {
    const name = (await ctx.deps.nameOf?.(ferret)) ?? 'another ferret';
    notes.push(
      `${String(ids.length)} open ${ids.length === 1 ? 'question' : 'questions'} of ${name} went along (${ids.map(id => `^A${String(id)}`).join(', ')}): the answer still goes to ${name}`,
    );
  }
}

/** How many items a join moved and how many of them still wait. */
async function itemsOf(
  ctx: TopicsContext,
  list: readonly number[] | undefined,
): Promise<{ readonly items: number; readonly open: number }> {
  if (list === undefined || list.length === 0) return { items: 0, open: 0 };
  const found = await ctx.deps.store.one<{ n: number; waiting: number | null }>({
    sql: `SELECT count(*) AS n, sum(CASE WHEN state = 'open' THEN 1 ELSE 0 END) AS waiting FROM asks WHERE id IN (SELECT value FROM json_each(?))`,
    params: [JSON.stringify(list)],
  });
  return { items: found?.n ?? list.length, open: found?.waiting ?? 0 };
}

/** The lead of a topic is told, once and quietly, unless it is the one that did it. A failure to tell never undoes the join. */
async function tellLead(
  ctx: TopicsContext,
  row: Pick<AskDb, 'from_ferret'>,
  by: string | undefined,
  sentence: string,
  sendId: string,
): Promise<void> {
  const lead = row.from_ferret;
  if (ctx.deps.tell === undefined || lead === null || lead === '' || isOwner(lead) || lead === by) return;
  // A lead that was stopped hears ONE line for all that other ferrets did meanwhile, not one for each (`tidied-while-stopped.ts`).
  if (await tellWhileStopped(ctx, lead, by)) return;
  try {
    await ctx.deps.tell(lead, sentence, sendId);
  } catch {
    // What was done stays done; the lead reads it from the redirect on its next write.
  }
}

// ─── Undo ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Takes the join of the topic `ref` back: the items it moved go back (those still on the target), the tabs it added come off (those not edited
 * since: an edited one stays and says so), the target's word comes back unless somebody changed it since, and the topic is open (or closed) as it
 * was. What came in after the join stays where it is. Backward order: a target that was itself joined into another is refused until that is undone.
 */
export async function unjoinTopic(ctx: TopicsContext, by: string, ref: AskRef): Promise<TopicUnjoinResult> {
  const { store, clock } = ctx.deps;
  const from = await store.ask(numberOf(ref));
  if (from?.kind !== 'topic') throw new AskRefusedError(`${ref} is no topic`, 'not-found');
  const ferret = await mayTidy(ctx, by, from, 'Taking a join back', undefined, false);
  const now = clock.now();
  const fact = await joinFactOf(ctx, from);
  if (fact === undefined || fact.until <= now)
    throw new AskRefusedError(
      `there is no join of ${ref} to take back: it was not joined, the 30 days have passed, or it was written to since`,
      'invalid',
    );
  // What the owner joined himself, only the owner takes back (the fact holds who).
  if (ferret !== undefined && fact.by === 'owner')
    throw new AskForbiddenError(`the join of ${ref} was made by the owner: only the owner takes it back`);
  const target = await store.ask(fact.into);
  if (target === undefined) throw new AskNotFoundError(String(fact.into));
  const further = await joinFactOf(ctx, target);
  if (further !== undefined)
    throw new AskRefusedError(`undo ${text(target.id)} into ${text(further.into)} first`, 'invalid');
  if (ferret !== undefined) await mayTidy(ctx, by, target, 'Taking a join back', undefined, false);
  const shutTarget = await closedOf(ctx, target);
  if (ferret !== undefined && shutTarget?.by === 'owner')
    throw new AskForbiddenError(`${text(target.id)} was closed by the owner: only the owner takes this join back`);
  const moved = fact.moved;
  const intoObject = await store.one<ObjectDb>(planObject(target.id));
  if (intoObject === undefined) throw new AskRefusedError(`${text(target.id)} has no words`, 'invalid');
  const body = bodyOf(intoObject);
  const notes: string[] = [];
  // Tabs: only those still as the join wrote them come off; an edited one stays and says so.
  const added = new Map(moved.tabs.map(tab => [tab.id, tab.sha]));
  const kept: StoredTab[] = [];
  for (const tab of body.tabs ?? []) {
    const sha = added.get(tab.id);
    if (sha === undefined) kept.push(tab);
    else if (sha !== shaOf(tab)) {
      kept.push(tab);
      notes.push(`the tab "${tab.title}" was changed after the join, so it stays on ${text(target.id)}`);
    }
  }
  // The word is worked out anew: what the target had before this join, narrowed by EVERY topic still joined into it (an Undo never widens
  // what another join narrowed). A word the owner gave since the join stays.
  const remaining = (await joinedFromOf(ctx, target.id)).filter(id => id !== from.id);
  const stillJoined: ('own' | 'ask' | null)[] = [];
  for (const id of remaining) {
    const row = await store.ask(id);
    if (row === undefined || (await joinFactOf(ctx, row))?.into !== target.id) continue;
    const object = await store.one<ObjectDb>(planObject(id));
    if (object !== undefined) stillJoined.push(wordOf(bodyOf(object)));
  }
  const current = wordOf(body);
  // Unchanged: the word is the one the join set AND the owner has not spoken about it since (his same word again leaves no other trace).
  const spoken = await spokenAtOf(ctx, target.id);
  const unchanged =
    moved.word !== undefined && current === moved.word.set && (spoken === undefined || spoken <= fact.at);
  const wordNow = moved.word !== undefined && unchanged ? narrowed(moved.word.before, stillJoined) : current;
  const restore = wordNow !== current;
  if (moved.word !== undefined && !unchanged)
    notes.push(`${text(target.id)} keeps the word it has now: it was changed after the join`);
  const tabsChanged = kept.length !== (body.tabs ?? []).length;
  // The document keeps its own order of keys: a word put back stands where it stood.
  const document: Record<string, unknown> = { ...body, tabs: kept };
  if (wordNow === null) delete document.autonomy;
  else document.autonomy = wordNow;
  const rewrite = tabsChanged || restore ? rewriteTarget(target, document, ferret ?? 'owner', now) : undefined;
  const itemsBack = await store.one<{ n: number }>({
    sql: `SELECT count(*) AS n FROM ask_objects WHERE topic_id = ? AND ask_id IN (SELECT value FROM json_each(?))`,
    params: [target.id, JSON.stringify(moved.items ?? [])],
  });
  const done = await store.commit({
    request: {
      caller: 'asks',
      requestId: `unjoin-topic:${ref}:v${String(from.version)}`,
      digest: digestOf('unjoin-topic', ref),
      result: '{}',
    },
    statements: [
      holdsVersion(target.id, target.version),
      {
        sql: `UPDATE ask_objects SET topic_id = ? WHERE topic_id = ? AND ask_id IN (SELECT value FROM json_each(?))`,
        params: [from.id, target.id, JSON.stringify(moved.items ?? [])],
      },
      ...(rewrite?.statements ?? []),
      ...(rewrite !== undefined ? standing(target.id, await standingKeys(ctx, target)) : []),
      // The topic only slept before the join woke it: when nothing else is left on it, it sleeps again at the time it had.
      ...(moved.woke === true && remaining.length === 0
        ? [
            {
              sql: `UPDATE asks SET state = 'archived', closed_at = ?, version = version + 1
                    WHERE id = ? AND kind = 'topic' AND state = 'open'
                      AND NOT EXISTS (SELECT 1 FROM ask_objects o JOIN asks a ON a.id = o.ask_id WHERE o.topic_id = ? AND a.kind = 'agenda' AND (a.state = 'open' OR a.raised_at > ?))`,
              params: [moved.wokeClosedAt ?? now, target.id, target.id, fact.at],
            },
          ]
        : []),
      writeJoinedFrom(target.id, remaining),
      // The topic is as it was; its version moves, so the fact ends by itself and a second Undo finds nothing.
      {
        sql: `UPDATE asks SET state = ?, closed_at = ?, version = version + 1
              WHERE id = ? AND kind = 'topic' AND version = ? AND state = 'archived'`,
        params: [moved.was, moved.closedAt ?? null, from.id, from.version],
        expectChanges: 1,
      },
      // A topic that stood closed or deleted before the join is closed as it was: its fact is stamped at the new version.
      ...(moved.closedKept === true ? standing(from.id, ['closed']) : []),
      ...(moved.line === undefined
        ? []
        : [
            {
              sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy', json_set(json(?), '$.v', (SELECT version FROM asks WHERE id = ?)))
                    WHERE ask_id = ? AND v = ${newestRow} AND json_valid(content_json)`,
              params: [JSON.stringify(moved.line), from.id, from.id, from.id],
            },
          ]),
    ],
    changes: [mark(from.id), mark(target.id)],
  });
  if (!done.ok && done.error.kind === 'stale')
    throw new AskRefusedError(
      `${ref} or ${text(target.id)} changed while the join was taken back: read them again`,
      'stale',
    );
  if (!unwrap(done).replayed) {
    ctx.deps.publish.changed({ ask: idText(from.id) });
    ctx.deps.publish.changed({ ask: idText(target.id) });
    await tellLead(
      ctx,
      from,
      ferret,
      `${text(from.id)} is on its own again: the join into ${text(target.id)} was taken back.`,
      `topic-unjoined:${String(from.id)}:${now}`,
    );
  }
  return { undone: true, topic: idText(from.id), items: itemsBack?.n ?? 0, notes };
}

/**
 * The topic a write onto `topic` really lands on: a joined topic's number leads to the END of the chain, so an item (a plan question, a
 * design, a ferret's own item, the owner's) never wakes a topic that was joined and never waits on a place nobody reads. Anything else, as it is.
 */
export async function followedTopic(ctx: TopicsContext, topic: AskId | undefined): Promise<AskId | undefined> {
  if (topic === undefined) return undefined;
  const end = await endOf(ctx, numberOf(topic));
  return end === numberOf(topic) ? topic : idText(end);
}
