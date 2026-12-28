import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import * as ops from '../../packages/core/kernel/worker-db/ops.ts';
import {
  type Computed,
  type Declared,
  type EarlierEntry,
  type Kernel,
  type Row,
  RECORD,
  type Uncovered,
  baseRecord,
  canonical,
  compute,
  coverage,
  documentHash,
  judge,
  LINE_SCHEMAS,
  NO_DOCUMENT,
  load,
  namedIn,
  parseRecord,
  renderRecord,
  schemaOf,
} from './store-schemas.ts';

const kernel = ops as unknown as Kernel;
const { schemaHash } = ops;
const WHERE = 'packages/plugins/demo/contract/state.ts';
const def = (over: Record<string, unknown> = {}): Declared['def'] =>
  ({ kind: 'state', name: 'demo', path: 'demo.json', store: 'json', format: 1, ...over }) as Declared['def'];
const storeOf = (over: Record<string, unknown> = {}, pkg = 'demo'): Declared => ({
  def: def(over),
  where: WHERE,
  pkg,
});

const STATES_V1 = ['active', 'passed'] as const;
const STATES_V2 = ['active', 'passed', 'completed'] as const;
const doc = (states: readonly [string, ...string[]]) => z.object({ state: z.enum(states) }).strict();

const row = (store: Computed, covered = 'initial'): Row => ({
  id: store.id,
  kind: store.kind,
  format: store.format,
  statements: store.statements,
  hash: store.hash,
  covered,
});

const docStore = (states: readonly [string, ...string[]], over: Record<string, unknown> = {}): Computed =>
  compute([storeOf({ schema: doc(states), ...over })], new Map(), kernel).stores[0] as Computed;

const LIST = [
  "CREATE TABLE runs (id TEXT PRIMARY KEY, state TEXT CHECK (state IN ('active','passed')))",
  'CREATE INDEX runs_state ON runs (state)',
];
const EDITED = [LIST[0]?.replace("'passed'", "'passed','completed'") as string, LIST[1] as string];

function sqliteStore(
  list: readonly string[],
  over: Record<string, unknown> = {},
  earlier?: readonly EarlierEntry[],
  tested = true,
): Computed {
  const d = storeOf({ path: 'demo.sqlite', store: 'sqlite', ...over });
  const served = new Map([
    [
      `${d.def.name}:${d.def.path}`,
      { schema: list, where: 'worker.ts', pkg: 'packages/plugins/demo', ...(earlier === undefined ? {} : { earlier }) },
    ],
  ]);
  return compute([d], served, kernel, { tested: () => tested }).stores[0] as Computed;
}

const run = (now: Computed[], record: Row[], base?: Row[], uncovered: Uncovered[] = [], k: Kernel = kernel) =>
  judge({ stores: now, uncovered, record, ...(base === undefined ? {} : { base }), kernel: k });
const said = (found: readonly { message: string }[]): string[] => found.map(finding => finding.message);

describe('the hash is the schema as the code defines it', () => {
  test('key order and object spelling do not move it; an enum word does', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(documentHash(doc(STATES_V1))).toBe(documentHash(doc(STATES_V1)));
    expect(documentHash(doc(STATES_V2))).not.toBe(documentHash(doc(STATES_V1)));
  });
  test('.strict() is part of what a reader accepts', () => {
    expect(documentHash(z.object({ state: z.enum(STATES_V1) }))).not.toBe(documentHash(doc(STATES_V1)));
  });
  test('a sqlite hash is the kernel schemaHash over the served list plus the step add', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const store = sqliteStore(LIST, { format: 2, upgrade: { from: 1, add } });
    expect(store.hash).toBe(schemaHash([...LIST, ...add]));
    expect(store.statements).toBe(3);
    expect(store.step).toBe('step 1');
  });
});

describe('what the code declares but the check cannot hash is a recorded gap, never silence', () => {
  test('a sqlite file no worker serves, and a json file with no schema; caches carry nothing', () => {
    const out = compute(
      [
        storeOf({ path: 'x.sqlite', store: 'sqlite' }),
        storeOf({ name: 'bare', path: 'bare.json' }),
        storeOf({ name: 'cache', store: 'sqlite-cache', path: 'c.sqlite' }),
      ],
      new Map(),
      kernel,
    );
    expect(out.stores).toEqual([]);
    expect(out.uncovered.map(gap => gap.id)).toEqual(['demo:x.sqlite', 'demo:bare.json']);
  });
  test('a jsonl file with no schema on its def is hashed through the line schema named for it', () => {
    const external = new Map([['demo:demo.jsonl', doc(STATES_V1)]]);
    const out = compute([storeOf({ path: 'demo.jsonl', store: 'jsonl' })], new Map(), kernel, { external });
    expect(out.uncovered).toEqual([]);
    expect(out.stores[0]?.hash).toBe(documentHash(doc(STATES_V1)));
  });
  test('B4: a NEW gap is red, a hashed store that became a gap is red, and the recorded gap is clean', () => {
    const gap: Uncovered = { id: 'demo:bare.json', where: WHERE, why: 'a json file with no zod schema on its def' };
    expect(said(run([], [], undefined, [gap]).findings).join()).toContain('NEW store the gate cannot hash');
    const gapRow: Row = { id: gap.id, kind: 'uncovered', format: 0, statements: 0, hash: '-', covered: gap.why };
    expect(run([], [gapRow], undefined, [gap]).findings).toEqual([]);
    const was = docStore(STATES_V1);
    const lost: Uncovered = { id: was.id, where: WHERE, why: 'its worker module could not be read' };
    expect(said(run([], [row(was)], undefined, [lost]).findings).join()).toContain('was hashed');
    expect(said(run([], [{ ...gapRow, id: was.id }], [row(was)], [lost]).refusals).join()).toContain(
      'was hashed on the base',
    );
  });
  test('B3: ids carry the package; the same file declared twice is one store, with two schemas it is red', () => {
    const a = compute(
      [storeOf({ schema: doc(STATES_V1) }, 'one'), storeOf({ schema: doc(STATES_V1) }, 'two')],
      new Map(),
      kernel,
    );
    expect(a.stores.map(store => store.id)).toEqual(['one:demo.json', 'two:demo.json']);
    const same = compute(
      [storeOf({ schema: doc(STATES_V1) }), storeOf({ name: 'again', schema: doc(STATES_V1) })],
      new Map(),
      kernel,
    );
    expect(same.stores).toHaveLength(1);
    expect(same.problems).toEqual([]);
    const differ = compute(
      [storeOf({ schema: doc(STATES_V1) }), storeOf({ name: 'again', schema: doc(STATES_V2) })],
      new Map(),
      kernel,
    );
    expect(differ.problems.join()).toContain('declared twice in one package');
    expect(
      judge({ ...differ, record: [], uncovered: [], kernel })
        .refusals.map(f => f.message)
        .join(),
    ).toContain('declared twice');
  });
  test('renaming a def at the same path keeps its id (and so its history)', () => {
    expect(docStore(STATES_V1).id).toBe(
      compute([storeOf({ name: 'renamed', schema: doc(STATES_V1) })], new Map(), kernel).stores[0]?.id as string,
    );
  });
});

describe('rule 1: the record is the code', () => {
  test('a new store with no row names it; the same code with its row is clean', () => {
    const store = docStore(STATES_V1);
    expect(said(run([store], []).findings).join()).toContain('has no row');
    expect(run([store], [row(store)]).findings).toEqual([]);
  });
  test('a code change with the record left behind names the store and both hashes', () => {
    const before = docStore(STATES_V1);
    const after = docStore(STATES_V2);
    const [finding] = said(run([after], [row(before)]).findings);
    expect(finding).toContain('demo:demo.json');
    expect(finding).toContain(before.hash.slice(0, 12));
    expect(finding).toContain(after.hash.slice(0, 12));
    expect(finding).toContain('docs/upgrade-step.md');
  });
  test('a row nothing declares any more is called out', () => {
    const store = docStore(STATES_V1);
    const ghost: Row = { ...row(store), id: 'gone:gone.json' };
    expect(said(run([store], [row(store), ghost]).findings).join()).toContain('gone:gone.json is recorded');
  });
});

describe('rule 2 (red first): a changed document schema needs its step, judged against the base record', () => {
  const v1 = docStore(STATES_V1);
  const base = [row(v1)];

  test('one enum list edited, record updated by hand, no format bump: REFUSED', () => {
    const v2 = docStore(STATES_V2);
    const found = run([v2], [row(v2)], base);
    expect(found.refusals).toHaveLength(1);
    expect(said(found.refusals)[0]).toContain('The format did not move');
    expect(said(found.refusals)[0]).toContain(v1.hash.slice(0, 12));
    expect(said(found.refusals)[0]).toContain('docs/upgrade-step.md');
  });
  test('format bumped but the def has no upgrade: REFUSED', () => {
    const v2 = docStore(STATES_V2, { format: 2 });
    expect(said(run([v2], [row(v2)], base).refusals)[0]).toContain('no `upgrade`');
  });
  test('format bumped with its step and the record updated: PASSES, and the row says how', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { from: 1, run: (old: unknown) => old } });
    const found = run([v2], [row(v2, 'step 1→2')], base);
    expect(found.findings).toEqual([]);
    expect(found.rows[0]?.covered).toBe('step 1→2');
  });
  test('upgrade { none } is a step the review reads', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { none: 'evidence is never rewritten' } });
    expect(run([v2], [row(v2, 'none')], base).findings).toEqual([]);
  });
  test('the step is there but the record was not updated: still red (rule 1)', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { from: 1, run: (old: unknown) => old } });
    expect(run([v2], base, base).findings).toHaveLength(1);
  });
  test('a hand-edited row that claims a cover the change does not have is red', () => {
    const v2 = docStore(STATES_V2);
    expect(run([v2], [row(v2, 'step 1→2')], base).refusals).toHaveLength(1);
  });
  test('a row dropped from the record while the store is still declared is red', () => {
    expect(said(run([v1], [], base).findings).join()).toContain('its row was removed');
  });
  test('no base record (the change that introduces the file) compares nothing', () => {
    expect(run([docStore(STATES_V2)], [row(docStore(STATES_V2))]).findings).toEqual([]);
  });
  test('1 → 3 with a step from 2 leaves a file at 1 too_old: REFUSED; `none` may jump', () => {
    const jump = docStore(STATES_V2, { format: 3, upgrade: { from: 2, run: (old: unknown) => old } });
    expect(said(run([jump], [row(jump)], base).refusals)[0]).toContain('too_old');
    const none = docStore(STATES_V2, { format: 3, upgrade: { none: 'dropped on purpose' } });
    expect(run([none], [row(none, 'none')], base).refusals).toEqual([]);
  });
});

describe('sqlite: covered means the kernel opens the old file (probed with its own openSchema)', () => {
  const v1 = sqliteStore(LIST);
  const base = [row(v1)];

  test('an appended CREATE is covered as tail', () => {
    const appended = sqliteStore([...LIST, 'CREATE TABLE notes (id TEXT PRIMARY KEY)']);
    const found = run([appended], [row(appended, 'tail')], base);
    expect(found.findings).toEqual([]);
    expect(found.rows[0]?.covered).toBe('tail');
  });
  test('an edited CHECK (the loops case: a word added to a contract list) is REFUSED', () => {
    const edited = sqliteStore(EDITED);
    const found = run([edited], [row(edited)], base);
    expect(said(found.refusals)[0]).toContain('PREFIX');
    expect(said(found.refusals)[0]).toContain(v1.hash.slice(0, 12));
  });
  test('a removed or reordered statement is REFUSED', () => {
    const removed = sqliteStore([LIST[0] as string]);
    const reordered = sqliteStore([...LIST].reverse());
    expect(run([removed], [row(removed)], base).refusals).toHaveLength(1);
    expect(run([reordered], [row(reordered)], base).refusals).toHaveLength(1);
  });
  test('B1: an edited CHECK with the format bumped and an `add` step is still REFUSED (not a prefix: the kernel says damaged)', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const fake = sqliteStore(EDITED, { format: 2, upgrade: { from: 1, add } });
    expect(said(run([fake], [row(fake, 'step 1→2')], base).refusals)[0]).toContain('PREFIX');
  });
  test('an `add` step over an unchanged list (format +1) is covered, and the kernel opens it', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const bumped = sqliteStore(LIST, { format: 2, upgrade: { from: 1, add } });
    expect(run([bumped], [row(bumped, 'step 1→2')], base).findings).toEqual([]);
  });
  test('B1: a format bump with an add step needs the format to move by one', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const jump = sqliteStore(LIST, { format: 3, upgrade: { from: 2, add } });
    expect(said(run([jump], [row(jump)], base).refusals)[0]).toContain('too_old');
  });
  test('B2: appended ALTER ADD COLUMN, INSERT and a CREATE with a comment are REFUSED at the same format, with the kernel’s sentence', () => {
    for (const bad of [
      'ALTER TABLE runs ADD COLUMN note TEXT',
      "INSERT INTO runs (id, state) VALUES ('x', 'active')",
      'CREATE TABLE notes (id TEXT) -- why',
    ]) {
      const fake = sqliteStore([...LIST, bad]);
      const found = run([fake], [row(fake, 'tail')], base).refusals;
      expect(found).toHaveLength(1);
      expect(said(found)[0]).toContain('The kernel refuses to open the old file');
    }
  });
  test('N3: the SAME hash with the format moved is judged too: sqlite none / no upgrade are refused', () => {
    const none = sqliteStore(LIST, { format: 2, upgrade: { none: 'drop it' } });
    expect(said(run([none], [row(none)], base).refusals)[0]).toContain('no wipe path');
    const bare = sqliteStore(LIST, { format: 2 });
    expect(said(run([bare], [row(bare)], base).refusals)[0]).toContain('no \`upgrade');
    const moved = sqliteStore([...LIST, 'CREATE TABLE n (a)'], { format: 2, upgrade: { none: 'drop it' } });
    expect(said(run([moved], [row(moved)], base).refusals)[0]).toContain('no wipe path');
  });
  test('N3: a document with the same schema and the format moved needs its step too', () => {
    const v1 = docStore(STATES_V1);
    const bare = docStore(STATES_V1, { format: 2 });
    expect(said(run([bare], [row(bare)], [row(v1)]).refusals)[0]).toContain('no \`upgrade\`');
    const stepped = docStore(STATES_V1, { format: 2, upgrade: { from: 1, run: (old: unknown) => old } });
    expect(run([stepped], [row(stepped, 'step 1→2')], [row(v1)]).findings).toEqual([]);
  });
  test('a store with an empty list (receipts, reservations) may append its first table', () => {
    const empty = sqliteStore([]);
    expect(empty.statements).toBe(0);
    const appended = sqliteStore(['CREATE TABLE n (a)']);
    expect(run([appended], [row(appended, 'tail')], [row(empty)]).findings).toEqual([]);
  });
  test('a file with no format (tail host) is covered by append alone, columns included', () => {
    const zero = (list: readonly string[]): Computed => ({
      ...v1,
      format: 0,
      list,
      plugin: list,
      appends: 'creates-and-columns',
      statements: list.length,
      hash: schemaHash(list),
    });
    const old = zero(LIST);
    expect(coverage(row(old), zero([...LIST, 'CREATE TABLE n (a)']), kernel)).toEqual({ covered: 'tail' });
    expect(coverage(row(old), zero([...LIST, 'ALTER TABLE runs ADD COLUMN note TEXT']), kernel)).toEqual({
      covered: 'tail',
    });
    const refused = coverage(row(old), zero([LIST[1] as string]), kernel);
    expect('refusal' in refused && refused.refusal).toContain('PREFIX');
  });
});

describe('sqlite `earlier`: the old list alone, a rebuild that is not empty, a test that names the old hash', () => {
  const v1 = sqliteStore(LIST);
  const base = [row(v1)];
  const REBUILD = [
    "CREATE TABLE runs_new (id TEXT PRIMARY KEY, state TEXT CHECK (state IN ('active','passed','completed')))",
    'INSERT INTO runs_new SELECT id, state FROM runs',
    'DROP TABLE runs',
    'ALTER TABLE runs_new RENAME TO runs',
    'CREATE INDEX runs_state ON runs (state)',
  ];
  // The base kernel here has no `earlier` argument: this stand-in opens the file the way the loops-upgrade kernel does.
  const withEarlier: Kernel = {
    ...kernel,
    openSchema: (db, plugin, file, step, appends) => {
      const opened = kernel.openSchema(db, LIST, file, step, appends);
      for (const statement of REBUILD) db.run(statement);
      db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [schemaHash(plugin)]);
      return opened;
    },
  };

  test('a registered earlier list with a rebuild and a test is covered as `earlier`', () => {
    const edited = sqliteStore(EDITED, {}, [{ list: LIST, rebuild: REBUILD }]);
    expect(edited.earlier?.[0]?.hash).toBe(v1.hash);
    const found = run([edited], [row(edited, 'earlier')], base, [], withEarlier);
    expect(found.findings).toEqual([]);
  });
  test('an EMPTY rebuild is refused (the kernel would stamp the new hash over the old CHECK)', () => {
    const edited = sqliteStore(EDITED, {}, [{ list: LIST, rebuild: [] }]);
    expect(said(run([edited], [row(edited)], base, [], withEarlier).refusals)[0]).toContain('empty `rebuild`');
  });
  test('no test naming the old hash: refused', () => {
    const edited = sqliteStore(EDITED, {}, [{ list: LIST, rebuild: REBUILD }], false);
    expect(said(run([edited], [row(edited)], base, [], withEarlier).refusals)[0]).toContain('No test in the worker');
  });
  test('the kernel hashes the earlier list ALONE: a list that only matches with the step add is not an earlier hit', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const edited = sqliteStore(EDITED, { upgrade: { from: 0, add } }, [{ list: LIST, rebuild: REBUILD }]);
    expect(edited.earlier?.[0]?.hash).toBe(schemaHash(LIST));
    expect(edited.earlier?.[0]?.hash).not.toBe(schemaHash([...LIST, ...add]));
  });
  test('N1: a rebuild that recreates the table with the OLD CHECK (or SELECT 1) is refused: the CREATE text is compared', () => {
    const oldCheck: Kernel = {
      ...kernel,
      openSchema: (db, plugin, file, step, appends) => {
        const opened = kernel.openSchema(db, LIST, file, step, appends);
        for (const statement of [
          "CREATE TABLE runs_new (id TEXT PRIMARY KEY, state TEXT CHECK (state IN ('active','passed')))",
          'INSERT INTO runs_new SELECT id, state FROM runs',
          'DROP TABLE runs',
          'ALTER TABLE runs_new RENAME TO runs',
          'CREATE INDEX runs_state ON runs (state)',
        ])
          db.run(statement);
        db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [schemaHash(plugin)]);
        return opened;
      },
    };
    const nothing: Kernel = {
      ...kernel,
      openSchema: (db, plugin, file, step, appends) => {
        const opened = kernel.openSchema(db, LIST, file, step, appends);
        db.run('SELECT 1');
        db.run("UPDATE meta SET value = ? WHERE key = 'schema_hash'", [schemaHash(plugin)]);
        return opened;
      },
    };
    const edited = sqliteStore(EDITED, {}, [{ list: LIST, rebuild: ['SELECT 1'] }]);
    for (const bad of [oldCheck, nothing])
      expect(said(run([edited], [row(edited)], base, [], bad).refusals)[0]).toContain('CREATE text differs');
  });
  test('a rebuild that leaves another shape than a fresh file is refused', () => {
    const wrong = {
      ...withEarlier,
      openSchema: (...args: Parameters<Kernel['openSchema']>) => {
        const opened = withEarlier.openSchema(...args);
        args[0].run('DROP INDEX runs_state');
        return opened;
      },
    } as Kernel;
    const edited = sqliteStore(EDITED, {}, [{ list: LIST, rebuild: REBUILD }]);
    expect(said(run([edited], [row(edited)], base, [], wrong).refusals)[0]).toContain('does not leave the tables');
  });
});

describe('N2: a store cannot leave the record by vanishing from the code', () => {
  const store = docStore(STATES_V1);
  const gone = { ...row(store), id: 'demo:gone.json' };
  test('a base row whose store no def declares is a refusal until a deleted row says why', () => {
    const found = run([store], [row(store)], [row(store), gone]);
    expect(said(found.refusals)[0]).toContain('demo:gone.json was a stored file on the base');
    expect(said(found.refusals)[0]).toContain("--deleted 'demo:gone.json=");
    const deleted: Row = { ...gone, kind: 'deleted', format: 0, statements: 0, hash: '-', covered: 'removed in 5.1' };
    const ok = run([store], [row(store), deleted], [row(store), gone]);
    expect(ok.findings).toEqual([]);
    expect(ok.rows.map(item => item.id)).toContain('demo:gone.json');
  });
  test('a hand-edited deleted or uncovered row with an empty reason is red', () => {
    const empty: Row = { id: 'demo:gone.json', kind: 'deleted', format: 0, statements: 0, hash: '-', covered: ' ' };
    expect(said(run([store], [row(store), empty], [row(store), gone]).findings).join()).toContain(
      'reason in the last column',
    );
  });
  test('a deleted row for a store that is declared is red', () => {
    const deleted: Row = { ...row(store), kind: 'deleted', hash: '-', covered: 'x' };
    expect(said(run([store], [deleted]).findings).join()).toContain('recorded as deleted but a def declares it');
  });
  test('a sqlite def that turned into a cache leaves the gate: refused (the opener would WIPE the file)', () => {
    const was = sqliteStore(LIST);
    const cache = compute([storeOf({ path: 'demo.sqlite', store: 'sqlite-cache' })], new Map(), kernel);
    expect(said(run(cache.stores, [], [row(was)]).refusals)[0]).toContain('became a cache');
  });
  test('a defineState whose name the scan cannot read is named, not skipped', () => {
    const source =
      "const NAME = 'x'; defineState({ name: NAME, path: 'x.json', store: 'json', format: 1 }); defineState({ name: compute(), path: 'y.json' }); defineState({ name: 'z', path: 'z.json' })";
    expect(namedIn(source)).toEqual([
      { name: 'x', path: 'x.json', store: 'json' },
      { name: undefined, path: 'y.json', store: undefined },
      { name: 'z', path: 'z.json', store: undefined },
    ]);
    // every other call form: a generic call is read, a call on a variable is a gap, prose and the declaration are not calls
    expect(namedIn("defineState<Shape>({ name: 'g', path: 'g.json', store: 'json', format: 1 })")).toEqual([
      { name: 'g', path: 'g.json', store: 'json' },
    ]);
    expect(namedIn('defineState(spec)')).toEqual([{ name: undefined, path: undefined, store: undefined }]);
    expect(
      namedIn(
        "/** a `defineState({ name: 'doc' })` in prose */\n// defineState(spec)\nexport function defineState<N>(spec: X) {}",
      ),
    ).toEqual([]);
  });
});

describe('the record file', () => {
  test('renders and parses back, gaps included', () => {
    const rows: Row[] = [
      row(docStore(STATES_V1)),
      row(sqliteStore(LIST), 'tail'),
      { id: 'a:b.json', kind: 'uncovered', format: 0, statements: 0, hash: '-', covered: 'no schema' },
    ];
    expect(parseRecord(renderRecord(rows))).toEqual([...rows].sort((a, b) => a.id.localeCompare(b.id)));
  });
  test('a malformed row is refused by sentence', () => {
    expect(() => parseRecord('a\tb\n')).toThrow('tab-separated columns');
  });
  test('the committed record parses, with unique ids and a 64-hex hash on every hashed row', () => {
    const rows = parseRecord(readFileSync(join(import.meta.dir, '..', '..', RECORD), 'utf8'));
    expect(rows.length).toBeGreaterThan(100);
    expect(new Set(rows.map(item => item.id)).size).toBe(rows.length);
    for (const item of rows) {
      if (item.kind === 'uncovered' || item.kind === 'deleted') expect(item.covered.trim()).not.toBe('');
      else expect(item.hash).toMatch(/^[0-9a-f]{64}$/u);
    }
  });
});

describe('the base record is read from the base, even in a clone that has no merge-base with it', () => {
  const git = (cwd: string, ...args: string[]): void => void execFileSync('git', args, { cwd, stdio: 'ignore' });
  const repo = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'store-schemas-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.invalid');
    git(dir, 'config', 'user.name', 't');
    writeFileSync(join(dir, 'a.txt'), 'a');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'a');
    return dir;
  };
  test('an unrelated base commit (what a depth-1 fetch gives CI) is read by its tip', () => {
    const dir = repo();
    try {
      const rows = [row(docStore(STATES_V1))];
      git(dir, 'checkout', '-q', '--orphan', 'base');
      mkdirSync(join(dir, 'config'));
      writeFileSync(join(dir, RECORD), renderRecord(rows));
      git(dir, 'add', RECORD);
      git(dir, 'commit', '-qm', 'base');
      git(dir, 'checkout', '-q', 'main');
      expect(baseRecord(dir, 'base').rows).toEqual(rows);
      expect(baseRecord(dir, 'main')).toEqual({}); // a base with no record yet: the change that introduces it
      expect(baseRecord(dir, 'origin/nowhere')).toEqual({ unreadable: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the real tree', () => {
  test('every sqlite file (declared or the Tail host’s) is hashed, and no worker module goes unread', async () => {
    const loaded = await load(join(import.meta.dir, '..', '..'));
    const sqlite = loaded.stores.filter(store => store.kind === 'sqlite').map(store => store.id);
    for (const id of [
      'asks:asks.sqlite',
      'board:board.sqlite',
      'board:designs.sqlite',
      'ferrets:lineage.sqlite',
      'loops:loops.sqlite',
      'kernel:receipts.db',
      'ferrets:reservations.sqlite',
      'tail-log:tails.sqlite',
      'launch-ledger:launches.sqlite',
    ])
      expect(sqlite).toContain(id);
    expect(loaded.uncovered.filter(gap => gap.why.includes('worker module could not be read'))).toEqual([]);
    expect(loaded.uncovered.filter(gap => gap.why.includes('no worker module'))).toEqual([]);
    expect(loaded.problems).toEqual([]);
  });
});

describe('files whose reader parses in daemon/: a changed form is seen (red first)', () => {
  const external = (states: readonly [string, ...string[]]) => new Map([['demo:demo.json', doc(states)]]);
  const hashed = (states: readonly [string, ...string[]]): Computed =>
    compute([storeOf()], new Map(), kernel, { external: external(states) }).stores[0] as Computed;

  test('without the named schema the file is a gap and a changed form passes unseen (what today lets through)', () => {
    const gap = compute([storeOf()], new Map(), kernel);
    expect(gap.stores).toEqual([]);
    expect(gap.uncovered.map(g => g.id)).toEqual(['demo:demo.json']);
  });
  test('with it, an enum word added and no step is REFUSED against the base', () => {
    const v1 = hashed(STATES_V1);
    const v2 = hashed(STATES_V2);
    expect(v2.hash).not.toBe(v1.hash);
    const found = run([v2], [row(v2)], [row(v1)]);
    expect(said(found.refusals)[0]).toContain('The format did not move');
  });
  test('a gap that gets its schema is not refused (the first hash of a file is initial), and a new file is clean', () => {
    const v1 = hashed(STATES_V1);
    const gapRow: Row = {
      id: v1.id,
      kind: 'uncovered',
      format: 0,
      statements: 0,
      hash: '-',
      covered: 'a json file with no zod schema on its def',
    };
    expect(run([v1], [row(v1)], [gapRow]).findings).toEqual([]);
    expect(run([v1], [row(v1)]).findings).toEqual([]);
  });
  test('a named schema that does not import is a gap that says so, not the generic sentence', () => {
    const out = compute([storeOf()], new Map(), kernel, {
      unnamed: new Map([['demo:demo.json', 'its named schema X is not exported by f.ts']]),
    });
    expect(out.uncovered[0]?.why).toContain('is not exported');
  });
  test('an envelope the reader parses by hand is put together over its entry schema, strictly', () => {
    const entry = z.strictObject({ id: z.string() });
    const made = schemaOf({ Entry: entry }, { file: 'x.ts', name: 'Entry', wrap: 'queued' }) as z.ZodType;
    expect(made.safeParse({ queued: [{ id: 'a' }] }).success).toBe(true);
    expect(made.safeParse({ queued: [{ id: 'a' }], extra: 1 }).success).toBe(false);
    expect(schemaOf({}, { file: 'x.ts', name: 'Entry' })).toBeUndefined();
  });
});

describe('the real tree: the named documents are hashed, the rest are gaps with their own reason', () => {
  test('every id of the map is hashed; every NO_DOCUMENT id is a gap with its reason; nothing else is a bare "no zod schema" gap for these packages', async () => {
    const loaded = await load(join(import.meta.dir, '..', '..'));
    const hashedIds = new Set(loaded.stores.map(store => store.id));
    for (const id of Object.keys(LINE_SCHEMAS)) expect(hashedIds.has(id)).toBe(true);
    for (const [id, why] of Object.entries(NO_DOCUMENT)) {
      expect(hashedIds.has(id)).toBe(false);
      expect(loaded.uncovered.find(gap => gap.id === id)?.why).toBe(why);
    }
    expect(loaded.uncovered.filter(gap => gap.why.includes('no zod schema'))).toEqual([]);
    expect(loaded.uncovered.filter(gap => gap.why.includes('does not import here'))).toEqual([]);
  });
});
