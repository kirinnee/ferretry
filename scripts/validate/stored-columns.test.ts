import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { itemFile } from '../../packages/core/asks/contract/testing/item-file.ts';
import * as ops from '../../packages/core/kernel/worker-db/ops.ts';
import { type Computed, type Kernel, type Row, columnFileFindings, judge, load, memory } from './store-schemas.ts';
import {
  COLUMNS,
  NOT_JSON,
  type Load,
  canonical,
  columnFile,
  columnId,
  jsonSchemaOf,
  schemaFileText,
  widerProblem,
} from './stored-columns.ts';

const kernel = ops as unknown as Kernel;
const root = join(import.meta.dir, '..', '..');
const loadModule: Load = async file => (await import(join(root, file))) as Record<string, unknown>;
const specOf = (key: string) => {
  const found = COLUMNS.find(spec => columnId(spec) === key);
  if (found === undefined) throw new Error(`no column ${key}`);
  return found;
};
const builtJson = async (key: string): Promise<Record<string, unknown>> =>
  jsonSchemaOf(await (specOf(key).build as NonNullable<ReturnType<typeof specOf>['build']>)(loadModule)) as Record<
    string,
    unknown
  >;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const BODY = 'asks:asks.sqlite#ask_objects.body_json';
const cast = { cast: true };

// ─── what "wider" proves ──────────────────────────────────────────────────────────────────────────────────────────

const objectOf = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

describe('widerProblem: only a proven wider schema passes, every other change is red', () => {
  const old = objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y'] } }, ['a']);

  test('green: a new property that is not required, a new enum member, a looser limit, a dropped requirement', () => {
    expect(
      widerProblem(
        old,
        objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y'] }, b: { type: 'number' } }, ['a']),
        cast,
      ),
    ).toBeUndefined();
    expect(
      widerProblem(
        old,
        objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y', 'z'] } }, ['a']),
        cast,
      ),
    ).toBeUndefined();
    expect(
      widerProblem(old, objectOf({ a: { type: 'string', maxLength: 20 }, kind: { enum: ['x', 'y'] } }, ['a']), cast),
    ).toBeUndefined();
    expect(
      widerProblem(old, objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y'] } }, []), cast),
    ).toBeUndefined();
  });
  test('green: a new member of a union, and a note changed', () => {
    const one = { anyOf: [objectOf({ t: { const: 'a' } }, ['t'])] };
    const two = { anyOf: [objectOf({ t: { const: 'a' } }, ['t']), objectOf({ t: { const: 'b' } }, ['t'])] };
    expect(widerProblem(one, two, cast)).toBeUndefined();
    expect(
      widerProblem({ type: 'string', description: 'old' }, { type: 'string', description: 'new' }, cast),
    ).toBeUndefined();
  });
  test('red: a property gone or renamed, one that became required, a new required one, a type changed', () => {
    expect(widerProblem(old, objectOf({ kind: { enum: ['x', 'y'] } }, []), cast)).toContain('gone or renamed');
    expect(
      widerProblem(
        objectOf({ a: { type: 'string' }, b: { type: 'string' } }, ['a']),
        objectOf({ a: { type: 'string' }, b: { type: 'string' } }, ['a', 'b']),
        cast,
      ),
    ).toContain('became required');
    expect(
      widerProblem(
        old,
        objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y'] }, c: { type: 'string' } }, [
          'a',
          'c',
        ]),
        cast,
      ),
    ).toContain('required');
    expect(widerProblem(old, objectOf({ a: { type: 'number' }, kind: { enum: ['x', 'y'] } }, ['a']), cast)).toContain(
      'type changed',
    );
  });
  test('red: an enum member gone, a tighter limit, a union member gone, a strict object that was loose', () => {
    expect(
      widerProblem(old, objectOf({ a: { type: 'string', maxLength: 10 }, kind: { enum: ['x'] } }, ['a']), cast),
    ).toContain('enum member');
    expect(
      widerProblem(old, objectOf({ a: { type: 'string', maxLength: 5 }, kind: { enum: ['x', 'y'] } }, ['a']), cast),
    ).toContain('tighter');
    const two = { anyOf: [objectOf({ t: { const: 'a' } }, ['t']), objectOf({ t: { const: 'b' } }, ['t'])] };
    expect(widerProblem(two, { anyOf: [objectOf({ t: { const: 'a' } }, ['t'])] }, cast)).toContain('union');
    expect(widerProblem({ type: 'object', properties: {} }, objectOf({}), cast)).toContain('refused now');
  });
  test('red: a new property with a DEFAULT on a column the reader only casts; green when the reader parses', () => {
    const next = objectOf(
      { a: { type: 'string', maxLength: 10 }, kind: { enum: ['x', 'y'] }, d: { type: 'number', default: 1 } },
      ['a'],
    );
    expect(widerProblem(old, next, cast)).toContain('a cast fills no default');
    expect(widerProblem(old, next, { cast: false })).toBeUndefined();
  });
  test('red: a keyword the comparison does not know is never "fine"', () => {
    expect(widerProblem({ type: 'string' }, { type: 'string', not: { const: 'x' } }, cast)).toContain('does not know');
  });
});

describe('red first, on the REAL agenda document (what today lets through: the CREATE text never moves)', () => {
  const before = async () => await builtJson(BODY);
  /** The first object schema anywhere in the document that has this property. */
  const holder = (json: unknown, property: string): Record<string, unknown> | undefined => {
    if (Array.isArray(json)) return json.map(item => holder(item, property)).find(found => found !== undefined);
    if (typeof json !== 'object' || json === null) return undefined;
    const props = (json as { properties?: Record<string, unknown> }).properties;
    if (props !== undefined && property in props) return json as Record<string, unknown>;
    return Object.values(json)
      .map(item => holder(item, property))
      .find(found => found !== undefined);
  };
  const pageOf = (json: unknown): Record<string, unknown> => {
    const found = holder(json, 'page') as { properties: { page: Record<string, unknown> } };
    return found.properties.page;
  };
  const pageObject = (json: unknown): { properties: Record<string, unknown>; required: string[] } =>
    pageOf(json) as never;

  test('the real document has an item page with its own properties', async () => {
    const page = pageObject(await before());
    expect(Object.keys(page.properties)).toContain('tabs');
    expect(Object.keys(page.properties)).toContain('type');
  });
  test('RED: the page loses a property', async () => {
    const old = await before();
    const next = clone(old);
    delete pageObject(next).properties.sections;
    expect(widerProblem(old, next, cast)).toContain('gone or renamed');
  });
  test('RED: a property of the page becomes required', async () => {
    const old = await before();
    const next = clone(old);
    pageObject(next).required.push('sections');
    expect(widerProblem(old, next, cast)).toContain('became required');
  });
  test('RED: a member of the item type enum goes', async () => {
    const old = await before();
    const next = clone(old);
    const type = pageObject(next).properties.type as { enum: string[] };
    type.enum = type.enum.slice(1);
    expect(widerProblem(old, next, cast)).toContain('enum member');
  });
  test('RED: a round action type goes (a union member of the thread)', async () => {
    const old = await before();
    const next = clone(old);
    const rounds = (
      holder(next, 'rounds') as {
        properties: { rounds: { items: { properties: { action: { anyOf?: unknown[]; oneOf?: unknown[] } } } } };
      }
    ).properties.rounds;
    const action = rounds.items.properties.action;
    if (action.oneOf !== undefined) action.oneOf = action.oneOf.slice(1);
    else action.anyOf = (action.anyOf as unknown[]).slice(1);
    expect(widerProblem(old, next, cast)).toContain('union');
  });
  test('RED: a new property of the page with a default (a cast fills none)', async () => {
    const old = await before();
    const next = clone(old);
    pageObject(next).properties.extra = { type: 'string', default: 'x' };
    expect(widerProblem(old, next, cast)).toContain('a cast fills no default');
  });
  test('GREEN: the page gets a new optional property; a new item type; a new union member (a new kind of document)', async () => {
    const old = await before();
    const withProperty = clone(old);
    pageObject(withProperty).properties.extra = { type: 'string' };
    expect(widerProblem(old, withProperty, cast)).toBeUndefined();
    const withType = clone(old);
    (pageObject(withType).properties.type as { enum: string[] }).enum.push('a-new-item-type');
    expect(widerProblem(old, withType, cast)).toBeUndefined();
    const withMember = clone(old) as { anyOf: unknown[] };
    withMember.anyOf.push(objectOf({ brandNew: { type: 'string' } }, ['brandNew']));
    expect(widerProblem(old, withMember, cast)).toBeUndefined();
  });
});

// ─── the judge, with columns ──────────────────────────────────────────────────────────────────────────────────────

describe('a changed column is judged against the base: covered only when proven wider', () => {
  const column = (json: unknown, over: Partial<Computed> = {}): Computed => ({
    id: 'demo:demo.sqlite#t.doc_json',
    kind: 'column',
    format: 1,
    statements: 0,
    hash: `h${canonical(json).length}${canonical(json).slice(0, 40)}`,
    step: '-',
    where: 'demo: t.doc_json',
    json,
    cast: true,
    store: 'demo:demo.sqlite',
    ...over,
  });
  const rowOf = (store: Computed, covered = 'initial'): Row => ({
    id: store.id,
    kind: store.kind,
    format: store.format,
    statements: 0,
    hash: store.hash,
    covered,
  });
  const v1 = column(objectOf({ a: { type: 'string' } }, ['a']));
  const run = (now: Computed, record: Row[], base?: Row[], baseJson?: Map<string, unknown>) =>
    judge({
      stores: [now],
      uncovered: [],
      record,
      ...(base === undefined ? {} : { base }),
      ...(baseJson === undefined ? {} : { baseJson }),
      kernel,
    });
  const said = (found: readonly { message: string }[]): string => found.map(finding => finding.message).join('\n');

  test('RED: a property of the document is dropped, the record updated by hand', () => {
    const v2 = column(objectOf({}, []));
    const found = run(v2, [rowOf(v2)], [rowOf(v1)], new Map([[v1.id, v1.json]]));
    expect(said(found.refusals)).toContain('gone or renamed');
    expect(said(found.refusals)).toContain('PROVEN wider');
  });
  test('GREEN: a new optional property; the row says "wider"', () => {
    const v2 = column(objectOf({ a: { type: 'string' }, b: { type: 'string' } }, ['a']));
    const found = run(v2, [rowOf(v2, 'wider')], [rowOf(v1)], new Map([[v1.id, v1.json]]));
    expect(found.findings).toEqual([]);
    expect(found.rows[0]?.covered).toBe('wider');
  });
  test('RED: a hand-edited row that claims a cover the change does not have', () => {
    const v2 = column(objectOf({}, []));
    expect(run(v2, [rowOf(v2, 'wider')], [rowOf(v1)], new Map([[v1.id, v1.json]])).refusals).toHaveLength(1);
  });
  test('RED: the base has no schema file for the column, so nothing can be proven', () => {
    const v2 = column(objectOf({ a: { type: 'string' }, b: { type: 'string' } }, ['a']));
    expect(said(run(v2, [rowOf(v2)], [rowOf(v1)]).refusals)).toContain('no schema file');
  });
  test('GREEN: a new column (nothing on the base) and an unchanged one', () => {
    expect(run(v1, [rowOf(v1)]).findings).toEqual([]);
    expect(run(v1, [rowOf(v1)], [rowOf(v1)], new Map([[v1.id, v1.json]])).findings).toEqual([]);
  });
  test('a column that was a gap and now has a schema is first-time (initial)', () => {
    const gap: Row = { id: v1.id, kind: 'uncovered', format: 0, statements: 0, hash: '-', covered: 'a reason' };
    expect(run(v1, [rowOf(v1)], [gap]).findings).toEqual([]);
  });
  test('the schema file must be the one the code makes', () => {
    const text = schemaFileText(v1.json);
    expect(columnFileFindings(new Map([[v1.id, text]]), () => text)).toEqual([]);
    expect(columnFileFindings(new Map([[v1.id, text]]), () => undefined)[0]?.message).toContain('missing');
    expect(columnFileFindings(new Map([[v1.id, text]]), () => '{}\n')[0]?.message).toContain('not what the code makes');
    expect(columnFile(v1.id)).toBe('config/stored-columns/demo_demo.sqlite_t.doc_json.json');
  });
});

// ─── what the REAL writers write passes the put-together schema, strictly ─────────────────────────────────────────

/** Every key of the document, at every depth, is still in what the schema parsed: nothing was left over (stripped). */
const lost = (doc: unknown, out: unknown, path = '$'): string[] => {
  if (Array.isArray(doc))
    return doc.flatMap((item, index) => lost(item, (out as unknown[] | undefined)?.[index], `${path}[${index}]`));
  if (typeof doc !== 'object' || doc === null) return [];
  const parsed = (out ?? {}) as Record<string, unknown>;
  return Object.keys(doc).flatMap(key =>
    key in parsed ? lost((doc as Record<string, unknown>)[key], parsed[key], `${path}.${key}`) : [`${path}.${key}`],
  );
};

const passes = async (key: string, text: unknown): Promise<void> => {
  const schema = await (specOf(key).build as NonNullable<ReturnType<typeof specOf>['build']>)(loadModule);
  const document = JSON.parse(text as string) as unknown;
  const result = schema.safeParse(document);
  if (!result.success)
    throw new Error(
      `${key}: ${result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  expect(lost(document, result.data)).toEqual([]);
};

const AT = '2026-10-30T01:00:00.000Z';
const paramOf = (
  statements: readonly { sql: string; params?: readonly unknown[] }[],
  needle: string,
  index: number,
): unknown => statements.find(statement => statement.sql.includes(needle))?.params?.[index];

describe('what the real writers write passes the schema the check puts together, strictly (no key left over)', () => {
  test('a plain ask: options_json, fields_json, content_json, and the answer of both tables', async () => {
    const { RaiseInputSchema, AnswerInputSchema } = (await loadModule(
      'packages/core/asks/contract/v2/input.ts',
    )) as Record<string, z.ZodType>;
    const store = (await loadModule('packages/core/asks/daemon/lib/store/statements.ts')) as {
      insertAsk: (ask: unknown) => { sql: string; params: unknown[] };
      insertVersion: (id: number, version: number, at: string, input: unknown) => { sql: string; params: unknown[] }[];
      insertAct: (act: unknown) => { sql: string; params: unknown[] }[];
      moveAsk: (id: number, version: number, set: unknown) => { sql: string; params: unknown[] };
    };
    const choice = (RaiseInputSchema as z.ZodType).parse({
      kind: 'choice',
      title: 'Which way',
      why: 'Two ways exist',
      options: [{ label: 'Left', description: 'the left one' }, { label: 'Right' }],
      raisedBy: 'human',
    });
    const form = (RaiseInputSchema as z.ZodType).parse({
      kind: 'form',
      title: 'Fill this',
      why: 'We need two facts',
      fields: [
        { id: 'region', type: 'text', label: 'Which region?' },
        { id: 'size', type: 'one', label: 'Size?', options: [{ label: 'S' }, { label: 'L' }] },
      ],
      raisedBy: 'human',
    });
    const columns =
      'id, kind, state, title, why, recommendation, how_to_resolve, context, options_json, fields_json'.split(', ');
    const insert = (input: unknown) => store.insertAsk({ id: 1, input, raiser: 'owner', raiseKey: null, at: AT });
    await passes('asks:asks.sqlite#asks.options_json', insert(choice).params[columns.indexOf('options_json')]);
    await passes('asks:asks.sqlite#asks.fields_json', insert(form).params[columns.indexOf('fields_json')]);
    await passes(
      'asks:asks.sqlite#ask_versions.content_json',
      paramOf(store.insertVersion(1, 1, AT, choice), 'INSERT INTO ask_versions', 4),
    );
    await passes(
      'asks:asks.sqlite#ask_versions.content_json',
      paramOf(store.insertVersion(1, 1, AT, form), 'INSERT INTO ask_versions', 4),
    );
    const answer = (AnswerInputSchema as z.ZodType).parse({
      effect: 'choose',
      choice: 'Left',
      text: 'because',
      values: { region: 'west', pick: ['a', 'b'] },
      version: 1,
    });
    await passes(
      'asks:asks.sqlite#ask_acts.answer_json',
      paramOf(
        store.insertAct({ answerId: 'x1', askId: 1, raiser: 'r', raiseKey: null, by: 'owner', answer, at: AT }),
        'INSERT INTO ask_acts',
        6,
      ),
    );
    await passes('asks:asks.sqlite#asks.answer_json', store.moveAsk(1, 1, { answer }).params[0]);
    // a finished item adds `finished` to the version row
    const { withFinished } = (await loadModule('packages/core/asks/daemon/lib/finished.ts')) as {
      withFinished: (c: Record<string, unknown>, a: boolean) => Record<string, unknown>;
    };
    const plain = JSON.parse(
      paramOf(store.insertVersion(1, 1, AT, choice), 'INSERT INTO ask_versions', 4) as string,
    ) as Record<string, unknown>;
    await passes('asks:asks.sqlite#ask_versions.content_json', JSON.stringify(withFinished(plain, true)));
  });

  test('an agenda written as an item, a topic, and an old item: body_json and the version row', async () => {
    const page = (await loadModule('packages/core/asks/contract/v2/item-page.ts')) as {
      ItemDocumentSchema: z.ZodType;
      projectItem: (
        item: unknown,
        context: { topic: string; tabTitles: Record<string, string> },
      ) => Record<string, unknown>;
      pageOf: (projection: unknown, ticks: unknown) => unknown;
    };
    const topics = (await loadModule('packages/core/asks/daemon/lib/topics/statements.ts')) as {
      insertObject: (input: unknown) => { sql: string; params: unknown[] }[];
      writeProjection: (id: number, projection: unknown, at: string) => { params: unknown[] };
    };
    const existing = (await loadModule('packages/core/asks/daemon/lib/topics/existing.ts')) as {
      projectionOfTopic: (topic: unknown) => unknown;
    };
    const { TopicBodySchema } = (await loadModule('packages/core/asks/contract/v2/topics.ts')) as {
      TopicBodySchema: z.ZodType;
    };
    const item = page.ItemDocumentSchema.parse(
      itemFile({
        topic: 'A1',
        title: 'T',
        type: 'got-it',
        about: 'a',
        where: 'b',
        need: 'c',
        tabs: [{ id: 'one', 'from-topic': 'plan' }],
        after: 'd',
      }),
    );
    const projection = page.projectItem(item, { topic: 'A1', tabTitles: {} });
    const agenda = {
      whereWeAre: projection.whereWeAre,
      rounds: projection.rounds,
      links: projection.links,
      page: page.pageOf(projection, { round: 1, done: {} }),
    };
    const written = (write: unknown) =>
      topics.insertObject({ id: 7, write, raiser: 'r', raisedBy: 'agent', from: 'r', at: AT });
    const agendaWrite = {
      kind: 'agenda',
      title: 'T',
      premise: projection.premise,
      context: projection.context,
      document: agenda,
      topicId: 1,
      urgency: 1,
    };
    const statements = written(agendaWrite);
    await passes(BODY, paramOf(statements, 'INSERT INTO ask_objects', 2));
    await passes('asks:asks.sqlite#ask_versions.content_json', paramOf(statements, 'INSERT INTO ask_versions', 4));
    const topic = TopicBodySchema.parse({
      title: 'Topic',
      premise: 'Why',
      tabs: [{ id: 'plan', title: 'Plan', type: 'plan', body: 'words' }],
      pinned: [{ id: 'p', text: 'a pin' }],
      autonomy: 'own',
    });
    const topicWrite = {
      kind: 'topic',
      title: 'Topic',
      premise: 'Why',
      context: '',
      document: { ...(existing.projectionOfTopic(topic) as object), tabs: (topic as { tabs: unknown }).tabs },
      topicId: null,
      urgency: 1,
    };
    const topicStatements = written(topicWrite);
    await passes(BODY, paramOf(topicStatements, 'INSERT INTO ask_objects', 2));
    await passes('asks:asks.sqlite#ask_versions.content_json', paramOf(topicStatements, 'INSERT INTO ask_versions', 4));
    await passes(BODY, topics.writeProjection(7, existing.projectionOfTopic(topic), AT).params[1]);
  });

  test('a task: the body the board stores passes, and so does each event', async () => {
    const rows = (await loadModule('packages/plugins/board/daemon/adapters/store/card-rows.ts')) as {
      cardRow: (task: unknown, local: () => boolean) => { body: string };
      eventParams: (id: string, event: unknown) => unknown[];
    };
    const support = (await loadModule('packages/plugins/board/tests/support/board.ts')) as {
      boardTask: (given?: Record<string, unknown>) => { history: unknown[] };
      ferretActor: (ferret: string) => unknown;
    };
    const first = support.boardTask();
    const task = {
      ...first,
      history: [...first.history, { seq: 2, at: AT, actor: support.ferretActor('lead'), type: 'note', text: 'hello' }],
    };
    await passes('board:board.sqlite#tasks.body', rows.cardRow(task, () => true).body);
    for (const event of task.history)
      await passes('board:board.sqlite#card_events.data', rows.eventParams('F1', event).at(-1));
  });

  test('a finding: the words without the three facts the engine owns', async () => {
    const { FindingSchema } = (await loadModule('packages/plugins/loops/contract/round/finding.ts')) as {
      FindingSchema: z.ZodType;
    };
    const finding = FindingSchema.parse({
      id: 'fnd-1',
      issue: 'iss-1',
      reviewer: 'rev',
      lens: 'spec-fit',
      severity: 'high',
      text: 'it breaks',
      evidence: [],
      outsideDiff: false,
    });
    const { id: _id, issue: _issue, reviewer: _reviewer, ...words } = finding as Record<string, unknown>;
    await passes('loops:loops.sqlite#findings.json', JSON.stringify(words));
  });
});

// ─── the guard: a JSON column cannot be added without naming its schema ───────────────────────────────────────────

const SKIP_DIRS = new Set(['node_modules', 'tests', 'generated']);
function sources(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (/\.tsx?$/u.test(entry.name) && !/\.test\./u.test(entry.name)) found.push(path);
  }
  return found;
}
const camel = (name: string): string => name.replace(/_([a-z])/gu, (_all, letter: string) => letter.toUpperCase());

describe('the guard: a column that holds JSON names its schema (or says why not)', () => {
  test('every spec points at a real table and column', async () => {
    const loaded = await load(root);
    const stores = new Map(loaded.stores.filter(store => store.kind === 'sqlite').map(store => [store.id, store]));
    for (const spec of COLUMNS) {
      const store = stores.get(spec.store);
      expect([spec.store, store === undefined ? 'missing' : 'there']).toEqual([spec.store, 'there']);
      const db = memory();
      try {
        kernel.installSchema(db, store?.list ?? [], store?.id);
        const info = db.query<{ name: string }>(`PRAGMA table_info("${spec.table}")`);
        expect(info.map(column => column.name)).toContain(spec.column);
      } finally {
        db.close();
      }
    }
  });

  test('a column named *_json, or parsed as JSON by the package, is in COLUMNS or says why it is not JSON', async () => {
    const loaded = await load(root);
    const declared = new Set(COLUMNS.map(columnId));
    const missing: string[] = [];
    for (const store of loaded.stores.filter(other => other.kind === 'sqlite' && other.pkg !== undefined)) {
      const text = sources(join(root, store.pkg as string))
        .map(path => readFileSync(path, 'utf8'))
        .join('\n');
      const own = new Set(
        (store.list ?? []).flatMap(statement =>
          [...statement.matchAll(/CREATE TABLE (\w+)/gu)].map(match => match[1] as string),
        ),
      );
      const db = memory();
      try {
        kernel.installSchema(db, store.list ?? [], store.id);
        for (const table of own) {
          for (const column of db.query<{ name: string; type: string }>(`PRAGMA table_info("${table}")`)) {
            if (!/^(TEXT|BLOB|)$/iu.test(column.type)) continue;
            const key = `${store.id}#${table}.${column.name}`;
            const names = [...new Set([column.name, camel(column.name)])].join('|');
            const parsed =
              new RegExp(`JSON\\.parse\\(\\s*(?:[\\w$.?!]*\\.)?(?:${names})\\s*\\)`, 'u').test(text) ||
              new RegExp(`json_(?:extract|each|valid|type|set)\\(\\s*(?:\\w+\\.)?(?:${names})\\b`, 'u').test(text);
            if ((/_json$/u.test(column.name) || parsed) && !declared.has(key) && NOT_JSON[key] === undefined)
              missing.push(key);
          }
        }
      } finally {
        db.close();
      }
    }
    expect(missing.join('\n')).toBe('');
  });

  test('a made-up column of a made-up store is caught by the same rule (the guard is not blind)', () => {
    const db = memory();
    try {
      db.run('CREATE TABLE made_up (id INTEGER PRIMARY KEY, extra_json TEXT NOT NULL)');
      const columns = db.query<{ name: string }>('PRAGMA table_info("made_up")').map(column => column.name);
      expect(columns.filter(name => /_json$/u.test(name))).toEqual(['extra_json']);
      expect(COLUMNS.map(columnId)).not.toContain('demo:demo.sqlite#made_up.extra_json');
    } finally {
      db.close();
    }
  });

  test('the real record carries a row (hashed or a gap) for every spec, and its schema file', async () => {
    const loaded = await load(root);
    const hashed = new Set(loaded.stores.filter(store => store.kind === 'column').map(store => store.id));
    const gaps = new Map(loaded.uncovered.map(gap => [gap.id, gap.why]));
    const wrong: string[] = [];
    for (const spec of COLUMNS) {
      const key = columnId(spec);
      if (spec.build === undefined) {
        if (gaps.get(key) !== spec.gap) wrong.push(`${key}: gap says "${gaps.get(key)}"`);
      } else if (!hashed.has(key)) wrong.push(`${key}: not hashed (${gaps.get(key) ?? 'no gap either'})`);
    }
    expect(wrong).toEqual([]);
    expect(loaded.columnFiles.size).toBe(COLUMNS.filter(spec => spec.build !== undefined).length);
  });
});
