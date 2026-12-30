/**
 * JOINING TOPICS (the owner, 2026-12-29: "allow them to ... merge topics"). A lead ferret joins topics it leads (and those of ferrets below
 * it) into one, and the join can be taken back. Nothing is rewritten and nothing is deleted:
 *
 *  - the items of the joined topic change the topic they stand on (`ask_objects.topic_id`), whole, with their answers, the owner's words,
 *    links, open Requests and questions of the program, so no word of the owner's can go missing;
 *  - the words of the joined topic (premise, context, tabs) become tabs of the other, each named with where it comes from, copied by value;
 *    when they would not fit the limits of one topic ONE tab says where they are, and no word is cut (the joined topic stays whole under
 *    its number, archived);
 *  - ONE key, `joined`, is written in the newest `ask_versions` row of the joined topic in the SAME commit (no table, no column: every build
 *    opens the file): who, why, when, the topic it went into, and by number and kind only what moved. It is the redirect (the old number leads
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
import type { Plan } from '../store/queries.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { closedOf, mayTidy } from './closing.ts';
import { mark, numberOf } from './service-parts.ts';
import { type ObjectDb, type ObjectWrite, planObject, rewriteObject, sizeProblem } from './statements.ts';
import { undoUntil, TIDY_WHY_MAX } from './tidy.ts';
import type { TopicsContext } from './context.ts';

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

/** The fact a join writes on the joined topic. */
export interface JoinFact {
  /** The asks.version the join made: the fact counts only while the topic is archived and still at it. */
  readonly v: number;
  readonly into: number;
  readonly by: 'owner' | 'ferret';
  readonly name: string;
  readonly ferret?: string;
  readonly why?: string;
  readonly at: string;
  readonly until: string;
  readonly project?: string;
  readonly moved: Moved;
}

/** The newest version row's two keys: only what a join reads (a topic's words may weigh 400,000 characters). */
const joinContent = (id: number): Plan => ({
  sql: `SELECT CASE WHEN json_valid(content_json)
          THEN json_object('joined', json(json_extract(content_json, '$.joined')), 'joinedFrom', json(json_extract(content_json, '$.joinedFrom')))
          ELSE '{}' END AS content_json
        FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1`,
  params: [id],
});

const readKeys = async (
  ctx: TopicsContext,
  id: number,
): Promise<{ readonly joined?: Partial<JoinFact> | null; readonly joinedFrom?: readonly number[] | null }> => {
  const found = await ctx.deps.store.one<{ content_json: string }>(joinContent(id));
  return JSON.parse(found?.content_json ?? '{}') as {
    joined?: Partial<JoinFact> | null;
    joinedFrom?: readonly number[] | null;
  };
};

/** The join of `row` that still counts (it is archived and still at the version the join made), or `undefined`. A fact of a wrong shape is none. */
export async function joinFactOf(
  ctx: TopicsContext,
  row: Pick<AskDb, 'id' | 'kind' | 'state' | 'version'>,
): Promise<JoinFact | undefined> {
  if (row.kind !== 'topic' || row.state !== 'archived') return undefined;
  const { joined } = await readKeys(ctx, row.id);
  const shaped =
    joined !== undefined &&
    joined !== null &&
    joined.v === row.version &&
    typeof joined.into === 'number' &&
    typeof joined.at === 'string' &&
    typeof joined.until === 'string' &&
    (joined.by === 'owner' || joined.by === 'ferret') &&
    joined.moved !== undefined;
  return shaped ? (joined as JoinFact) : undefined;
}

/**
 * Where a topic number leads: the END of the chain (a topic joined into one that was joined into another goes to the last), as ONE read for a
 * topic that was never joined. A loop or a chain that cannot be read stops where it stands.
 */
export async function endOf(ctx: TopicsContext, start: number): Promise<number> {
  let at = start;
  const seen = new Set<number>([start]);
  for (let hop = 0; hop < MAX_CHAIN; hop += 1) {
    const row = await ctx.deps.store.ask(at);
    if (row === undefined) return at;
    const fact = await joinFactOf(ctx, row);
    if (fact === undefined || seen.has(fact.into)) return at;
    at = fact.into;
    seen.add(at);
  }
  return at;
}

/** The topics that were joined into `target` (directly) and still count: the numbers a board list of the target also holds. */
export async function joinedInto(ctx: TopicsContext, target: number): Promise<readonly number[]> {
  const { joinedFrom } = await readKeys(ctx, target);
  const found: number[] = [];
  for (const id of Array.isArray(joinedFrom) ? (joinedFrom as readonly number[]) : []) {
    const row = await ctx.deps.store.ask(id);
    if (row !== undefined && (await joinFactOf(ctx, row))?.into === target) found.push(id);
  }
  return found;
}

/** Every topic that leads to `target` through joins, the target first: what a list of the target holds (a chain of joins is followed). */
export async function joinedAll(ctx: TopicsContext, target: number): Promise<readonly number[]> {
  const all = [target];
  for (let index = 0; index < all.length && all.length < 200; index += 1)
    for (const next of await joinedInto(ctx, all[index] as number)) if (!all.includes(next)) all.push(next);
  return all;
}

/** A topic a ferret deleted (bastian's fact: `deleted` in its newest row) is no topic to join. */
const isDeleted = async (ctx: TopicsContext, id: number): Promise<boolean> =>
  (await ctx.deps.store.one({
    sql: `SELECT 1 AS found FROM ask_versions WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)
          AND json_valid(content_json) AND json_extract(content_json, '$.deleted.v') = (SELECT version FROM asks WHERE id = ?)`,
    params: [id, id, id],
  })) !== undefined;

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
  if (wanted === undefined || other === undefined || wanted !== other)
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

/** The rewrite of the target with `document` (the version it was read at is the guard). */
function rewriteTarget(
  row: AskDb,
  document: unknown,
  by: string,
  at: string,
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
  return { write, statements: rewriteObject({ id: row.id, version: row.version, write, reopen: false, at, by }) };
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
const writeFact = (id: number, fact: JoinFact): Statement => ({
  sql: `UPDATE ask_versions
        SET content_json = json_set(content_json, '$.joined',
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

/** A guard that changes nothing and fails when the topic moved since it was read: the join and its Undo are written against the version they read. */
const holdsVersion = (id: number, version: number): Statement => ({
  sql: 'UPDATE asks SET version = version WHERE id = ? AND version = ?',
  params: [id, version],
  expectChanges: 1,
});

/** The sentence a ferret reads when the one it wrote on was joined: where to write instead. */
export const joinedSentence = (from: number, into: number): string =>
  `${text(from)} was joined into ${text(into)}. Write on ${text(into)} instead.`;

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
    const project = await sameProject(ctx, by, from, into);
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
    const before = wordOf(intoBody);
    const set = narrowed(before, [wordOf(fromBody)]);
    if (set !== before)
      notes.push(`${text(endId)} asks before it goes on by itself: ${text(id)} had no word to go on by itself`);
    const name = ferret === undefined ? 'the owner' : ((await ctx.deps.nameOf?.(ferret)) ?? 'a ferret');
    const fact: JoinFact = {
      v: from.version + 1,
      into: into.id,
      by: ferret === undefined ? 'owner' : 'ferret',
      name,
      ...(ferret === undefined ? {} : { ferret }),
      ...(input.why === undefined || input.why.trim() === '' ? {} : { why: input.why.trim().slice(0, TIDY_WHY_MAX) }),
      at,
      until: undoUntil(at),
      ...(project === undefined ? {} : { project }),
      moved: {
        was: from.state === 'open' ? 'open' : 'archived',
        tabs: gained.tabs.map(tab => ({ id: tab.id, sha: shaOf(tab) })),
        word: { before, set },
      },
    };
    const rewrite =
      gained.tabs.length === 0 && set === before
        ? undefined
        : rewriteTarget(
            into,
            {
              ...intoBody,
              tabs: [...(intoBody.tabs ?? []), ...gained.tabs],
              ...(set === null || set === before ? {} : { autonomy: set }),
            },
            ferret ?? 'owner',
            at,
          );
    const listed = (await readKeys(ctx, into.id)).joinedFrom;
    const joinedFrom = [...(Array.isArray(listed) ? listed : []), from.id];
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
          sql: `UPDATE asks SET state = 'archived', closed_at = CASE WHEN state = 'archived' THEN closed_at ELSE ? END, version = version + 1
                WHERE id = ? AND kind = 'topic' AND version = ? AND state IN ('open', 'archived')`,
          params: [at, from.id, from.version],
          expectChanges: 1,
        },
        { sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?', params: [from.id] },
        // The items change the topic they stand on; nothing else of them is touched.
        { sql: 'UPDATE ask_objects SET topic_id = ? WHERE topic_id = ?', params: [into.id, from.id] },
        ...(rewrite?.statements ?? []),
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
    const written = await readKeys(ctx, from.id);
    const counts = await itemsOf(ctx, (written.joined as JoinFact | null | undefined)?.moved.items);
    items += counts.items;
    open += counts.open;
    until = fact.until;
    if (!answer.replayed) {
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
  const target = await store.ask(fact.into);
  if (target === undefined) throw new AskNotFoundError(String(fact.into));
  const further = await joinFactOf(ctx, target);
  if (further !== undefined)
    throw new AskRefusedError(`undo ${text(target.id)} into ${text(further.into)} first`, 'invalid');
  if (ferret !== undefined) await mayTidy(ctx, by, target, 'Taking a join back', undefined, false);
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
  // The word: back as it was unless somebody changed it since (his newer word stays).
  const current = wordOf(body);
  const restore = moved.word !== undefined && current === moved.word.set && moved.word.before !== moved.word.set;
  if (moved.word !== undefined && !restore && current !== moved.word.set)
    notes.push(`${text(target.id)} keeps the word it has now: it was changed after the join`);
  const tabsChanged = kept.length !== (body.tabs ?? []).length;
  const { autonomy: _autonomy, ...rest } = body;
  const wordNow = restore ? (moved.word?.before ?? null) : current;
  const document = { ...rest, tabs: kept, ...(wordNow === null ? {} : { autonomy: wordNow }) };
  const rewrite = tabsChanged || restore ? rewriteTarget(target, document, ferret ?? 'owner', now) : undefined;
  const listed = (await readKeys(ctx, target.id)).joinedFrom;
  const remaining = (Array.isArray(listed) ? listed : []).filter(id => id !== from.id);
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
      writeJoinedFrom(target.id, remaining),
      // The topic is as it was; its version moves, so the fact ends by itself and a second Undo finds nothing.
      {
        sql: `UPDATE asks SET state = ?, closed_at = CASE WHEN ? = 'open' THEN ? ELSE closed_at END, version = version + 1
              WHERE id = ? AND kind = 'topic' AND version = ? AND state = 'archived'`,
        params: [moved.was, moved.was, now, from.id, from.version],
        expectChanges: 1,
      },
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
