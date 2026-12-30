/**
 * The JSON documents that lie as TEXT inside a column of a worker-db store (`body_json`, `request_json`, a task's `body` …),
 * and how a change of their schema is judged (`docs/upgrade-step.md`, "The schema record", columns).
 *
 * The CREATE statements say TEXT; what the text must hold is a zod schema in the program. Each column is one entry of
 * {@link COLUMNS}: the schema the READER parses with (`read: 'parse'`), or, where the reader only casts (`JSON.parse(x) as T`),
 * the schema the WRITER checks the document with, put together here from the program's own exports (`read: 'cast'`). A column
 * with no schema on either side is a recorded gap with its reason. Nothing here changes how a column is read or written.
 *
 * A file has an upgrade step per `format`; a column cannot: the kernel refuses a step with no `ADD COLUMN`, and a step only
 * goes up from the format just before, so a computer that skipped one update could not open its asks. So for a column the
 * check keeps the JSON Schema itself (`config/stored-columns/<id>.json`, written by `--write`) and covers a change only when
 * it PROVES from the old and the new that every old document is still right ({@link widerProblem}). What it does not know is red.
 */
import { z } from 'zod';

/** JSON with every object's keys sorted, so a re-ordered literal hashes the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** The canonical JSON Schema of what a reader (or a writer's check) accepts: the INPUT side, as `documentHash` has it. */
export const jsonSchemaOf = (schema: z.ZodType): unknown =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', cycles: 'ref', reused: 'inline' });

/**
 * The text of a column's schema file: sorted keys, two spaces, and an array of plain values on one line when it fits in 120
 * columns, which is exactly how the repo's formatter (treefmt) writes JSON, so a commit with its hooks never rewrites the file.
 */
export function schemaFileText(json: unknown): string {
  const WIDTH = 120;
  const scalar = (value: unknown): boolean => value === null || typeof value !== 'object';
  const render = (value: unknown, indent: string, prefix: string, comma: string): string => {
    if (Array.isArray(value)) {
      if (value.length === 0) return `${prefix}[]${comma}`;
      if (value.every(scalar)) {
        const inline = `${prefix}[${value.map(item => JSON.stringify(item)).join(', ')}]${comma}`;
        if (indent.length + inline.length <= WIDTH) return inline;
      }
      const inner = `${indent}  `;
      const lines = value.map(
        (item, index) => `${inner}${render(item, inner, '', index === value.length - 1 ? '' : ',')}`,
      );
      return `${prefix}[\n${lines.join('\n')}\n${indent}]${comma}`;
    }
    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value).sort();
      if (keys.length === 0) return `${prefix}{}${comma}`;
      const inner = `${indent}  `;
      const lines = keys.map(
        (key, index) =>
          `${inner}${render((value as Record<string, unknown>)[key], inner, `${JSON.stringify(key)}: `, index === keys.length - 1 ? '' : ',')}`,
      );
      return `${prefix}{\n${lines.join('\n')}\n${indent}}${comma}`;
    }
    return `${prefix}${JSON.stringify(value)}${comma}`;
  };
  return `${render(json, '', '', '')}\n`;
}

/** The file a column's schema is kept in: `config/stored-columns/<id with every odd character as _>.json`. */
export const columnFile = (id: string): string => `config/stored-columns/${id.replace(/[^A-Za-z0-9_.-]+/gu, '_')}.json`;

// ─── the columns ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Loads a module of the repo by its path from the root. */
export type Load = (file: string) => Promise<Record<string, unknown>>;

export interface ColumnSpec {
  /** The store's record id (`<package id>:<path>`). */
  readonly store: string;
  readonly table: string;
  readonly column: string;
  /** `parse`: the reader parses with the schema. `cast`: the reader only casts; the schema is the writer's. */
  readonly read: 'parse' | 'cast';
  /** The schema, put together from the program's own exports. Absent: a gap, and `gap` says why. */
  readonly build?: (load: Load) => Promise<z.ZodType>;
  readonly gap?: string;
}

export const columnId = (spec: Pick<ColumnSpec, 'store' | 'table' | 'column'>): string =>
  `${spec.store}#${spec.table}.${spec.column}`;

const ASKS_INPUT = 'packages/core/asks/contract/v2/input.ts';
const ASKS_TOPICS = 'packages/core/asks/contract/v2/topics.ts';
const ASKS_PAGE = 'packages/core/asks/contract/v2/item-page.ts';
const LOOPS_FINDING = 'packages/plugins/loops/contract/round/finding.ts';

const pick = async <T>(load: Load, file: string, name: string): Promise<T> => {
  const found = (await load(file))[name];
  if (found === undefined) throw new Error(`${name} is not exported by ${file}`);
  return found as T;
};

/** The shape of a schema the program exports (a refined object still has its `shape`). */
const shapeOf = (schema: z.ZodType): Record<string, z.ZodType> =>
  (schema as unknown as { shape: Record<string, z.ZodType> }).shape;
const unwrap = (schema: z.ZodType): z.ZodType => (schema as unknown as { unwrap: () => z.ZodType }).unwrap();

/** An agenda's document: what `item-writes.ts` and `agenda-writes.ts` store (`whereWeAre`, `rounds`, `links`, and `page` for an item). */
async function agendaDocument(load: Load): Promise<z.ZodType> {
  const AgendaRoundSchema = await pick<z.ZodType>(load, ASKS_TOPICS, 'AgendaRoundSchema');
  const AgendaBodySchema = await pick<z.ZodType>(load, ASKS_TOPICS, 'AgendaBodySchema');
  const ItemPageSchema = await pick<z.ZodType>(load, ASKS_PAGE, 'ItemPageSchema');
  const body = shapeOf(AgendaBodySchema);
  return z.strictObject({
    whereWeAre: body.whereWeAre as z.ZodType,
    rounds: z.array(AgendaRoundSchema).min(1),
    links: body.links as z.ZodType,
    page: ItemPageSchema.optional(),
  });
}

/** A topic's document: its tabs (as the owner's write checks them), autonomy and pinned suggestions. */
async function topicDocument(load: Load): Promise<z.ZodType> {
  const TopicBodySchema = await pick<z.ZodType>(load, ASKS_TOPICS, 'TopicBodySchema');
  const body = shapeOf(TopicBodySchema);
  return z.strictObject({
    autonomy: body.autonomy as z.ZodType,
    pinned: body.pinned as z.ZodType,
    tabs: body.tabs as z.ZodType,
  });
}

/** The projection an OLD item keeps (`writeProjection`): the tabs without their bodies. */
async function projectedTopic(load: Load): Promise<z.ZodType> {
  const TopicBodySchema = await pick<z.ZodType>(load, ASKS_TOPICS, 'TopicBodySchema');
  const TopicTabSchema = await pick<z.ZodType>(load, ASKS_TOPICS, 'TopicTabSchema');
  const body = shapeOf(TopicBodySchema);
  const tab = shapeOf(TopicTabSchema);
  return z.strictObject({
    autonomy: body.autonomy as z.ZodType,
    pinned: body.pinned as z.ZodType,
    tabs: z.array(
      z.strictObject({ id: tab.id as z.ZodType, title: tab.title as z.ZodType, type: tab.type as z.ZodType }),
    ),
  });
}

const objectDocument = async (load: Load): Promise<z.ZodType> =>
  z.union([await agendaDocument(load), await topicDocument(load), await projectedTopic(load)]);

const raised = async (load: Load, key: string): Promise<z.ZodType> =>
  unwrap(shapeOf(await pick<z.ZodType>(load, ASKS_INPUT, 'RaiseInputSchema'))[key] as z.ZodType);

/**
 * One version row: a plain ask's words (as raised), or an object's (title, why, context, document, and of an agenda who wrote it); the fact `finished`
 * rides on either. An agenda's older version is cut down to its words (`keep-words.ts`): no rounds, and `said` keeps which round it stood in.
 */
async function versionContent(load: Load): Promise<z.ZodType> {
  const raise = shapeOf(await pick<z.ZodType>(load, ASKS_INPUT, 'RaiseInputSchema'));
  const finished = z.strictObject({ answered: z.boolean() }).optional();
  const plain = z.strictObject({
    title: raise.title as z.ZodType,
    why: raise.why as z.ZodType,
    recommendation: raise.recommendation as z.ZodType,
    howToResolve: raise.howToResolve as z.ZodType,
    context: raise.context as z.ZodType,
    options: raise.options as z.ZodType,
    urgency: raise.urgency as z.ZodType,
    tabs: raise.tabs as z.ZodType,
    kind: raise.kind as z.ZodType,
    fields: raise.fields as z.ZodType,
    finished,
  });
  const object = z.strictObject({
    title: raise.title as z.ZodType,
    why: raise.why as z.ZodType,
    context: raise.context as z.ZodType,
    document: await objectDocument(load),
    by: z.string().optional(),
    finished,
  });
  const body = shapeOf(await pick<z.ZodType>(load, ASKS_TOPICS, 'AgendaBodySchema'));
  const words = z.strictObject({
    title: raise.title as z.ZodType,
    why: raise.why as z.ZodType,
    context: z.literal(''),
    by: z.string().nullable(),
    document: z.strictObject({
      whereWeAre: body.whereWeAre as z.ZodType,
      rounds: z.array(z.never()).max(0),
      links: body.links as z.ZodType,
    }),
    said: z.strictObject({ round: z.number().int(), need: z.string().nullable() }),
  });
  return z.union([plain, object, words]);
}

/** A task's `body`: the card as the reader parses it, less the history (its own table) and plus the lane the body keeps. */
async function cardBody(load: Load): Promise<z.ZodType> {
  const CardSchema = await pick<z.ZodType>(load, 'packages/plugins/board/contract/wire.ts', 'CardSchema');
  const { history: _history, ...rest } = shapeOf(CardSchema);
  return z.object({ ...rest, laneId: z.string() });
}

/** A finding's `json`: the words the reviewer sent; `id`, `issue` and `reviewer` live in their own columns. */
async function findingWords(load: Load): Promise<z.ZodType> {
  const {
    id: _id,
    issue: _issue,
    reviewer: _reviewer,
    ...rest
  } = shapeOf(await pick<z.ZodType>(load, LOOPS_FINDING, 'FindingSchema'));
  return z.strictObject(rest);
}

/** Every JSON column of every worker-db store, one entry each. A new one is added here, or `stored-columns.test.ts` goes red. */
export const COLUMNS: readonly ColumnSpec[] = [
  // asks.sqlite
  {
    store: 'asks:asks.sqlite',
    table: 'asks',
    column: 'options_json',
    read: 'cast',
    build: async load => z.array(await pick<z.ZodType>(load, ASKS_INPUT, 'AskOptionSchema')),
  },
  {
    store: 'asks:asks.sqlite',
    table: 'asks',
    column: 'fields_json',
    read: 'cast',
    build: async load => await raised(load, 'fields'),
  },
  {
    store: 'asks:asks.sqlite',
    table: 'asks',
    column: 'answer_json',
    read: 'cast',
    build: async load => await pick<z.ZodType>(load, ASKS_INPUT, 'AnswerInputSchema'),
  },
  {
    store: 'asks:asks.sqlite',
    table: 'ask_acts',
    column: 'answer_json',
    read: 'cast',
    build: async load => await pick<z.ZodType>(load, ASKS_INPUT, 'AnswerInputSchema'),
  },
  { store: 'asks:asks.sqlite', table: 'ask_versions', column: 'content_json', read: 'cast', build: versionContent },
  { store: 'asks:asks.sqlite', table: 'ask_objects', column: 'body_json', read: 'cast', build: objectDocument },
  {
    store: 'asks:asks.sqlite',
    table: 'ask_objects',
    column: 'answering',
    read: 'cast',
    gap: 'an interface only (PendingAnswer): no schema on either side',
  },
  {
    store: 'asks:asks.sqlite',
    table: 'ask_requests',
    column: 'request_json',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/core/asks/contract/v2/requests.ts', 'StoredRequestSchema'),
  },
  // board.sqlite
  { store: 'board:board.sqlite', table: 'tasks', column: 'body', read: 'parse', build: cardBody },
  {
    store: 'board:board.sqlite',
    table: 'card_events',
    column: 'data',
    read: 'parse',
    build: async load => await pick<z.ZodType>(load, 'packages/plugins/board/contract/wire.ts', 'CardEventSchema'),
  },
  // Only the rows of the kind `joined-into` hold a document there (`merge-records.ts`); every other kind holds an instant.
  {
    store: 'board:board.sqlite',
    table: 'card_links',
    column: 'state_at',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/board/daemon/lib/board/merge/record.ts', 'MergeRecordSchema'),
  },
  // designs.sqlite
  {
    store: 'board:designs.sqlite',
    table: 'designs',
    column: 'body',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/board/contract/designs-db.ts', 'StoredDesignSchema'),
  },
  {
    store: 'board:designs.sqlite',
    table: 'design_comments',
    column: 'body',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(
        load,
        'packages/plugins/board/contract/work/design-comments.ts',
        'StoredDesignCommentSchema',
      ),
  },
  // loops.sqlite
  {
    store: 'loops:loops.sqlite',
    table: 'round_runs',
    column: 'config',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/loops/contract/round-run.ts', 'RoundRunConfigSchema'),
  },
  {
    store: 'loops:loops.sqlite',
    table: 'rounds',
    column: 'checkpoint',
    read: 'cast',
    gap: 'free JSON a reviewer sends, bounded by its size only: no schema on either side',
  },
  { store: 'loops:loops.sqlite', table: 'findings', column: 'json', read: 'parse', build: findingWords },
  {
    store: 'loops:loops.sqlite',
    table: 'rulings',
    column: 'evidence_seen',
    read: 'parse',
    build: async load => z.array(await pick<z.ZodType>(load, LOOPS_FINDING, 'EvidenceSchema')),
  },
  {
    store: 'loops:loops.sqlite',
    table: 'round_outbox',
    column: 'message',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/loops/daemon/lib/rounds/ledger.ts', 'OutboxMessageSchema'),
  },
  {
    store: 'loops:loops.sqlite',
    table: 'round_outbox',
    column: 'built',
    read: 'cast',
    gap: 'the board answer `{ moved, reason? }`, an inline type only: no schema on either side',
  },
  {
    store: 'loops:loops.sqlite',
    table: 'round_judged',
    column: 'needs',
    read: 'cast',
    gap: 'NeedMarks, an interface only: no schema on either side',
  },
  {
    store: 'loops:loops.sqlite',
    table: 'round_judgements',
    column: 'reasons',
    read: 'parse',
    build: async () => z.array(z.string()),
  },
  {
    store: 'loops:loops.sqlite',
    table: 'watches',
    column: 'spec_json',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/loops/contract/watch/spec.ts', 'WatchSpecSchema'),
  },
  {
    store: 'loops:loops.sqlite',
    table: 'watches',
    column: 'stats_json',
    read: 'parse',
    build: async load =>
      await pick<z.ZodType>(load, 'packages/plugins/loops/contract/watch-wire.ts', 'WatchStatsSchema'),
  },
];

/**
 * A TEXT column the guard would take for JSON (its name ends in `_json`, or the package parses it as JSON) that is NOT a stored
 * document, with the reason. A reviewer reads each one. Key: `<store id>#<table>.<column>`.
 */
export const NOT_JSON: Readonly<Record<string, string>> = {
  'asks:asks.sqlite#ask_messages.text': 'the words of one message, plain text',
  'asks:asks.sqlite#asks_fts_state.value': 'a counter of the search index backfill, plain text',
  'board:board.sqlite#card_events.text':
    'the first 4 KiB of the event words, for lists: plain text (the event is in data)',
  'board:board.sqlite#retention_marks.value': 'when the retention job last ran and how far it has read: a plain mark',
  'board:board.sqlite#tasks_fts_state.value': 'a counter of the search index backfill, plain text',
  'loops:loops.sqlite#unsent_wakes.message': 'the words of a wake that could not be sent, plain text',
};

// ─── "wider": what the check can prove ────────────────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keywords that say nothing about which documents are right. */
const NOTES = new Set([
  '$schema',
  '$id',
  'id',
  'title',
  'description',
  'examples',
  'deprecated',
  '$comment',
  'readOnly',
  'writeOnly',
]);
const LOWER = new Set(['minLength', 'minItems', 'minimum', 'exclusiveMinimum', 'minProperties']);
const UPPER = new Set(['maxLength', 'maxItems', 'maximum', 'exclusiveMaximum', 'maxProperties']);
const SAME = new Set(['pattern', 'format', 'multipleOf', 'uniqueItems', 'contentEncoding', 'contentMediaType']);

const stripNotes = (schema: Json): Json =>
  Object.fromEntries(Object.entries(schema).filter(([key]) => !NOTES.has(key)));
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
const valuesOf = (schema: Json): readonly unknown[] | undefined =>
  Array.isArray(schema.enum) ? schema.enum : 'const' in schema ? [schema.const] : undefined;
const typesOf = (schema: Json): readonly string[] | undefined =>
  Array.isArray(schema.type) ? (schema.type as string[]) : typeof schema.type === 'string' ? [schema.type] : undefined;

/**
 * `undefined` when the new JSON Schema PROVABLY accepts every document the old one did; otherwise the sentence that says what it
 * could not prove. Proven: a new property that is not required, a new member of an enum or a union, a limit that got looser, a
 * requirement dropped. A new property with a `default` is refused on a column the reader only CASTS (a cast fills no default).
 * Everything else, and every keyword it does not know, is refused.
 */
export function widerProblem(
  before: unknown,
  after: unknown,
  options: { readonly cast: boolean },
  path = '$',
): string | undefined {
  if (same(before, after)) return undefined;
  if (!isObject(before) || !isObject(after)) return `${path}: a schema is not an object`;
  const o = stripNotes(before);
  const n = stripNotes(after);
  if (same(o, n)) return undefined;
  const unionKey = ['anyOf', 'oneOf'].find(key => key in o || key in n);
  if (unionKey !== undefined) return unionProblem(o, n, unionKey, options, path);
  const keys = new Set([...Object.keys(o), ...Object.keys(n)]);
  for (const key of keys) {
    const was = o[key];
    const now = n[key];
    if (same(was, now)) continue;
    const problem = keywordProblem(key, was, now, o, n, options, path);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function unionProblem(
  o: Json,
  n: Json,
  key: string,
  options: { readonly cast: boolean },
  path: string,
): string | undefined {
  const members = (schema: Json): readonly unknown[] | undefined => {
    const list = schema[key];
    if (!Array.isArray(list)) return Object.keys(schema).length === 0 ? undefined : [schema];
    return Object.keys(schema).some(other => other !== key) ? undefined : list;
  };
  const was = members(o);
  const now = members(n);
  if (was === undefined || now === undefined)
    return `${path}: a union changed together with other keywords: not proven wider`;
  for (const [index, member] of was.entries()) {
    const problems = now.map(candidate => widerProblem(member, candidate, options, `${path}.${key}[${index}]`));
    if (problems.every(problem => problem !== undefined))
      return `${path}: member ${index} of the union is gone or narrower (no member of the new union accepts all of what it accepted; against each: ${[...new Set(problems)].slice(0, 6).join(' | ')})`;
  }
  return undefined;
}

function keywordProblem(
  key: string,
  was: unknown,
  now: unknown,
  o: Json,
  n: Json,
  options: { readonly cast: boolean },
  path: string,
): string | undefined {
  const at = `${path}.${key}`;
  if (key === 'type') {
    const before = typesOf(o);
    const after = typesOf(n);
    return before !== undefined && after !== undefined && before.every(type => after.includes(type))
      ? undefined
      : `${at}: the type changed`;
  }
  if (key === 'enum' || key === 'const') {
    const before = valuesOf(o);
    const after = valuesOf(n);
    if (before === undefined) return after === undefined ? undefined : `${at}: a value list was added (tighter)`;
    if (after === undefined) return undefined; // the list went: every value is accepted still
    return before.every(value => after.some(candidate => same(value, candidate)))
      ? undefined
      : `${at}: an enum member is gone`;
  }
  if (key === 'properties') return propertiesProblem(o, n, options, path);
  if (key === 'required') {
    const before = new Set(Array.isArray(was) ? (was as string[]) : []);
    const added = (Array.isArray(now) ? (now as string[]) : []).filter(name => !before.has(name));
    return added.length === 0 ? undefined : `${at}: ${added.join(', ')} became required`;
  }
  if (key === 'additionalProperties') {
    if (was === false) return undefined; // extras were refused; now they are not (or are checked): wider
    if (now === false) return `${at}: extra keys were allowed and are refused now`;
    if (isObject(was) && isObject(now)) return widerProblem(was, now, options, at);
    return was === undefined || was === true
      ? now === undefined || now === true
        ? undefined
        : `${at}: tighter`
      : `${at}: not proven wider`;
  }
  if (key === 'items' || key === 'propertyNames') return widerProblem(was, now, options, at);
  if (LOWER.has(key))
    return typeof now === 'number' && typeof was === 'number' && now <= was
      ? undefined
      : now === undefined
        ? undefined
        : `${at}: a tighter lower limit`;
  if (UPPER.has(key))
    return typeof now === 'number' && typeof was === 'number' && now >= was
      ? undefined
      : now === undefined
        ? undefined
        : `${at}: a tighter upper limit`;
  if (SAME.has(key)) return `${at}: changed`;
  if (key === 'default') return `${at}: a default changed or was added to an existing value`;
  return `${at}: the comparison does not know "${key}", so it cannot prove the change is wider`;
}

function propertiesProblem(o: Json, n: Json, options: { readonly cast: boolean }, path: string): string | undefined {
  const was = isObject(o.properties) ? o.properties : {};
  const now = isObject(n.properties) ? n.properties : {};
  const required = new Set(Array.isArray(n.required) ? (n.required as string[]) : []);
  for (const name of Object.keys(was)) {
    if (!(name in now)) return `${path}.properties.${name}: the property is gone or renamed`;
    const problem = widerProblem(was[name], now[name], options, `${path}.properties.${name}`);
    if (problem !== undefined) return problem;
  }
  for (const name of Object.keys(now)) {
    if (name in was) continue;
    if (required.has(name)) return `${path}.properties.${name}: a new property that is required`;
    if (options.cast && isObject(now[name]) && 'default' in (now[name] as Json))
      return `${path}.properties.${name}: a new property with a default on a column the reader only casts (a cast fills no default)`;
  }
  return undefined;
}
